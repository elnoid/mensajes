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
} from '../../db/repos/ai-contexts.js';
import {
  aiStageOn,
  getAiSettings,
  MAX_AI_DAILY_LIMIT,
  setAiSettings,
  setAiStage,
  setConnectionAiEnabled,
} from '../../db/repos/ai-settings.js';
import { type FlowOwner, flowOwnerOf, getActiveFlow, listFlowNames } from '../../db/repos/flows.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { getPanelUser } from '../../db/repos/panel-users.js';
import type { FlowDefinition } from '../../flows/schema.js';
import {
  checkContext,
  cleanContext,
  estimateReplyCost,
  fmtUsd,
  lineDiff,
  MAX_CONTEXT_CHARS,
} from '../ai-context.js';
import { field, fields, type PanelContext } from '../context.js';
import { flowTitle } from '../flow-editor.js';
import { flowNumbers } from '../flow-places.js';
import { fmtDateTime, type Html, html } from '../html.js';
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

/** Página «IA» de la cuenta: encendido, números, límite, momento «sin flujo», gasto y contexto general. */
export function aiRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  const authorName = (row: AiContextRow): string =>
    row.source === 'panel' ? (row.created_by ? (getPanelUser(db, row.created_by)?.username ?? 'panel') : 'panel') : 'archivo del servidor';

  /** La administradora permite que la cuenta use la IA (los números sin dueña no lo necesitan). */
  const allowed = (owner: FlowOwner): boolean => owner === null || getPanelUser(db, owner)?.ai_allowed === 1;

  const variablesOf = (conn: string): Record<string, string> | null => ctx.opts.live.setup(conn)?.variables ?? null;

  const page = (req: FastifyRequest, reply: FastifyReply, conn: string, o: { problems?: string[]; draft?: string } = {}) => {
    const owner = flowOwnerOf(db, conn);
    const csrf = req.session!.csrf_token;
    const settings = getAiSettings(db, owner);
    const numbers = flowNumbers(db, owner);
    const general = getActiveAiContext(db, owner, null);
    const versions = listAiContextVersions(db, owner, null);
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
        ${o.problems?.length
          ? html`<div class="aviso aviso-error" role="alert"><strong>No se guardó: corrige esto primero.</strong>
              <ul>${o.problems.map((p) => html`<li>${p}</li>`)}</ul></div>`
          : ''}
        <div class="columnas columnas-editor">
          <div>
            <section class="tarjeta" id="contexto">
              <h2>Contexto general</h2>
              <p class="ayuda">Lo que la IA sabe de tu emprendimiento: quiénes son, qué ofrecen, precios, cómo pagar y el tono.
                Se usa con las clientas que no van en un flujo y en los flujos que no tienen su propio contexto. Donde escribas
                <code>{{banco}}</code> van tus datos de banco.</p>
              <form method="post" action="/c/${conn}/ia/contexto/revisar" class="formulario">
                ${csrfField(csrf)}
                <input type="hidden" name="base" value="${general?.version ?? 0}">
                <label>Contexto
                  <textarea name="texto" rows="18" maxlength="${MAX_CONTEXT_CHARS + 2000}" placeholder="${CONTEXT_EXAMPLE}">${text}</textarea></label>
                <p class="sutil">${text.length.toLocaleString('es-CL')} de ${MAX_CONTEXT_CHARS.toLocaleString('es-CL')} caracteres ·
                  cada respuesta cuesta cerca de ${fmtUsd(estimateReplyCost(text.length))}.</p>
                <details class="ejemplo"><summary>Ver un ejemplo</summary><pre>${CONTEXT_EXAMPLE}</pre></details>
                <button class="primario">Revisar cambios</button>
              </form>
            </section>
            <section class="tarjeta versiones">
              <h2>Versiones del contexto general</h2>
              ${versions.length === 0
                ? html`<p class="sutil">Todavía no hay versiones.</p>`
                : html`<ul class="historial">${versions.map(
                    (v) => html`<li>
                      <span><strong>Versión ${v.version}</strong> ${v.active ? html`<span class="etiqueta etiqueta-flujo">activa</span>` : ''}</span>
                      <span class="sutil">${authorName(v)} · ${fmtDateTime(v.created_at)}</span>
                      <span class="historial-acciones">
                        <a href="/c/${conn}/ia/contexto/versiones/${v.version}/md" download>descargar</a>
                        ${v.active
                          ? ''
                          : html`<form method="post" action="/c/${conn}/ia/contexto/versiones/${v.version}/activar" class="en-linea"
                              hx-confirm="¿Volver a la versión ${v.version}? La IA la usa desde la próxima respuesta.">
                              ${csrfField(csrf)}<button class="enlace">activar</button></form>`}
                      </span>
                    </li>`,
                  )}</ul>`}
            </section>
          </div>
          <aside class="lateral">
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
                      <input type="checkbox" name="numero" value="${c.id}" ${(c as { ai_enabled?: number }).ai_enabled === 1 ? 'checked' : ''}>
                      <span>${c.name}${c.id === conn ? html` <span class="sutil">(este número)</span>` : ''}</span></label></li>`,
                  )}</ul>
                </fieldset>
                <label class="casilla"><input type="checkbox" name="sin_flujo" value="1" ${aiStageOn(db, owner, null, 'sin_flujo') ? 'checked' : ''}>
                  <span>Responder a clientas que no van en ningún flujo<small>Por ejemplo, alguien que escribe «hola» sin la frase de
                    inicio. En qué momentos responde dentro de cada flujo se elige en el editor del flujo.</small></span></label>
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
              <h2>Contexto de cada flujo</h2>
              ${flows.length === 0
                ? html`<p class="sutil">Tu cuenta todavía no tiene flujos.</p>`
                : html`<ul class="historial">${flows.map((n) => {
                    const a = getActiveFlow(db, owner, n);
                    const def = a ? (JSON.parse(a.definition_json) as FlowDefinition) : null;
                    return html`<li><a href="/c/${conn}/flujos/${n}">${flowTitle(n, def)}</a>
                      <span class="sutil">${ownFlows.has(n) ? 'Usa su propio contexto' : 'Usa el contexto general'}</span></li>`;
                  })}</ul>`}
            </section>
          </aside>
        </div>`,
    });
  };

  app.get('/c/:conn/ia', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return page(req, reply, conn);
  });

  app.post('/c/:conn/ia/ajustes', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const limit = Number(field(req.body, 'limite'));
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_AI_DAILY_LIMIT) {
      reply.code(422);
      return page(req, reply, conn, { problems: [`El límite debe ser un número entero entre 1 y ${MAX_AI_DAILY_LIMIT}.`] });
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

  app.post('/c/:conn/ia/contexto/revisar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const csrf = req.session!.csrf_token;
    const text = cleanContext(field(req.body, 'texto'));
    const active = getActiveAiContext(db, owner, null);
    const base = Number(field(req.body, 'base'));
    const stale = base !== (active?.version ?? 0);
    const check = checkContext(text, active?.text ?? null, variablesOf(conn));
    if (check.problems.length > 0) {
      reply.code(422);
      return page(req, reply, conn, { problems: check.problems, draft: text });
    }
    const diff = lineDiff(active?.text ?? '', text);
    const changed = diff.filter((d) => d.kind !== 'igual');
    const next = (listAiContextVersions(db, owner, null)[0]?.version ?? 0) + 1;
    return ctx.render(req, reply, {
      title: 'Revisar contexto',
      current: { id: conn, section: 'ia' },
      body: html`<div class="encabezado"><h1>Revisar cambios</h1><span class="sutil">Contexto general de la IA</span></div>
        ${stale ? html`<p class="aviso aviso-error">Mientras editabas se guardó o activó otra versión. Vuelve a abrir la página.</p>` : ''}
        ${check.warnings.length ? html`<div class="aviso aviso-info"><ul>${check.warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}
        <section class="tarjeta">
          ${changed.length === 0
            ? html`<p>No hay cambios respecto a la versión activa.</p>`
            : html`<p>${changed.length} ${changed.length === 1 ? 'línea cambia' : 'líneas cambian'}
                ${active ? `respecto a la versión ${active.version}` : '(es la primera versión)'}:</p>
              <ul class="diff-lineas">${diff.map((d) =>
                d.kind === 'igual'
                  ? html`<li class="diff-igual">${d.text || ' '}</li>`
                  : // En una sola línea: la lista respeta los espacios (pre-wrap).
                    html`<li class="diff-${d.kind}"><span aria-hidden="true">${d.kind === 'mas' ? '+' : '−'}</span><span class="sr">${d.kind === 'mas' ? 'Agregado: ' : 'Quitado: '}</span>${d.text || ' '}</li>`,
              )}</ul>`}
          <p class="sutil">${text.length.toLocaleString('es-CL')} caracteres · cada respuesta cuesta cerca de ${fmtUsd(estimateReplyCost(text.length))}.</p>
          <div class="fila-acciones">
            <form method="post" action="/c/${conn}/ia/contexto/guardar" class="en-linea">
              ${csrfField(csrf)}
              <input type="hidden" name="base" value="${base}">
              <input type="hidden" name="texto" value="${text}">
              <button class="primario" ${changed.length === 0 || stale ? 'disabled' : ''}>Guardar como versión ${next}</button>
            </form>
            <form method="post" action="/c/${conn}/ia/contexto/editar" class="en-linea">
              ${csrfField(csrf)}<input type="hidden" name="texto" value="${text}">
              <button>Volver a editar</button>
            </form>
          </div>
        </section>`,
    });
  });

  /** «Volver a editar» desde la revisión: la página con el borrador. */
  app.post('/c/:conn/ia/contexto/editar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return page(req, reply, conn, { draft: cleanContext(field(req.body, 'texto')) });
  });

  app.post('/c/:conn/ia/contexto/guardar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const active = getActiveAiContext(db, owner, null);
    if (Number(field(req.body, 'base')) !== (active?.version ?? 0)) {
      return errorPage(ctx, req, reply, 409, 'Mientras editabas se guardó o activó otra versión del contexto. Vuelve a abrir la página.');
    }
    const text = cleanContext(field(req.body, 'texto'));
    const check = checkContext(text, active?.text ?? null, variablesOf(conn));
    if (check.problems.length > 0) {
      reply.code(422);
      return page(req, reply, conn, { problems: check.problems, draft: text });
    }
    const row = savePanelAiContext(db, owner, null, text, req.user!.id);
    if (!row) return reply.redirect(`/c/${conn}/ia?aviso=contexto_sin_cambios`, 303);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'ia_contexto',
      detail: { flujo: null, version: row.version, caracteres: text.length },
      at: ctx.now(),
    });
    return reply.redirect(`/c/${conn}/ia?aviso=contexto_guardado`, 303);
  });

  app.post('/c/:conn/ia/contexto/versiones/:version/activar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const version = Number((req.params as { version: string }).version);
    const target = getAiContextVersion(db, owner, null, version);
    if (!target) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
    const check = checkContext(target.text, null, variablesOf(conn));
    if (check.problems.length > 0) {
      return errorPage(ctx, req, reply, 422, `No se puede activar la versión ${version}: ${check.problems.join(' ')}`);
    }
    const before = getActiveAiContext(db, owner, null)?.version ?? null;
    activateAiContextVersion(db, owner, null, version);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'ia_contexto_activar',
      detail: { flujo: null, version, antes: before },
      at: ctx.now(),
    });
    return reply.redirect(`/c/${conn}/ia?aviso=contexto_activado`, 303);
  });

  app.get('/c/:conn/ia/contexto/versiones/:version/md', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const row = getAiContextVersion(db, flowOwnerOf(db, conn), null, Number((req.params as { version: string }).version));
    if (!row) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
    return reply
      .type('text/markdown; charset=utf-8')
      .header('content-disposition', `attachment; filename="contexto-general-v${row.version}.md"`)
      .send(`${row.text}\n`);
  });

}
