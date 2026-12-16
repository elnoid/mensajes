import type { FastifyInstance } from 'fastify';
import { flowOwnerOf, getActiveFlow, getFlowVersion, listFlowNames, listFlowVersions } from '../../db/repos/flows.js';
import type { FlowDefinition } from '../../flows/schema.js';
import { type PanelContext, query } from '../context.js';
import { type FunnelRow, computeFunnel } from '../funnel.js';
import { humanize } from '../board.js';
import { type Html, html } from '../html.js';
import { END_REASON, RUN_STATUS } from '../labels.js';
import { scopeFor, scopeSelector, withScope } from '../scope.js';
import { requireConnection } from './connections.js';

const PERIODS: Record<string, { label: string; days: number | null }> = {
  '7': { label: '7 días', days: 7 },
  '30': { label: '30 días', days: 30 },
  '90': { label: '90 días', days: 90 },
  todo: { label: 'Todo', days: null },
};

const KIND_LABEL: Record<FunnelRow['kind'], string> = {
  texto: 'Mensaje',
  audio: 'Nota de voz',
  imagen: 'Imagen',
  documento: 'PDF',
  espera: 'Respuesta',
  recordatorio: 'Recordatorio',
  seguimiento: 'Seguimiento',
};

const EVENT_LABEL: Record<string, string> = {
  'intent:ya_pague': 'Dijo que ya pagó',
  'intent:pago_mas_tarde': 'Pagará más tarde',
  'intent:no_me_interesa': 'No le interesa',
  receipt_valid: 'Comprobante válido',
  receipt_doubtful: 'Comprobante dudoso',
  receipt_not_receipt: 'Envió una imagen que no era comprobante',
  wa_label: 'Quedó con la etiqueta «Pagado» en WhatsApp',
  wa_label_failed: 'No se pudo poner la etiqueta en WhatsApp',
  reminder_scheduled: 'Recordatorio agendado a su hora',
  reminder_default: 'Recordatorio al día siguiente (no se entendió la fecha)',
};

const share = (n: number, total: number): number => (total > 0 ? Math.min(100, Math.round((n / total) * 100)) : 0);
const pct = (n: number, total: number): string => (total > 0 ? `${share(n, total)} %` : '—');
const bar = (n: number, total: number): Html =>
  html`<span class="pista" aria-hidden="true"><span class="relleno ancho-${share(n, total)}"></span></span>`;

