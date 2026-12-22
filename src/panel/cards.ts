import { formatPhone } from '../pipeline/format.js';
import type { Card } from './board.js';
import { fmtShort, type Html, html } from './html.js';
import { colorIndex, initials } from './icons.js';
import { messagePreview } from './labels.js';

/** Avatar con iniciales y un color estable por clienta. */
export function avatar(name: string | null, key: string, extra = ''): Html {
  return html`<span class="avatar av-${colorIndex(key, 6)}${extra ? ` ${extra}` : ''}" aria-hidden="true">${initials(name?.trim() || '?')}</span>`;
}

const PREFIX: Record<string, string> = { flow: 'Bot: ', ai: 'IA: ', human: 'Tú: ', system: 'Bot: ' };

/** Fila de la bandeja; `numberName` se muestra cuando se ven varios números a la vez. */
export function chatCard(c: Card, now: Date, o: { href: string; current?: boolean; numberName?: string }): Html {
  const r = c.row;
  const name = r.name?.trim() || formatPhone(r.phone) || 'Sin nombre';
  const tags = (r.tags ?? '').split('|').filter(Boolean);
  const preview = `${r.last_direction === 'out' ? (PREFIX[r.last_sent_by] ?? '') : ''}${messagePreview(r.last_type, r.last_body)}`;
  return html`<a class="ficha ${o.current ? 'actual' : ''} ${r.unread ? 'nueva' : ''}" href="${o.href}" ${o.current ? html`aria-current="true"` : ''}>
    ${avatar(r.name, String(r.id), 'mediano')}
    <span class="ficha-cuerpo">
      <span class="ficha-cabeza"><span class="ficha-nombre">${name}</span>
        <time datetime="${r.last_at}">${fmtShort(r.last_at, now)}</time></span>
      <span class="ficha-cabeza"><span class="ficha-previa">${preview.slice(0, 120)}</span>
        ${r.unread ? html`<span class="ficha-nuevos" title="Mensajes nuevos">${r.unread}</span>` : ''}</span>
      <span class="ficha-estado tono-${c.tone}">${c.state}</span>
      ${tags.length || o.numberName
        ? html`<span class="ficha-pie">${o.numberName ? html`<span class="ficha-numero">${o.numberName}</span>` : ''}${tags.map(
            (t) => html`<span class="etiqueta">${t}</span>`,
          )}</span>`
        : ''}
    </span>
  </a>`;
}
