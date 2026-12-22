import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { aiCostSince } from '../../db/repos/ai-calls.js';
import {
  activateAiContextVersion,
  type AiContextRow,
  getActiveAiContext,
  getAiContextVersion,
  listAiContextVersions,
  savePanelAiContext,
} from '../../db/repos/ai-contexts.js';
import { AI_FLOW_STAGES, aiStageOn, getAiSettings, MAX_AI_DAILY_LIMIT, setAiSettings, setAiStage } from '../../db/repos/ai-settings.js';
import { type FlowOwner, flowOwnerOf, getActiveFlow } from '../../db/repos/flows.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { getPanelUser } from '../../db/repos/panel-users.js';
import { flowVariables } from '../../flows/loader.js';
import type { FlowDefinition } from '../../flows/schema.js';
import { checkContext, cleanContext, estimateReplyCost, fmtUsd, lineDiff, MAX_CONTEXT_CHARS } from '../ai-context.js';
import { field, fields, type PanelContext } from '../context.js';
import { flowTitle } from '../flow-editor.js';
import { flowNumbers } from '../flow-places.js';
import { fmtDateTime, type Html, html } from '../html.js';
import { icon } from '../icons.js';
import { RUN_STATUS } from '../labels.js';
import { csrfField } from '../layout.js';
import { errorPage } from '../server.js';
import { AI_KEY_PATH, missingKeyText } from './ai-key.js';
import { requireConnection } from './connections.js';

const CONTEXT_EXAMPLE = `# Quiénes somos
Nombre del emprendimiento y qué ofrecemos en este flujo, en dos o tres frases.

# Cómo funciona
- Qué recibe la clienta y cómo.
- Precios o aportes sugeridos.
- Cómo pagar: {{banco}}
- Qué hacer después de pagar (por ejemplo, enviar el comprobante por este chat).

# Preguntas frecuentes
- ¿Pregunta que suelen hacer? Respuesta.

# Cómo responder
- Cercano y cálido; tutea. Emojis con moderación.
- Si no sabes algo, di que lo revisas y avísame.`;

/** Explicación de cada momento del flujo en la página de la IA del flujo. */
const STAGE_HELP: Record<(typeof AI_FLOW_STAGES)[number], string> = {
  waiting_reply: 'El flujo le hizo una pregunta y espera que conteste.',
  waiting_payment: 'Ya recibió todo y el flujo espera su aporte o pago.',
  asking_when: 'Pidió que le recuerden pagar y el flujo le preguntó cuándo.',
  paid: 'Su comprobante fue validado.',
  lost: 'Dijo que no le interesa.',
  completed: 'El flujo terminó.',
  cancelled: 'El flujo se cerró (no respondió, se pausó el bot, etc.).',
};

/** El flujo cuyo prompt se edita. */
type Target = {
  conn: string;
  owner: FlowOwner;
  flowName: string;
  def: FlowDefinition | null;
  /** Ruta de su página (las acciones cuelgan de `${base}/contexto/...`). */
  base: string;
};

/**
 * IA en el panel: vive dentro de cada flujo («IA de este flujo», `/c/:conn/flujos/:name/ia`): el prompt
 * del flujo (revisar, guardar, activar y descargar versiones), los momentos en que responde, el límite
 * de respuestas de la cuenta y el gasto. No hay página general: `/c/:conn/ia` lleva a los flujos.
 */
