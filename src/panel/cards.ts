import { formatPhone } from '../pipeline/format.js';
import type { Card } from './board.js';
import { fmtShort, type Html, html } from './html.js';
import { colorIndex, initials } from './icons.js';

/** Avatar con iniciales y un color estable por clienta. */
export function avatar(name: string | null, key: string, extra = ''): Html {
  return html`<span class="avatar av-${colorIndex(key, 6)}${extra ? ` ${extra}` : ''}" aria-hidden="true">${initials(name?.trim() || '?')}</span>`;
}

/** Ficha de un chat; `numberName` lo muestra cuando se ven varios números a la vez. */
export function chatCard(c: Card, now: Date, numberName?: string): Html {
  const r = c.row;
  const name = r.name?.trim() || formatPhone(r.phone) || 'Sin nombre';
  const tags = (r.tags ?? '').split('|').filter(Boolean);
  const pct = c.progress ? Math.round((c.progress.step / c.progress.total) * 10) : 0;
  return html`<a class="ficha ${c.urgent ? 'urgente' : ''}" href="/c/${r.connection_id}/chats/${r.id}">
    <span class="ficha-cabeza">${avatar(r.name, String(r.id))}<span class="ficha-nombre">${name}</span>
      <time datetime="${r.last_at}">${fmtShort(r.last_at, now)}</time></span>
    <span class="ficha-motivo">${c.reason}</span>
    ${c.progress
      ? html`<span class="avance"><span class="avance-barra"><i class="w-${pct}"></i></span>
          <span>Paso ${c.progress.step} de ${c.progress.total} · ${c.progress.label}</span></span>`
      : ''}
    ${tags.length || numberName
      ? html`<span class="ficha-pie">${numberName ? html`<span class="ficha-numero">${numberName}</span>` : ''}${tags.map(
          (t) => html`<span class="etiqueta">${t}</span>`,
        )}</span>`
      : ''}
  </a>`;
}
