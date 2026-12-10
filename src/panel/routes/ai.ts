import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { aiCostSince } from '../../db/repos/ai-calls.js';
import {
  activateAiContextVersion,
  type AiContextRow,
  getActiveAiContext,
  getAiContextVersion,
  listAiContextVersions,
  listFlowsWithOwnAiContext,
  savePanelAiContext,
  useGeneralAiContext,
} from '../../db/repos/ai-contexts.js';
import {
  AI_FLOW_STAGES,
  aiStageOn,
  aiStatusFor,
  getAiSettings,
  MAX_AI_DAILY_LIMIT,
  setAiSettings,
  setAiStage,
  setConnectionAiEnabled,
} from '../../db/repos/ai-settings.js';
import { type FlowOwner, flowOwnerOf, getActiveFlow, listFlowNames, listFlowTargets } from '../../db/repos/flows.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { getPanelUser } from '../../db/repos/panel-users.js';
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
import { requireConnection } from './connections.js';

const CONTEXT_EXAMPLE = `# Nombre del emprendimiento

Quiénes somos y qué ofrecemos, en dos o tres frases.

## Cómo funciona
- Qué recibe la clienta y cómo.
- Precios o aportes sugeridos.
- Cómo pagar: {{banco}}
- Qué hacer después de pagar (por ejemplo, enviar el comprobante por este chat).

## Tono
- Cercano y cálido; tutea. Emojis con moderación.`;

/** Explicación de cada momento del flujo en la página de la IA del flujo. */
const STAGE_HELP: Record<(typeof AI_FLOW_STAGES)[number], string> = {
  waiting_reply: 'El flujo le hizo una pregunta y espera que conteste.',
  waiting_payment: 'Ya recibió todo y el flujo espera su aporte o pago.',
  asking_when: 'Dijo que pagará después y el flujo le preguntó cuándo recordárselo.',
  paid: 'Su comprobante fue validado.',
  lost: 'Dijo que no le interesa.',
  completed: 'El flujo terminó.',
  cancelled: 'El flujo se cerró (no respondió, se pausó el bot, etc.).',
};

/** De qué contexto se trata: el general de la cuenta o el propio de un flujo. */
type Target = {
  conn: string;
  owner: FlowOwner;
  /** null = contexto general. */
  flowName: string | null;
  def: FlowDefinition | null;
  /** Ruta de su página (las acciones cuelgan de `${base}/contexto/...`). */
  base: string;
};

/**
 * IA en el panel: página «IA» de la cuenta (encendido, números, límite, «sin flujo», gasto y contexto
 * general) y página «IA de este flujo» (contexto propio y momentos en que responde). Revisar, guardar,
 * activar y descargar versiones funcionan igual para los dos contextos.
 */
