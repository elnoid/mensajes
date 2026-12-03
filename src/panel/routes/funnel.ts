import type { FastifyInstance } from 'fastify';
import { getActiveFlow, getFlowVersion, listFlowNames, listFlowVersions } from '../../db/repos/flows.js';
import type { FlowDefinition } from '../../flows/schema.js';
import { type PanelContext, query } from '../context.js';
import { computeFunnel } from '../funnel.js';
import { html } from '../html.js';
import { END_REASON, RUN_STATUS } from '../labels.js';
import { requireConnection } from './connections.js';

const PERIODS: Record<string, { label: string; days: number | null }> = {
  '7': { label: 'Últimos 7 días', days: 7 },
  '30': { label: 'Últimos 30 días', days: 30 },
  '90': { label: 'Últimos 90 días', days: 90 },
  todo: { label: 'Todo', days: null },
};

const EVENT_LABEL: Record<string, string> = {
  'intent:ya_pague': 'Dijo que ya pagó',
  'intent:pago_mas_tarde': 'Pagará más tarde',
  'intent:no_me_interesa': 'No le interesa',
  receipt_valid: 'Comprobante válido',
  receipt_doubtful: 'Comprobante dudoso',
  receipt_not_receipt: 'Envió una imagen que no era comprobante',
  reminder_scheduled: 'Recordatorio agendado a su hora',
  reminder_default: 'Recordatorio al día siguiente (no se entendió la fecha)',
};

const pct = (n: number, total: number): string => (total > 0 ? `${Math.round((n / total) * 100)} %` : '—');

export function funnelRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  app.get('/c/:conn/embudo', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const names = listFlowNames(db, conn);
    const name = names.includes(query(req, 'flujo')) ? query(req, 'flujo') : names[0];
    const periodKey = query(req, 'periodo') in PERIODS ? query(req, 'periodo') : '30';
    const period = PERIODS[periodKey]!;
    const versions = name ? listFlowVersions(db, conn, name) : [];
    const vParam = Number(query(req, 'version'));
    const version = versions.some((v) => v.version === vParam) ? vParam : null;
    const row = name ? (version ? getFlowVersion(db, conn, name, version) : getActiveFlow(db, conn, name)) : undefined;

    if (!name || !row) {
      return ctx.render(req, reply, {
        title: 'Embudo',
        current: { id: conn, section: 'embudo' },
        body: html`<h1>Embudo</h1><p class="tarjeta vacio">Esta conexión no tiene flujos todavía.</p>`,
      });
    }
    const def = JSON.parse(row.definition_json) as FlowDefinition;
    const since = period.days ? new Date(ctx.now().getTime() - period.days * 86_400_000) : null;
    const f = computeFunnel(db, conn, name, def, { since, version });
    const max = Math.max(f.started, 1);
    let lastSeq = '';

    return ctx.render(req, reply, {
      title: 'Embudo',
      current: { id: conn, section: 'embudo' },
      body: html`<h1>Embudo</h1>
        <form class="filtros" method="get" action="/c/${conn}/embudo" hx-get="/c/${conn}/embudo" hx-target="main"
          hx-select="main" hx-swap="outerHTML" hx-push-url="true" hx-trigger="change">
          ${names.length > 1
            ? html`<label>Flujo <select name="flujo">${names.map((n) => html`<option ${n === name ? 'selected' : ''}>${n}</option>`)}</select></label>`
            : html`<input type="hidden" name="flujo" value="${name}">`}
          <label>Período <select name="periodo">${Object.entries(PERIODS).map(
            ([k, p]) => html`<option value="${k}" ${k === periodKey ? 'selected' : ''}>${p.label}</option>`,
          )}</select></label>
          <label>Versión <select name="version"><option value="">Todas</option>${versions.map(
            (v) => html`<option value="${v.version}" ${v.version === version ? 'selected' : ''}>v${v.version}${v.active ? ' (activa)' : ''}</option>`,
          )}</select></label>
          <noscript><button>Ver</button></noscript>
        </form>
        <div class="columnas columnas-embudo">
          <section class="tarjeta">
            <h2>${f.started} ${f.started === 1 ? 'clienta inició' : 'clientas iniciaron'} el flujo</h2>
            ${f.started === 0
              ? html`<p class="vacio">Sin datos en este período.</p>`
              : html`<div class="tabla-scroll"><table class="embudo">
                  <thead><tr><th>Paso</th><th>Qué</th><th class="num">Llegaron</th><th class="num">%</th><th class="barra-col"></th></tr></thead>
                  <tbody>${f.rows.map((r) => {
                    const head = r.sequence !== lastSeq ? html`<tr class="secuencia"><th colspan="5">Secuencia «${r.sequence}»</th></tr>` : '';
                    lastSeq = r.sequence;
                    return html`${head}<tr class="paso-${r.kind}">
                      <td><code>${r.id}</code></td><td>${r.kind}: ${r.label}</td>
                      <td class="num">${r.count}</td><td class="num">${pct(r.count, f.started)}</td>
                      <td class="barra-col"><progress max="${max}" value="${r.count}">${pct(r.count, f.started)}</progress></td>
                    </tr>`;
                  })}</tbody>
                </table></div>`}
          </section>
          <aside class="lateral">
            <section class="tarjeta"><h2>Dónde están ahora</h2>
              <ul class="conteos">${f.statuses.map(
                (s) => html`<li><span>${RUN_STATUS[s.status] ?? s.status}</span><strong>${s.count}</strong></li>`,
              )}</ul>
              ${f.endReasons.length
                ? html`<h3>Motivos de cierre</h3><ul class="conteos">${f.endReasons.map(
                    (s) => html`<li><span>${END_REASON[s.reason] ?? s.reason}</span><strong>${s.count}</strong></li>`,
                  )}</ul>`
                : ''}
            </section>
            <section class="tarjeta"><h2>Respuestas y comprobantes</h2>
              ${f.events.length === 0
                ? html`<p class="sutil">Sin datos.</p>`
                : html`<ul class="conteos">${f.events.map(
                    (e) => html`<li><span>${EVENT_LABEL[e.event] ?? e.event}</span><strong>${e.count}</strong></li>`,
                  )}</ul>`}
            </section>
            <section class="tarjeta"><h2>Etiquetas</h2>
              ${f.tags.length === 0
                ? html`<p class="sutil">Sin etiquetas.</p>`
                : html`<ul class="conteos">${f.tags.map(
                    (t) => html`<li><a href="/c/${conn}/chats?etiqueta=${encodeURIComponent(t.tag)}">${t.tag}</a><strong>${t.count}</strong></li>`,
                  )}</ul>`}
            </section>
          </aside>
        </div>`,
    });
  });
}
