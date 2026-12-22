import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ContactRow } from '../db/repos/contacts.js';
import { activeFlowsForConnection } from '../db/repos/flows.js';
import type { MessageRow } from '../db/repos/messages.js';
import type { PaymentRow } from '../db/repos/payments.js';
import { listQuickReplies } from '../db/repos/quick-replies.js';
import { type FlowRunRow, lastRun } from '../db/repos/runs.js';
import { type ConnectionSetup, flowVariables, PLACEHOLDER } from '../flows/loader.js';
import type { FlowDefinition } from '../flows/schema.js';
import type { PanelContext } from './context.js';
import { dayKey, fmtDateTime, fmtDay, fmtTime, type Html, html, whatsappText } from './html.js';
import { icon } from './icons.js';
import { DELIVERY, messagePreview, SENT_BY } from './labels.js';
import { flowDefinitionById } from './queries.js';

/** La conversación de un chat: mensajes, archivos, comprobantes por aprobar y respuestas rápidas. */

/** Mensajes que se muestran (el resto, exportando). */
const MAX_MESSAGES = 500;
/** Desde cuántos mensajes seguidos del flujo se juntan en «El bot envió N mensajes». */
const GROUP_FROM = 4;

export const isPdf = (data: Buffer): boolean => data.subarray(0, 5).toString('latin1') === '%PDF-';

/** true si `file` está dentro de `dir`. */
function inside(dir: string, file: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Archivo de un mensaje, solo si está en las carpetas del número o de su cuenta. Si la carpeta de datos se
 * movió (p. ej. del computador al servidor), se busca por su nombre en las mismas carpetas.
 */
export function chatFile(setup: ConnectionSetup | undefined, m: MessageRow): string | null {
  if (!setup || !m.media_path) return null;
  const received = setup.receivedDir;
  const dirs = [...(received ? [received, path.join(path.dirname(received), 'enviados')] : []), ...(setup.mediaDir ? [setup.mediaDir] : [])];
  const name = m.media_path.split(/[/\\]/).pop()!;
  const candidates = [...dirs.filter((d) => inside(d, m.media_path!)).map(() => m.media_path!), ...dirs.map((d) => path.join(d, name))];
  for (const f of candidates) if (name && existsSync(f) && statSync(f).isFile()) return f;
  return null;
}

/** Flujo del chat: el último que tuvo la clienta o, si no ha tenido, el primero del número que reciba comprobantes. */
export function contactFlow(ctx: PanelContext, conn: string, contact: ContactRow): { run?: FlowRunRow; name: string; def: FlowDefinition } | null {
  const run = lastRun(ctx.db, conn, contact.id);
  if (run) {
    const def = flowDefinitionById(ctx.db, run.flow_id) as FlowDefinition | null;
    return def ? { run, name: def.name, def } : null;
  }
  for (const f of activeFlowsForConnection(ctx.db, conn)) {
    const def = flowDefinitionById(ctx.db, f.id) as FlowDefinition | null;
    if (def?.receipt) return { name: f.name, def };
  }
  return null;
}

export type QuickOption = { key: string; title: string; text: string };

/**
 * Respuestas rápidas del chat: pedir el comprobante (con el texto del propio flujo), los datos para
 * transferir (de banco.txt, nunca de la base) y las que la dueña guardó para el número.
 */
export function quickOptions(ctx: PanelContext, conn: string, contact: ContactRow): QuickOption[] {
  const flow = contactFlow(ctx, conn, contact);
  const setup = ctx.opts.live.setup(conn);
  const bank = (setup && flowVariables(setup.accountDir, setup.variables, flow?.name ?? null).banco) || '';
  const vars: Record<string, string> = { nombre: contact.name?.trim().split(/\s+/)[0] ?? '', banco: bank.includes(PLACEHOLDER) ? '' : bank };
  const fill = (t: string) => t.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (all, k: string) => vars[k] ?? all);
  const askKey = flow?.def.intents?.ya_pague?.reply;
  const ask = askKey ? flow!.def.texts[askKey] : undefined;
  return [
    ...(ask ? [{ key: 'comprobante', title: 'Pedir comprobante', text: fill(ask) }] : []),
    ...(vars.banco ? [{ key: 'transferencia', title: 'Datos de transferencia', text: vars.banco }] : []),
    ...listQuickReplies(ctx.db, conn).map((q) => ({ key: String(q.id), title: q.title, text: fill(q.text) })),
  ];
}

type Conversation = {
  conn: string;
  contact: ContactRow;
  messages: MessageRow[];
  payments: PaymentRow[];
  now: Date;
  timeZone: string;
  /** Campos ocultos de los formularios (CSRF y vista de la bandeja). */
  hidden: Html;
  /** Vista y filtros de la bandeja, para los enlaces. */
  links: string;
};

const isReceiptLike = (m: MessageRow): boolean =>
  m.direction === 'in' && (m.type === 'image' || (m.type === 'document' && /\.pdf$/i.test(m.media_path ?? m.file_name ?? '')));