export function funnelRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  app.get('/c/:conn/embudo', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const scope = scopeFor(ctx, req, conn);
    const names = listFlowNames(db, owner);
    const name = names.includes(query(req, 'flujo')) ? query(req, 'flujo') : names[0];
    const periodKey = query(req, 'periodo') in PERIODS ? query(req, 'periodo') : '30';
    const period = PERIODS[periodKey]!;
    const versions = name ? listFlowVersions(db, owner, name) : [];
    const vParam = Number(query(req, 'version'));
    const version = versions.some((v) => v.version === vParam) ? vParam : null;
    const row = name ? (version ? getFlowVersion(db, owner, name, version) : getActiveFlow(db, owner, name)) : undefined;

    if (!name || !row) {
      return ctx.render(req, reply, {
        title: 'Embudo',
        current: { id: conn, section: 'embudo' },
        body: html`<h1>Embudo</h1><p class="tarjeta vacio">Tu cuenta no tiene flujos todavía.</p>`,
      });
    }
    const def = JSON.parse(row.definition_json) as FlowDefinition;
    const since = period.days ? new Date(ctx.now().getTime() - period.days * 86_400_000) : null;
    const f = computeFunnel(db, scope.ids, owner, name, def, { since, version });

    const periodHref = (k: string) => {
      const q = new URLSearchParams({ flujo: name, periodo: k });
      if (version) q.set('version', String(version));
      return withScope(scope, `/c/${conn}/embudo?${q.toString()}`);
    };
    const plural = (n: number, one: string, many: string) => `${n.toLocaleString('es-CL')} ${n === 1 ? one : many}`;
    const bySequence = new Map<string, FunnelRow[]>();
    for (const r of f.rows) bySequence.set(r.sequence, [...(bySequence.get(r.sequence) ?? []), r]);
    const seqTitle = (s: string) => (s === def.start ? 'Secuencia principal' : humanize(s));
    const list = (items: { label: Html | string; count: number }[], empty: string) =>
      items.length === 0
        ? html`<p class="sutil">${empty}</p>`
        : html`<ul class="conteos">${items.map((i) => html`<li><span>${i.label}</span><strong>${i.count}</strong></li>`)}</ul>`;

    return ctx.render(req, reply, {
      title: 'Embudo',
      current: { id: conn, section: 'embudo' },
      body: html`<div class="encabezado"><h1>Embudo</h1>
          <nav class="segmentos" aria-label="Período">${Object.entries(PERIODS).map(
            ([k, p]) => html`<a href="${periodHref(k)}" class="${k === periodKey ? 'activa' : ''}" ${k === periodKey ? html`aria-current="page"` : ''}>${p.label}</a>`,
          )}</nav></div>
        ${scopeSelector(ctx, req, scope, '/embudo', new URLSearchParams({ flujo: name, periodo: periodKey }).toString())}
        <form class="filtros" method="get" action="/c/${conn}/embudo" hx-get="/c/${conn}/embudo" hx-target="main"
          hx-select="main" hx-swap="outerHTML" hx-push-url="true" hx-trigger="change">
          <input type="hidden" name="periodo" value="${periodKey}">
          ${scope.all ? html`<input type="hidden" name="numeros" value="todos">` : ''}
          ${names.length > 1
            ? html`<label>Flujo <select name="flujo">${names.map((n) => html`<option value="${n}" ${n === name ? 'selected' : ''}>${humanize(n)}</option>`)}</select></label>`
            : html`<input type="hidden" name="flujo" value="${name}">`}
          <label>Versión <select name="version"><option value="">Todas las versiones</option>${versions.map(
            (v) => html`<option value="${v.version}" ${v.version === version ? 'selected' : ''}>Versión ${v.version}${v.active ? ' (la activa)' : ''}</option>`,
          )}</select></label>
          <noscript><button>Ver</button></noscript>
        </form>
        <div class="columnas columnas-embudo">
          <div class="embudo-principal">
            <section class="tarjeta">
              <h2>${plural(f.started, 'clienta inició', 'clientas iniciaron')} el flujo</h2>
              ${f.started === 0
                ? html`<p class="vacio">Nadie inició el flujo en este período. Prueba con un período más largo.</p>`
                : html`<ol class="etapas">${f.stages.map((st, i) => {
                    const prev = i > 0 ? f.stages[i - 1]!.count : 0;
                    const lost = prev - st.count;
                    return html`${i > 0 && lost > 0
                        ? html`<li class="caida"><span aria-hidden="true">▼</span> ${plural(lost, 'no siguió', 'no siguieron')} (${pct(lost, prev)})</li>`
                        : ''}
                      <li class="etapa">
                        <span class="etapa-texto"><span>${st.label}</span><strong>${st.count}</strong><em>${pct(st.count, f.started)}</em></span>
                        ${bar(st.count, f.started)}
                      </li>`;
                  })}</ol>`}
            </section>
            ${f.started === 0
              ? ''
              : html`<section class="tarjeta">
                  <h2>Paso a paso</h2>
                  <p class="sutil">Cuántas clientas recibieron cada mensaje (el % es sobre las que iniciaron).</p>
                  ${[...bySequence].map(
                    ([seq, rows]) => html`<h3 class="secuencia-titulo">${seqTitle(seq)}</h3>
                      <div class="tabla-scroll"><table class="embudo">
                        <thead><tr><th>Mensaje</th><th class="num">Llegaron</th><th class="num">%</th><th class="barra-col"><span class="oculto">Proporción</span></th></tr></thead>
                        <tbody>${rows.map(
                          (r) => html`<tr class="paso-${r.kind}" data-paso="${r.id}">
                            <td><span class="tipo tipo-${r.kind}">${KIND_LABEL[r.kind]}</span> ${r.label}</td>
                            <td class="num">${r.count}</td><td class="num">${pct(r.count, f.started)}</td>
                            <td class="barra-col">${bar(r.count, f.started)}</td>
                          </tr>`,
                        )}</tbody>
                      </table></div>`,
                  )}
                </section>`}
          </div>
          <aside class="lateral">
            <section class="tarjeta"><h2>Dónde están ahora</h2>
              ${list(f.statuses.map((s) => ({ label: RUN_STATUS[s.status] ?? humanize(s.status), count: s.count })), 'Sin datos.')}
              ${f.endReasons.length
                ? html`<h3>Por qué se cerraron</h3>${list(
                    f.endReasons.map((s) => ({ label: END_REASON[s.reason] ?? humanize(s.reason), count: s.count })),
                    '',
                  )}`
                : ''}
            </section>
            <section class="tarjeta"><h2>Respuestas y comprobantes</h2>
              ${list(f.events.map((e) => ({ label: EVENT_LABEL[e.event] ?? humanize(e.event), count: e.count })), 'Sin datos.')}
            </section>
            <section class="tarjeta"><h2>Etiquetas</h2>
              ${list(
                f.tags.map((t) => ({ label: html`<a href="${withScope(scope, `/c/${conn}/chats?etiqueta=${encodeURIComponent(t.tag)}`)}">${t.tag}</a>`, count: t.count })),
                'Sin etiquetas.',
              )}
            </section>
          </aside>
        </div>`,
    });
  });
}