export function aiRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  const authorName = (row: AiContextRow): string =>
    row.source === 'panel' ? (row.created_by ? (getPanelUser(db, row.created_by)?.username ?? 'panel') : 'panel') : 'archivo del servidor';

  /** El administrador permite que la cuenta use la IA (los números sin dueña no lo necesitan). */
  const allowed = (owner: FlowOwner): boolean => owner === null || getPanelUser(db, owner)?.ai_allowed === 1;

  /** Variables con las que corre el flujo en este número (con los datos bancarios propios del flujo). */
  const variablesOf = (conn: string, flowName: string): Record<string, string> | null => {
    const setup = ctx.opts.live.setup(conn);
    return setup ? flowVariables(setup.accountDir, setup.variables, flowName) : null;
  };

  const flowTarget = (req: FastifyRequest, reply: FastifyReply): Target | null => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return null;
    const owner = flowOwnerOf(db, conn);
    const name = (req.params as { name: string }).name;
    const active = /^[a-z0-9_]+$/.test(name) ? getActiveFlow(db, owner, name) : undefined;
    if (!active) {
      void errorPage(ctx, req, reply, 404, 'Este flujo no existe en esta cuenta.');
      return null;
    }
    return { conn, owner, flowName: name, def: JSON.parse(active.definition_json) as FlowDefinition, base: `/c/${conn}/flujos/${name}/ia` };
  };

  const label = (t: Target) => `Prompt de «${flowTitle(t.flowName, t.def)}»`;

  const problemsBox = (problems: string[] | undefined): Html | '' =>
    problems?.length
      ? html`<div class="aviso aviso-error" role="alert"><strong>No se guardó: corrige esto primero.</strong>
          <ul>${problems.map((p) => html`<li>${p}</li>`)}</ul></div>`
      : '';

  const contextForm = (t: Target, csrf: string, text: string, baseVersion: number, help: Html): Html => html`
    <section class="tarjeta" id="contexto">
      <h2>${label(t)}</h2>
      <p class="ayuda">${help}</p>
      <form method="post" action="${t.base}/contexto/revisar" class="formulario">
        ${csrfField(csrf)}
        <input type="hidden" name="base" value="${baseVersion}">
        <label>Prompt
          <textarea name="texto" rows="18" maxlength="${MAX_CONTEXT_CHARS + 2000}" placeholder="${CONTEXT_EXAMPLE}">${text}</textarea></label>
        <p class="sutil">${text.length.toLocaleString('es-CL')} de ${MAX_CONTEXT_CHARS.toLocaleString('es-CL')} caracteres ·
          cada respuesta cuesta cerca de ${fmtUsd(estimateReplyCost(text.length))}.</p>
        <details class="ejemplo"><summary>Ver un ejemplo</summary><pre>${CONTEXT_EXAMPLE}</pre></details>
        <button class="primario">Revisar cambios</button>
      </form>
    </section>`;

  const versionsCard = (t: Target, csrf: string): Html => {
    const versions = listAiContextVersions(db, t.owner, t.flowName);
    return html`<section class="tarjeta versiones">
      <h2>Versiones del prompt</h2>
      ${versions.length === 0
        ? html`<p class="sutil">Todavía no hay versiones.</p>`
        : html`<ul class="historial">${versions.map(
            (v) => html`<li>
              <span><strong>Versión ${v.version}</strong> ${v.active ? html`<span class="etiqueta etiqueta-flujo">activa</span>` : ''}</span>
              <span class="sutil">${authorName(v)} · ${fmtDateTime(v.created_at)}</span>
              <span class="historial-acciones">
                <a href="${t.base}/contexto/versiones/${v.version}/md" download hx-boost="false">descargar</a>
                ${v.active
                  ? ''
                  : html`<form method="post" action="${t.base}/contexto/versiones/${v.version}/activar" class="en-linea"
                      hx-confirm="¿Usar la versión ${v.version}? La IA la usa desde la próxima respuesta.">
                      ${csrfField(csrf)}<button class="enlace">activar</button></form>`}
              </span>
            </li>`,
          )}</ul>`}
    </section>`;
  };

  // ───────────────────────────── página «IA de este flujo» ─────────────────────────────

  const flowPage = (req: FastifyRequest, reply: FastifyReply, t: Target, o: { problems?: string[]; draft?: string } = {}) => {
    const { conn, owner, flowName: name } = t;
    const csrf = req.session!.csrf_token;
    const own = getActiveAiContext(db, owner, name);
    const title = flowTitle(name, t.def);
    const text = o.draft ?? own?.text ?? '';
    const settings = getAiSettings(db, owner);
    const since = new Date(ctx.now().getTime() - 30 * 86_400_000);
    const costs = flowNumbers(db, owner).map((c) => ({ c, s: aiCostSince(db, c.id, since) }));
    const total = costs.reduce((a, x) => ({ calls: a.calls + x.s.calls, usd: a.usd + x.s.costUsd }), { calls: 0, usd: 0 });

    const warnings: Html[] = [];
    const noKey = missingKeyText(ctx, req.user!.id, owner);
    if (noKey) warnings.push(noKey);
    if (!allowed(owner)) warnings.push(html`El administrador no le dio permiso a esta cuenta para usar la IA.`);
    if (!own) warnings.push(html`Este flujo todavía no tiene prompt: la IA no responde preguntas en él hasta que lo guardes.`);

    return ctx.render(req, reply, {
      title: `IA · ${title}`,
      current: { id: conn, section: 'flujos' },
      body: html`<div class="encabezado"><h1>IA de este flujo</h1><span class="sutil">${title}</span></div>
        <p><a href="/c/${conn}/flujos/${name}">${icon('volver')} Volver al flujo</a></p>
        <p class="sutil">Cuando una clienta va en este flujo y escribe algo que el flujo no responde, la IA contesta siguiendo este
          prompt. Además entiende cuándo dice que pagó o que pagará después, y lee los comprobantes. Los cambios se aplican al
          momento.</p>
        ${warnings.length ? html`<div class="aviso aviso-error" role="alert"><ul>${warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}
        ${problemsBox(o.problems)}
        <div class="columnas columnas-editor">
          <div>
            ${contextForm(
              t,
              csrf,
              text,
              own?.version ?? 0,
              html`Todo lo que la IA necesita para responder en este flujo: quiénes son, qué ofrece el flujo, precios, cómo pagar,
                preguntas frecuentes y cómo quieres que responda. Donde escribas <code>{{banco}}</code> van tus datos de banco.
                El bot agrega siempre unas reglas fijas: no confirmar pagos sin comprobante, no reenviar el material y avisarte
                en tu chat «Yo» cuando haga falta una persona.`,
            )}
            ${versionsCard(t, csrf)}
          </div>
          <aside class="lateral">
            <section class="tarjeta" id="probar">
              <h2>Probar la IA</h2>
              <p class="ayuda">Escribe como una clienta que va en este flujo, también preguntas que se salen del flujo, y mira qué
                respondería. No se envía nada por WhatsApp.</p>
              <a class="boton" href="/c/${conn}/ia/probar?donde=${encodeURIComponent(`${name}|waiting_payment`)}">${icon('ia')} Probar en este flujo</a>
            </section>
            <section class="tarjeta" id="momentos">
              <h2>Cuándo responde</h2>
              <p class="ayuda">La IA responde las preguntas de la clienta cuando está en los momentos marcados. Mientras se envían
                los mensajes del flujo espera a que terminen. Entender «ya pagué» o «después» y leer comprobantes sigue
                funcionando aunque desmarques un momento.</p>
              <form method="post" action="${t.base}/momentos" class="formulario">
                ${csrfField(csrf)}
                <ul class="donde-casillas">${AI_FLOW_STAGES.map(
                  (s) => html`<li><label class="casilla">
                    <input type="checkbox" name="momento" value="${s}" ${aiStageOn(db, owner, name, s) ? 'checked' : ''}>
                    <span>${RUN_STATUS[s] ?? s}<small>${STAGE_HELP[s]}</small></span></label></li>`,
                )}</ul>
                <button>Guardar momentos</button>
              </form>
            </section>
            <section class="tarjeta" id="limite">
              <h2>Límite de respuestas</h2>
              <form method="post" action="${t.base}/limite" class="formulario">
                ${csrfField(csrf)}
                <label>Respuestas máximas por clienta cada 24 horas
                  <input name="limite" type="number" min="1" max="${MAX_AI_DAILY_LIMIT}" value="${settings.dailyLimit}" class="numero-corto" required></label>
                <p class="ayuda">Es el mismo para todos tus flujos. Si una clienta lo supera, la IA deja de responderle y te avisa.</p>
                <button>Guardar límite</button>
              </form>
            </section>
            <section class="tarjeta">
              <h2>Gasto de los últimos 30 días</h2>
              <dl class="datos">
                ${costs.map((x) => html`<dt>${x.c.name}</dt><dd>${fmtUsd(x.s.costUsd, 2)} · ${x.s.calls} ${x.s.calls === 1 ? 'uso' : 'usos'}</dd>`)}
                <dt><strong>Total</strong></dt><dd><strong>${fmtUsd(total.usd, 2)}</strong> · ${total.calls} ${total.calls === 1 ? 'uso' : 'usos'}</dd>
              </dl>
              <p class="ayuda">De todos tus flujos: respuestas, intenciones, fechas y comprobantes.</p>
              ${owner === req.user!.id && ctx.opts.aiKeys ? html`<p><a href="${AI_KEY_PATH}">Clave de la IA</a></p>` : ''}
            </section>
          </aside>
        </div>`,
    });
  };


  // ───────────────────────────── rutas ─────────────────────────────

  // La IA ya no tiene página propia: vive en cada flujo.
  app.get('/c/:conn/ia', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    return conn ? reply.redirect(`/c/${conn}/flujos`, 302) : reply;
  });

  app.get('/c/:conn/flujos/:name/ia', (req, reply) => {
    const t = flowTarget(req, reply);
    return t ? flowPage(req, reply, t) : reply;
  });

  app.post('/c/:conn/flujos/:name/ia/limite', (req, reply) => {
    const t = flowTarget(req, reply);
    if (!t) return reply;
    const limit = Number(field(req.body, 'limite'));
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_AI_DAILY_LIMIT) {
      reply.code(422);
      return flowPage(req, reply, t, { problems: [`El límite debe ser un número entero entre 1 y ${MAX_AI_DAILY_LIMIT}.`] });
    }
    const now = ctx.now();
    setAiSettings(db, t.owner, { dailyLimit: limit }, req.user!.id, now);
    logPanelAction(db, { userId: req.user!.id, connectionId: t.conn, action: 'ia_limite', detail: { flujo: t.flowName, limite: limit }, at: now });
    return reply.redirect(`${t.base}?aviso=ia_guardada#limite`, 303);
  });

  app.post('/c/:conn/flujos/:name/ia/momentos', (req, reply) => {
    const t = flowTarget(req, reply);
    if (!t) return reply;
    const chosen = new Set(fields(req.body, 'momento'));
    db.transaction(() => {
      for (const s of AI_FLOW_STAGES) setAiStage(db, t.owner, t.flowName, s, chosen.has(s));
    })();
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: t.conn,
      action: 'ia_momentos',
      detail: { flujo: t.flowName, momentos: AI_FLOW_STAGES.filter((s) => chosen.has(s)) },
      at: ctx.now(),
    });
    return reply.redirect(`${t.base}?aviso=momentos_guardados#momentos`, 303);
  });

  /** Revisar, volver a editar, guardar, activar y descargar versiones del prompt del flujo. */
  const contextRoutes = (prefix: string, resolve: (req: FastifyRequest, reply: FastifyReply) => Target | null) => {
    app.post(`${prefix}/contexto/revisar`, (req, reply) => {
      const t = resolve(req, reply);
      if (!t) return reply;
      const csrf = req.session!.csrf_token;
      const text = cleanContext(field(req.body, 'texto'));
      const active = getActiveAiContext(db, t.owner, t.flowName);
      const base = Number(field(req.body, 'base'));
      const stale = base !== (active?.version ?? 0);
      const check = checkContext(text, active?.text ?? null, variablesOf(t.conn, t.flowName));
      if (check.problems.length > 0) {
        reply.code(422);
        return flowPage(req, reply, t, { problems: check.problems, draft: text });
      }
      const diff = lineDiff(active?.text ?? '', text);
      const changed = diff.filter((d) => d.kind !== 'igual');
      const next = (listAiContextVersions(db, t.owner, t.flowName)[0]?.version ?? 0) + 1;
      const what = active ? `respecto a la versión ${active.version}` : '(es la primera versión)';
      return ctx.render(req, reply, {
        title: 'Revisar prompt',
        current: { id: t.conn, section: 'flujos' },
        body: html`<div class="encabezado"><h1>Revisar cambios</h1><span class="sutil">${label(t)}</span></div>
          ${stale ? html`<p class="aviso aviso-error">Mientras editabas se guardó o activó otra versión. Vuelve a abrir la página.</p>` : ''}
          ${check.warnings.length ? html`<div class="aviso aviso-info"><ul>${check.warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}
          <section class="tarjeta">
            ${changed.length === 0 && active
              ? html`<p>No hay cambios respecto a la versión activa.</p>`
              : html`<p>${changed.length} ${changed.length === 1 ? 'línea cambia' : 'líneas cambian'} ${what}:</p>
                <ul class="diff-lineas">${diff.map((d) =>
                  d.kind === 'igual'
                    ? html`<li class="diff-igual">${d.text || ' '}</li>`
                    : // En una sola línea: la lista respeta los espacios (pre-wrap).
                      html`<li class="diff-${d.kind}"><span aria-hidden="true">${d.kind === 'mas' ? '+' : '−'}</span><span class="sr">${d.kind === 'mas' ? 'Agregado: ' : 'Quitado: '}</span>${d.text || ' '}</li>`,
                )}</ul>`}
            <p class="sutil">${text.length.toLocaleString('es-CL')} caracteres · cada respuesta cuesta cerca de ${fmtUsd(estimateReplyCost(text.length))}.</p>
            <div class="fila-acciones">
              <form method="post" action="${t.base}/contexto/guardar" class="en-linea">
                ${csrfField(csrf)}
                <input type="hidden" name="base" value="${base}">
                <input type="hidden" name="texto" value="${text}">
                <button class="primario" ${(changed.length === 0 && active) || stale ? 'disabled' : ''}>Guardar como versión ${next}</button>
              </form>
              <form method="post" action="${t.base}/contexto/editar" class="en-linea">
                ${csrfField(csrf)}<input type="hidden" name="texto" value="${text}">
                <button>Volver a editar</button>
              </form>
            </div>
          </section>`,
      });
    });

    app.post(`${prefix}/contexto/editar`, (req, reply) => {
      const t = resolve(req, reply);
      return t ? flowPage(req, reply, t, { draft: cleanContext(field(req.body, 'texto')) }) : reply;
    });

    app.post(`${prefix}/contexto/guardar`, (req, reply) => {
      const t = resolve(req, reply);
      if (!t) return reply;
      const active = getActiveAiContext(db, t.owner, t.flowName);
      if (Number(field(req.body, 'base')) !== (active?.version ?? 0)) {
        return errorPage(ctx, req, reply, 409, 'Mientras editabas se guardó o activó otra versión del prompt. Vuelve a abrir la página.');
      }
      const text = cleanContext(field(req.body, 'texto'));
      const check = checkContext(text, active?.text ?? null, variablesOf(t.conn, t.flowName));
      if (check.problems.length > 0) {
        reply.code(422);
        return flowPage(req, reply, t, { problems: check.problems, draft: text });
      }
      const row = savePanelAiContext(db, t.owner, t.flowName, text, req.user!.id);
      if (!row) return reply.redirect(`${t.base}?aviso=contexto_sin_cambios`, 303);
      logPanelAction(db, {
        userId: req.user!.id,
        connectionId: t.conn,
        action: 'ia_contexto',
        detail: { flujo: t.flowName, version: row.version, caracteres: text.length },
        at: ctx.now(),
      });
      return reply.redirect(`${t.base}?aviso=contexto_guardado`, 303);
    });

    app.post(`${prefix}/contexto/versiones/:version/activar`, (req, reply) => {
      const t = resolve(req, reply);
      if (!t) return reply;
      const version = Number((req.params as { version: string }).version);
      const target = getAiContextVersion(db, t.owner, t.flowName, version);
      if (!target) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
      const check = checkContext(target.text, null, variablesOf(t.conn, t.flowName));
      if (check.problems.length > 0) {
        return errorPage(ctx, req, reply, 422, `No se puede activar la versión ${version}: ${check.problems.join(' ')}`);
      }
      const before = getActiveAiContext(db, t.owner, t.flowName)?.version ?? null;
      activateAiContextVersion(db, t.owner, t.flowName, version);
      logPanelAction(db, {
        userId: req.user!.id,
        connectionId: t.conn,
        action: 'ia_contexto_activar',
        detail: { flujo: t.flowName, version, antes: before },
        at: ctx.now(),
      });
      return reply.redirect(`${t.base}?aviso=contexto_activado`, 303);
    });

    app.get(`${prefix}/contexto/versiones/:version/md`, (req, reply) => {
      const t = resolve(req, reply);
      if (!t) return reply;
      const row = getAiContextVersion(db, t.owner, t.flowName, Number((req.params as { version: string }).version));
      if (!row) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
      const file = `prompt-${t.flowName}-v${row.version}.md`;
      return reply
        .type('text/markdown; charset=utf-8')
        .header('content-disposition', `attachment; filename="${file}"`)
        .send(`${row.text}\n`);
    });
  };

  contextRoutes('/c/:conn/flujos/:name/ia', flowTarget);
}
