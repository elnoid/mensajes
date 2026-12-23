import type { Clock } from '../core/clock.js';
import type { Logger } from '../core/logger.js';
import type { DB } from '../db/database.js';
import { type ConnectionRow, listEnabledConnections } from '../db/repos/connections.js';
import { salesToLabel } from '../db/repos/events.js';
import { getPanelUser, isAdmin } from '../db/repos/panel-users.js';
import {
  deletePushSubscription, getPushPrefs, listPushSubscriptions, markPushed, prunePushed, type PushKind, type PushSubscriptionRow, wasPushed,
} from '../db/repos/push.js';
import { expiresSoon, type InboxChat, recentInbox, VENCE_PRONTO_MS } from '../panel/inbox.js';
import type { PanelLive } from '../panel/types.js';
import { formatPhone } from '../pipeline/format.js';
import type { PushMessage, PushSender } from './types.js';

/** Se espera este rato antes de notificar: el bot o la IA pueden estar por responder. */
export const WAIT_GRACE_MS = 60_000;
/** Un corte más corto que esto se arregla solo (WhatsApp reconecta). */
export const DOWN_AFTER_MS = 5 * 60_000;
/** Con más chats nuevos que estos a la vez, va una sola notificación con el total. */
export const MAX_AT_ONCE = 3;
/** Solo se miran chats con mensajes en este plazo (la ventana de la API dura 24 h). */
const LOOKBACK_MS = 48 * 3_600_000;
const EVERY_MS = 30_000;
const KEEP_SENT_MS = 60 * 86_400_000;

/** Algo que notificar. `at`: cuándo pasó (un teléfono no recibe lo anterior a su activación). */
type Event = { kind: PushKind; conn: ConnectionRow; key: string; at: string; chat: Pick<InboxChat, 'id' | 'name' | 'phone'> | null };

/**
 * Revisa cada 30 s qué hay que notificar y lo envía a los teléfonos de la cuenta dueña del número (los números
 * sin dueña, a las administradoras). Lo enviado queda en la base (`push_sent`): un reinicio no repite nada.
 */