export function aiRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  const authorName = (row: AiContextRow): string =>
    row.source === 'panel' ? (row.created_by ? (getPanelUser(db, row.created_by)?.username ?? 'panel') : 'panel') : 'archivo del servidor';

  /** La administradora permite que la cuenta use la IA (los números sin dueña no lo necesitan). */
  const allowed = (owner: FlowOwner): boolean => owner === null || getPanelUser(db, owner)?.ai_allowed === 1;

  const variablesOf = (conn: string): Record<string, string> | null => ctx.opts.live.setup(conn)?.variables ?? null;

  const generalTarget = (req: FastifyRequest, reply: FastifyReply): Target | null => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return null;
    return { conn, owner: flowOwnerOf(db, conn), flowName: null, def: null, base: `/c/${conn}/ia` };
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

  const label = (t: Target) => (t.flowName ? `Contexto propio de «${flowTitle(t.flowName, t.def)}»` : 'Contexto general');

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
        <label>Contexto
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
      <h2>Versiones ${t.flowName ? 'del contexto propio' : 'del contexto general'}</h2>
      ${versions.length === 0
        ? html`<p class="sutil">Todavía no hay versiones.</p>`
        : html`<ul class="historial">${versions.map(
            (v) => html`<li>
              <span><strong>Versión ${v.version}</strong> ${v.active ? html`<span class="etiqueta etiqueta-flujo">activa</span>` : ''}</span>
              <span class="sutil">${authorName(v)} · ${fmtDateTime(v.created_at)}</span>
              <span class="historial-acciones">
                <a href="${t.base}/contexto/versiones/${v.version}/md" download>descargar</a>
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

  // ───────────────────────────── página «IA» de la cuenta ─────────────────────────────

  const generalPage = (req: FastifyRequest, reply: FastifyReply, t: Target, o: { problems?: string[]; draft?: string } = {}) => {
    const { conn, owner } = t;
    const csrf = req.session!.csrf_token;
    const settings = getAiSettings(db, owner);
    const numbers = flowNumbers(db, owner);
    const general = getActiveAiContext(db, owner, null);
    const since = new Date(ctx.now().getTime() - 30 * 86_400_000);
    const costs = numbers.map((c) => ({ c, s: aiCostSince(db, c.id, since) }));
    const total = costs.reduce((a, x) => ({ calls: a.calls + x.s.calls, usd: a.usd + x.s.costUsd }), { calls: 0, usd: 0 });
    const ownFlows = new Set(listFlowsWithOwnAiContext(db, owner));
    const flows = listFlowNames(db, owner);
    const text = o.draft ?? general?.text ?? '';

    const warnings: Html[] = [];
    if (ctx.opts.aiAvailable === false) {
      warnings.push(html`Falta la clave de la IA en el servidor (<code>ANTHROPIC_API_KEY</code> en <code>.env</code>): por ahora
        la IA no responde en ningún número.`);
    }
    if (!allowed(owner)) warnings.push(html`La administradora no le dio permiso a esta cuenta para usar la IA.`);
    if (!general) warnings.push(html`Falta el contexto general: sin él la IA no responde a quienes no van en un flujo con contexto propio.`);

    return ctx.render(req, reply, {
      title: 'IA',
      current: { id: conn, section: 'ia' },
      body: html`<div class="encabezado"><h1>IA</h1></div>
        <p class="sutil">La IA responde las preguntas de tus clientas con la información que escribas aquí, entiende cuándo dicen
          que pagaron o que pagarán después, y lee los comprobantes. Los cambios se aplican al momento.</p>
        ${warnings.length ? html`<div class="aviso aviso-error" role="alert"><ul>${warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}
        ${problemsBox(o.problems)}
        <div class="columnas columnas-editor">
          <div>
            ${contextForm(
              t,
              csrf,
              text,
              general?.version ?? 0,
              html`Lo que la IA sabe de tu emprendimiento: quiénes son, qué ofrecen, precios, cómo pagar y el tono. Se usa con las
                clientas que no van en un flujo y en los flujos que no tienen su propio contexto. Donde escribas
                <code>{{banco}}</code> van tus datos de banco.`,
            )}
            ${versionsCard(t, csrf)}
          </div>
          <aside class="lateral">
            <section class="tarjeta" id="probar">
              <h2>Probar la IA</h2>
              <p class="ayuda">Escribe como si fueras una clienta, también preguntas que se salen del flujo, y mira qué respondería.
                No se envía nada por WhatsApp.</p>
              <a class="boton" href="/c/${conn}/ia/probar">${icon('ia')} Probar la IA</a>
            </section>
            <section class="tarjeta" id="ajustes">
              <h2>Encendido</h2>
              <form method="post" action="/c/${conn}/ia/ajustes" class="formulario">
                ${csrfField(csrf)}
                <label class="casilla"><input type="checkbox" name="encendida" value="1" ${settings.enabled ? 'checked' : ''}>
                  <span>IA encendida en mi cuenta<small>Apagada, el bot sigue con los flujos, pero sin responder preguntas, y los
                    comprobantes quedan para revisar a mano.</small></span></label>
                <fieldset>
                  <legend>Dónde funciona</legend>
                  <ul class="donde-casillas">${numbers.map(
                    (c) => html`<li><label class="casilla">
                      <input type="checkbox" name="numero" value="${c.id}" ${c.ai_enabled === 1 ? 'checked' : ''}>
                      <span>${c.name}${c.id === conn ? html` <span class="sutil">(este número)</span>` : ''}</span></label></li>`,
                  )}</ul>
                </fieldset>
                <label class="casilla"><input type="checkbox" name="sin_flujo" value="1" ${aiStageOn(db, owner, null, 'sin_flujo') ? 'checked' : ''}>
                  <span>Responder a clientas que no van en ningún flujo<small>Por ejemplo, alguien que escribe «hola» sin la frase de
                    inicio. En qué momentos responde dentro de cada flujo se elige en la IA de cada flujo (abajo).</small></span></label>
                <label>Respuestas máximas por clienta cada 24 horas
                  <input name="limite" type="number" min="1" max="${MAX_AI_DAILY_LIMIT}" value="${settings.dailyLimit}" class="numero-corto" required></label>
                <button>Guardar</button>
              </form>
            </section>
            <section class="tarjeta">
              <h2>Gasto de los últimos 30 días</h2>
              <dl class="datos">
                ${costs.map((x) => html`<dt>${x.c.name}</dt><dd>${fmtUsd(x.s.costUsd, 2)} · ${x.s.calls} ${x.s.calls === 1 ? 'uso' : 'usos'}</dd>`)}
                <dt><strong>Total</strong></dt><dd><strong>${fmtUsd(total.usd, 2)}</strong> · ${total.calls} ${total.calls === 1 ? 'uso' : 'usos'}</dd>
              </dl>
              <p class="ayuda">Cuenta respuestas, intenciones, fechas y comprobantes.</p>
            </section>
            <section class="tarjeta">
              <h2>IA de cada flujo</h2>
              ${flows.length === 0
                ? html`<p class="sutil">Tu cuenta todavía no tiene flujos.</p>`
                : html`<ul class="historial">${flows.map((n) => {
                    const a = getActiveFlow(db, owner, n);
                    const def = a ? (JSON.parse(a.definition_json) as FlowDefinition) : null;
                    const on = AI_FLOW_STAGES.filter((s) => aiStageOn(db, owner, n, s)).length;
                    return html`<li><a href="/c/${conn}/flujos/${n}/ia">${flowTitle(n, def)}</a>
                      <span class="sutil">${ownFlows.has(n) ? 'Usa su propio contexto' : 'Usa el contexto general'} ·
                        responde en ${on} de ${AI_FLOW_STAGES.length} momentos</span></li>`;
                  })}</ul>`}
            </section>
          </aside>
        </div>`,
    });
  };

  // ───────────────────────────── página «IA de este flujo» ─────────────────────────────

  const flowPage = (req: FastifyRequest, reply: FastifyReply, t: Target, o: { problems?: string[]; draft?: string } = {}) => {
    const { conn, owner, flowName } = t;
    const name = flowName!;
    const csrf = req.session!.csrf_token;
    const own = getActiveAiContext(db, owner, name);
    const general = getActiveAiContext(db, owner, null);
    const title = flowTitle(name, t.def);
    // Sin contexto propio, el cuadro parte con el general para editarlo a partir de él.
    const text = o.draft ?? own?.text ?? general?.text ?? '';
    const numbers = new Map(flowNumbers(db, owner).map((c) => [c.id, c.name]));
    const targets = listFlowTargets(db, owner, name).filter((id) => numbers.has(id));
    const off = targets.filter((id) => !aiStatusFor(db, id).active).map((id) => numbers.get(id)!);

    return ctx.render(req, reply, {
      title: `IA · ${title}`,
      current: { id: conn, section: 'flujos' },
      body: html`<div class="encabezado"><h1>IA de este flujo</h1><span class="sutil">${title}</span></div>
        <p><a href="/c/${conn}/flujos/${name}">${icon('volver')} Volver al flujo</a></p>
        ${off.length
          ? html`<p class="aviso aviso-info">La IA no responde en ${off.join(', ')}: está apagada en la cuenta o en ese número.
              <a href="/c/${conn}/ia">Ver la IA de la cuenta</a></p>`
          : ''}
        ${problemsBox(o.problems)}
        <div class="columnas columnas-editor">
          <div>
            <section class="tarjeta" id="usa">
              <h2>Qué contexto usa</h2>
              ${own
                ? html`<p>Este flujo usa <strong>su propio contexto</strong> (versión ${own.version}).</p>
                    <form method="post" action="${t.base}/usar-general" class="en-linea"
                      hx-confirm="¿Usar el contexto general en este flujo? Sus versiones quedan guardadas.">
                      ${csrfField(csrf)}<button>Usar el contexto general</button></form>`
                : html`<p>Este flujo usa <strong>el contexto general</strong> de la cuenta${general ? '' : ', que todavía no está escrito'}.
                    <a href="/c/${conn}/ia#contexto">Ver el contexto general</a></p>
                    <p class="ayuda">Si este flujo vende o explica algo distinto, escríbele su propio contexto abajo. El cuadro
                      parte con el contexto general para que lo ajustes.</p>`}
            </section>
            ${contextForm(
              t,
              csrf,
              text,
              own?.version ?? 0,
              html`Lo que la IA sabe cuando la clienta va en este flujo: qué ofrece, precios, cómo pagar y el tono. Donde
                escribas <code>{{banco}}</code> van tus datos de banco.`,
            )}
            ${versionsCard(t, csrf)}
          </div>
          <aside class="lateral">
            <section class="tarjeta" id="probar">
              <h2>Probar la IA</h2>
              <p class="ayuda">Escribe como una clienta que va en este flujo y mira qué respondería la IA. No se envía nada por
                WhatsApp.</p>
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
          </aside>
        </div>`,
    });
  };

  const pageFor = (req: FastifyRequest, reply: FastifyReply, t: Target, o: { problems?: string[]; draft?: string } = {}) =>
    t.flowName ? flowPage(req, reply, t, o) : generalPage(req, reply, t, o);

  // ───────────────────────────── rutas ─────────────────────────────

  app.get('/c/:conn/ia', (req, reply) => {
    const t = generalTarget(req, reply);
    return t ? generalPage(req, reply, t) : reply;
  });

  app.get('/c/:conn/flujos/:name/ia', (req, reply) => {
    const t = flowTarget(req, reply);
    return t ? flowPage(req, reply, t) : reply;
  });

  app.post('/c/:conn/ia/ajustes', (req, reply) => {
    const t = generalTarget(req, reply);
    if (!t) return reply;
    const { conn, owner } = t;
    const limit = Number(field(req.body, 'limite'));
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_AI_DAILY_LIMIT) {
      reply.code(422);
      return generalPage(req, reply, t, { problems: [`El límite debe ser un número entero entre 1 y ${MAX_AI_DAILY_LIMIT}.`] });
    }
    const enabled = field(req.body, 'encendida') === '1';
    const chosen = new Set(fields(req.body, 'numero'));
    const now = ctx.now();
    const numbers = flowNumbers(db, owner);
    db.transaction(() => {
      setAiSettings(db, owner, { enabled, dailyLimit: limit }, req.user!.id, now);
      for (const c of numbers) setConnectionAiEnabled(db, c.id, chosen.has(c.id), now);
      setAiStage(db, owner, null, 'sin_flujo', field(req.body, 'sin_flujo') === '1');
    })();
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'ia_ajustes',
      detail: {
        encendida: enabled,
        limite: limit,
        numeros: numbers.filter((c) => chosen.has(c.id)).map((c) => c.id),
        sin_flujo: field(req.body, 'sin_flujo') === '1',
      },
      at: now,
    });
    return reply.redirect(`/c/${conn}/ia?aviso=ia_guardada`, 303);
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

  app.post('/c/:conn/flujos/:name/ia/usar-general', (req, reply) => {
    const t = flowTarget(req, reply);
    if (!t) return reply;
    useGeneralAiContext(db, t.owner, t.flowName!);
    logPanelAction(db, { userId: req.user!.id, connectionId: t.conn, action: 'ia_usar_general', detail: { flujo: t.flowName }, at: ctx.now() });
    return reply.redirect(`${t.base}?aviso=usa_general`, 303);
  });

  /** Revisar, volver a editar, guardar, activar y descargar: iguales para el contexto general y el de un flujo. */
  const contextRoutes = (prefix: string, resolve: (req: FastifyRequest, reply: FastifyReply) => Target | null) => {
    app.post(`${prefix}/contexto/revisar`, (req, reply) => {
      const t = resolve(req, reply);
      if (!t) return reply;
      const csrf = req.session!.csrf_token;
      const text = cleanContext(field(req.body, 'texto'));
      const active = getActiveAiContext(db, t.owner, t.flowName);
      const base = Number(field(req.body, 'base'));
      const stale = base !== (active?.version ?? 0);
      const check = checkContext(text, active?.text ?? null, variablesOf(t.conn));
      if (check.problems.length > 0) {
        reply.code(422);
        return pageFor(req, reply, t, { problems: check.problems, draft: text });
      }
      // Un flujo sin contexto propio se compara con el general, que es lo que usa hoy.
      const compared = active ?? (t.flowName ? getActiveAiContext(db, t.owner, null) : undefined);
      const diff = lineDiff(compared?.text ?? '', text);
      const changed = diff.filter((d) => d.kind !== 'igual');
      const next = (listAiContextVersions(db, t.owner, t.flowName)[0]?.version ?? 0) + 1;
      const what = active
        ? `respecto a la versión ${active.version}`
        : compared
          ? 'respecto al contexto general que usa hoy'
          : '(es la primera versión)';
      return ctx.render(req, reply, {
        title: 'Revisar contexto',
        current: { id: t.conn, section: t.flowName ? 'flujos' : 'ia' },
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
      return t ? pageFor(req, reply, t, { draft: cleanContext(field(req.body, 'texto')) }) : reply;
    });

    app.post(`${prefix}/contexto/guardar`, (req, reply) => {
      const t = resolve(req, reply);
      if (!t) return reply;
      const active = getActiveAiContext(db, t.owner, t.flowName);
      if (Number(field(req.body, 'base')) !== (active?.version ?? 0)) {
        return errorPage(ctx, req, reply, 409, 'Mientras editabas se guardó o activó otra versión del contexto. Vuelve a abrir la página.');
      }
      const text = cleanContext(field(req.body, 'texto'));
      const check = checkContext(text, active?.text ?? null, variablesOf(t.conn));
      if (check.problems.length > 0) {
        reply.code(422);
        return pageFor(req, reply, t, { problems: check.problems, draft: text });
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
      const check = checkContext(target.text, null, variablesOf(t.conn));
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
      const file = t.flowName ? `contexto-${t.flowName}-v${row.version}.md` : `contexto-general-v${row.version}.md`;
      return reply
        .type('text/markdown; charset=utf-8')
        .header('content-disposition', `attachment; filename="${file}"`)
        .send(`${row.text}\n`);
    });
  };

  contextRoutes('/c/:conn/ia', generalTarget);
  contextRoutes('/c/:conn/flujos/:name/ia', flowTarget);
}
