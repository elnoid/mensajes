import type { FastifyRequest } from 'fastify';
import { type ConnectionRow, getConnection, ownerConnections } from '../db/repos/connections.js';
import { canAccessConnection } from '../db/repos/panel-users.js';
import { type PanelContext, query } from './context.js';
import { type Html, html } from './html.js';

/**
 * Qué números mira una página: el número de la dirección, o (con `?numeros=todos`) todos los
 * números vigentes de la misma cuenta. Solo se ofrece si la cuenta tiene más de uno.
 */
export type Scope = {
  conn: string;
  all: boolean;
  /** Números cuyos datos se muestran. */
  ids: string[];
  /** Números de la cuenta (para el selector y para nombrar cada chat). */
  numbers: ConnectionRow[];
  /** "?numeros=todos" o "" (para enlaces que deben conservar la vista). */
  suffix: string;
};

export function scopeFor(ctx: PanelContext, req: FastifyRequest, conn: string, view = query(req, 'numeros')): Scope {
  const owner = getConnection(ctx.db, conn)?.owner_id ?? null;
  const numbers = ownerConnections(ctx.db, owner).filter((c) => canAccessConnection(ctx.db, req.user!, c.id));
  const all = view === 'todos' && numbers.length > 1;
  return { conn, all, ids: all ? numbers.map((c) => c.id) : [conn], numbers, suffix: all ? 'numeros=todos' : '' };
}

/** Une parámetros de una dirección con los de la vista ("?a=1&numeros=todos"). */
export function withScope(scope: Scope, href: string): string {
  if (!scope.suffix) return href;
  return `${href}${href.includes('?') ? '&' : '?'}${scope.suffix}`;
}

/**
 * Selector «Todos mis números» / un número. `section` es la parte de la dirección después de
 * /c/<número> ('' = Resumen, '/chats', '/embudo'); `keep` son parámetros a conservar.
 */
export function scopeSelector(ctx: PanelContext, req: FastifyRequest, scope: Scope, section: string, keep = ''): Html {
  if (scope.numbers.length < 2) return html``;
  const mine = getConnection(ctx.db, scope.conn)?.owner_id === req.user!.id;
  const q = (extra: string) => {
    const parts = [keep, extra].filter(Boolean).join('&');
    return parts ? `?${parts}` : '';
  };
  return html`<nav class="segmentos alcance" aria-label="Números">
    <a href="/c/${scope.conn}${section}${q('numeros=todos')}" class="${scope.all ? 'activa' : ''}"
      ${scope.all ? html`aria-current="page"` : ''}>${mine ? 'Todos mis números' : 'Todos los de la cuenta'}</a>
    ${scope.numbers.map((c) => {
      const on = !scope.all && c.id === scope.conn;
      return html`<a href="/c/${c.id}${section}${q('')}" class="${on ? 'activa' : ''}" ${on ? html`aria-current="page"` : ''}>${c.name}</a>`;
    })}
  </nav>`;
}