export class PushWatcher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly startedAt: Date;

  constructor(
    private readonly o: { db: DB; log: Logger; clock: Clock; sender: PushSender; live: Pick<PanelLive, 'status' | 'official'> },
  ) {
    this.startedAt = o.clock.now();
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.check(this.o.clock.now());
    } catch (err) {
      this.o.log.error({ err }, 'fallo al revisar las notificaciones');
    } finally {
      this.running = false;
    }
  }

  private async check(now: Date): Promise<void> {
    const { db } = this.o;
    const byUser = new Map<number, PushSubscriptionRow[]>();
    for (const s of listPushSubscriptions(db, now)) byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s]);
    if (byUser.size === 0) return;
    prunePushed(db, new Date(now.getTime() - KEEP_SENT_MS));

    const admins = new Set([...byUser.keys()].filter((id) => isAdmin(getPanelUser(db, id))));
    const mine = (userId: number, c: ConnectionRow) => (c.owner_id === null ? admins.has(userId) : c.owner_id === userId);
    const numbers = listEnabledConnections(db).filter((c) => !c.archived_at && [...byUser.keys()].some((u) => mine(u, c)));
    const events = this.events(numbers, now);

    for (const [userId, subs] of byUser) {
      const { off, hideNames } = getPushPrefs(db, userId);
      const first = subs.map((s) => s.created_at).sort()[0]!;
      const fresh = events.filter((e) => mine(userId, e.conn) && !off.includes(e.kind) && e.at >= first && !wasPushed(db, userId, e.key));
      // Las ventas van siempre una por una: hay que etiquetar cada chat.
      const chats = fresh.filter((e) => e.chat && e.kind !== 'venta');
      const grouped = chats.length > MAX_AT_ONCE;
      if (grouped) {
        const conns = new Set(chats.map((e) => e.conn.id));
        const conn = chats[0]!.conn;
        await this.deliver(userId, subs, chats, {
          title: `${chats.length} chats te necesitan`,
          body: conns.size === 1 ? `En «${conn.name}»` : `En ${conns.size} números`,
          url: `/c/${conn.id}/chats?${conns.size === 1 ? '' : 'numeros=todos&'}vista=esperan`,
          tag: 'varios',
        }, now);
      }
      for (const e of grouped ? fresh.filter((x) => !chats.includes(x)) : fresh) await this.deliver(userId, subs, [e], describe(e, hideNames), now);
    }
  }

  private events(numbers: ConnectionRow[], now: Date): Event[] {
    const { db, live } = this.o;
    const out: Event[] = [];
    const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const byId = new Map(numbers.map((c) => [c.id, c]));

    for (const c of recentInbox(db, [...byId.keys()], new Date(now.getTime() - LOOKBACK_MS), now, (id) => live.official(id))) {
      const conn = byId.get(c.connection_id)!;
      const since = c.waiting_since ?? c.last_in_at;
      // Si ya vio en el panel lo último que le escribieron, no hace falta avisarle.
      const seen = c.last_direction === 'in' && c.unread === 0;
      if (c.waiting && since && since <= ago(WAIT_GRACE_MS) && !seen) {
        const kind = c.pay_status === 'doubtful' && c.run_status !== 'paid' ? 'comprobante' : 'espera';
        out.push({ kind, conn, chat: c, at: since, key: `${kind}:${conn.id}:${c.id}:${since}` });
      }
      if (c.window && expiresSoon(c)) {
        const at = new Date(new Date(c.window.closesAt).getTime() - VENCE_PRONTO_MS).toISOString();
        out.push({ kind: 'vencer', conn, chat: c, at, key: `vencer:${conn.id}:${c.id}:${c.window.closesAt}` });
      }
    }

    for (const s of salesToLabel(db, [...byId.keys()], new Date(now.getTime() - LOOKBACK_MS))) {
      const conn = byId.get(s.connection_id)!;
      out.push({ kind: 'venta', conn, chat: { id: s.contact_id, name: s.name, phone: s.phone }, at: s.created_at, key: `venta:${conn.id}:${s.id}` });
    }

    // Recién encendido el servidor, los números todavía se están conectando.
    if (now.getTime() - this.startedAt.getTime() >= DOWN_AFTER_MS) {
      for (const conn of numbers) {
        // `self_phone` vacío: nunca se vinculó o se desvinculó a propósito.
        if (!conn.self_phone || !conn.last_online_at || live.status(conn.id) === 'open' || conn.last_online_at > ago(DOWN_AFTER_MS)) continue;
        const at = new Date(new Date(conn.last_online_at).getTime() + DOWN_AFTER_MS).toISOString();
        out.push({ kind: 'desconectado', conn, chat: null, at, key: `desconectado:${conn.id}:${conn.last_online_at}` });
      }
    }
    return out;
  }

  /** Envía a todos los teléfonos de la cuenta. Si ninguno la recibió por una falla pasajera, se reintenta en la próxima vuelta. */
  private async deliver(userId: number, subs: PushSubscriptionRow[], events: Event[], message: PushMessage, now: Date): Promise<void> {
    const results = await sendToAll(this.o.db, this.o.sender, subs, message);
    if (results.length > 0 && results.every((r) => r === 'retry')) return;
    for (const e of events) markPushed(this.o.db, userId, e.conn.id, e.key, now);
  }
}

/** Envía a esos teléfonos y borra los que ya no reciben. */
export async function sendToAll(db: DB, sender: PushSender, subs: PushSubscriptionRow[], message: PushMessage) {
  return Promise.all(
    subs.map(async (s) => {
      const r = await sender.send(s, message);
      if (r === 'gone') deletePushSubscription(db, s.id);
      return r;
    }),
  );
}

/** Texto de la notificación: quién y en qué número, nunca lo que escribió. */
function describe(e: Event, hideNames: boolean): PushMessage {
  const where = `«${e.conn.name}»`;
  if (!e.chat) {
    return { title: `${where} está desconectado`, body: 'El bot no responde a nadie en ese número.', url: `/c/${e.conn.id}/numero`, tag: `numero:${e.conn.id}` };
  }
  const url = `/c/${e.conn.id}/chats/${e.chat.id}`;
  const who = e.chat.name?.trim() || formatPhone(e.chat.phone);
  if (e.kind === 'venta') {
    return { title: 'Venta nueva: ponle «Pagado»', body: hideNames ? `En ${where}` : `${who} en ${where}`, url, tag: `venta:${e.conn.id}:${e.chat.id}` };
  }
  const body = {
    espera: `Espera tu respuesta en ${where}`,
    comprobante: `Comprobante por revisar en ${where}`,
    vencer: `Te quedan menos de 4 h para escribirle en ${where}`,
  }[e.kind as Exclude<PushKind, 'desconectado' | 'venta'>];
  return {
    title: hideNames ? 'Un chat te necesita' : who,
    body,
    url,
    tag: `chat:${e.conn.id}:${e.chat.id}`,
  };
}