export function conversation(ctx: PanelContext, o: Conversation): Html {
  const { conn, contact, messages, timeZone: tz } = o;
  const base = `/c/${conn}/chats/${contact.id}`;
  const shown = messages.slice(-MAX_MESSAGES);
  const setup = ctx.opts.live.setup(conn);
  const flow = contactFlow(ctx, conn, contact);
  const lastReceipt = shown.filter(isReceiptLike).at(-1);
  const paymentOf = new Map(o.payments.map((p) => [p.wa_message_id, p]));

  const content = (m: MessageRow): Html => {
    const url = `${base}/archivo/${m.id}`;
    const caption = m.body?.trim();
    if (m.type === 'text' || !m.media_path || !chatFile(setup, m)) {
      const label = m.type === 'document' && m.direction === 'in' ? `📄 ${m.file_name ?? 'Documento'}${caption ? `\n${caption}` : ''}` : messagePreview(m.type, m.body);
      return html`<div class="burbuja">${m.type === 'text' ? whatsappText(m.body ?? '') : label}</div>`;
    }
    const text = caption ? html`<span class="pie-media">${whatsappText(caption)}</span>` : '';
    switch (m.type) {
      case 'image':
      case 'sticker':
        return html`<div class="burbuja con-media"><a href="${url}" target="_blank" rel="noopener" hx-boost="false"><img src="${url}" loading="lazy"
          alt="${m.type === 'sticker' ? 'Sticker' : m.direction === 'in' ? 'Imagen que envió la clienta' : 'Imagen enviada'}"></a>${text}</div>`;
      case 'audio':
        return html`<div class="burbuja con-audio"><audio controls preload="none" src="${url}" aria-label="Nota de voz"></audio></div>`;
      case 'video':
        return html`<div class="burbuja con-media"><video controls preload="none" src="${url}" aria-label="Video"></video>${text}</div>`;
      default:
        return html`<div class="burbuja"><a class="archivo" href="${url}" target="_blank" rel="noopener" hx-boost="false">${icon('archivo')}
          ${m.file_name ?? (m.direction === 'out' ? caption : null) ?? 'Documento'}</a>${m.direction === 'in' ? text : ''}</div>`;
    }
  };

  /** Bajo la última imagen o PDF que mandó: aprobarlo o pedir otro. */
  const receipt = (m: MessageRow): Html | string => {
    const p = paymentOf.get(m.wa_message_id);
    const money = p?.amount ? `$${p.amount.toLocaleString('es-CL')}` : '';
    if (p?.status === 'valid') return html`<p class="comprobante valido">${icon('check')} Comprobante válido${money ? ` · ${money}` : ''}</p>`;
    if (m !== lastReceipt || flow?.run?.status === 'paid' || (!p && !(flow?.run && flow.def.receipt))) return '';
    return html`<div class="comprobante"><p>${p?.status === 'doubtful'
        ? html`<strong>Comprobante dudoso</strong>${p.reason ? `: ${p.reason}` : ''}` : html`<strong>¿Es un comprobante?</strong>`}</p>
      <form method="post" action="${base}/comprobante">${o.hidden}<input type="hidden" name="mensaje" value="${m.id}">
        <label>Monto <input name="monto" inputmode="numeric" size="8" value="${p?.amount ?? ''}" placeholder="5000"></label>
        <button class="valido">Es válido</button>
        <a class="boton" href="${base}${o.links}${o.links ? '&' : '?'}rapida=comprobante#responder" data-rapida="${
          quickOptions(ctx, conn, contact).find((q) => q.key === 'comprobante')?.text ?? ''}">Pedir otro</a></form></div>`;
  };

  const item = (m: MessageRow): Html => html`<li class="mensaje ${m.direction === 'in' ? 'entrante' : 'saliente'} por-${m.sent_by}">
      ${content(m)}
      <div class="meta">${m.direction === 'out' ? `${SENT_BY[m.sent_by] ?? m.sent_by} · ` : ''}<span title="${fmtDateTime(m.wa_timestamp, tz)}">${fmtTime(m.wa_timestamp, tz)}</span>${
        m.status === 'failed' ? html` · <strong class="tono-alerta">No se entregó${m.status_detail ? `: ${m.status_detail}` : ''}</strong>`
          : m.status ? ` · ${DELIVERY[m.status]}` : ''}${m.offline ? ' · llegó con el bot apagado' : ''}</div>
      ${isReceiptLike(m) ? receipt(m) : ''}
    </li>`;

  // Bloques: un día nuevo, un mensaje suelto o varios seguidos del flujo (que se muestran plegados).
  const out: Html[] = [];
  let i = 0;
  let day = '';
  while (i < shown.length) {
    const m = shown[i]!;
    const d = dayKey(m.wa_timestamp, tz);
    if (d !== day) out.push(html`<li class="dia"><span>${fmtDay(m.wa_timestamp, o.now, tz)}</span></li>`);
    day = d;
    let j = i;
    while (j < shown.length && shown[j]!.sent_by === 'flow' && dayKey(shown[j]!.wa_timestamp, tz) === d) j += 1;
    if (j - i >= GROUP_FROM) {
      const group = shown.slice(i, j);
      const failed = group.some((g) => g.status === 'failed');
      out.push(html`<li class="grupo-flujo"><details id="grupo-${m.id}"><summary>El bot envió ${group.length} mensajes del flujo${
        failed ? html` · <span class="tono-alerta">alguno no se entregó</span>` : ''} · <u>Ver</u></summary>
        <ol class="mensajes">${group.map(item)}</ol></details></li>`);
      i = j;
    } else {
      out.push(item(m));
      i += 1;
    }
  }
  return html`${messages.length > shown.length
      ? html`<p class="sutil">Se muestran los últimos ${shown.length} de ${messages.length} mensajes (exporta el chat para verlos todos).</p>` : ''}
    <ol class="mensajes">${out}</ol>`;
}
