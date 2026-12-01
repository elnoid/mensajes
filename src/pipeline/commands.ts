import { scaleDelay } from '../core/time-scale.js';
import { formatLocalShort } from '../core/time.js';
import { clearPause, setPause } from '../db/repos/chat-state.js';
import { getConnection } from '../db/repos/connections.js';
import { getContact, listRecentContacts } from '../db/repos/contacts.js';
import { clearPendingCommand, getPendingCommand, setPendingCommand } from '../db/repos/pending-commands.js';
import { selfChatJid } from '../whatsapp/jid.js';
import { describeContact } from './format.js';
import type { ConnectionRuntime } from './runtime.js';

/**
 * Comandos del chat "Yo" (contigo mismo):
 *   #pausa [N] → lista los N chats más recientes (5 por defecto, máx. 20); respondes con su número.
 *   #bot [N]   → lista los chats pausados; respondes con su número para reactivar el bot.
 * La lista queda guardada en pending_commands y vence en 10 minutos.
 */
export const DEFAULT_LIST = 5;
export const MAX_LIST = 20;
export const SELECTION_TTL_MS = 10 * 60_000;
const HELP = 'Comandos: #pausa (o #pausa 10) para pausar un chat · #bot (o #bot 10) para reactivarlo.';

export type CommandOptions = { timeScale?: number };

/** Procesa un mensaje del chat "Yo". Devuelve la respuesta enviada (o null si no era un comando). */
export async function handleSelfCommand(
  rt: ConnectionRuntime,
  text: string,
  opts: CommandOptions = {},
): Promise<string | null> {
  const reply = buildReply(rt, text.trim(), opts);
  if (reply === null) return null;
  const self = rt.adapter.self();
  if (self) await rt.adapter.sendText(selfChatJid(self), reply);
  return reply;
}

function buildReply(rt: ConnectionRuntime, text: string, opts: CommandOptions): string | null {
  const { db, connectionId } = rt;
  const now = rt.now();
  const conn = getConnection(db, connectionId);
  const tz = conn?.timezone ?? 'America/Santiago';

  const cmd = /^#\s*(pausa|bot)(?:\s+(\d{1,3}))?\s*$/i.exec(text);
  if (cmd) {
    const command = cmd[1]!.toLowerCase() as 'pausa' | 'bot';
    const n = Math.min(Math.max(Number(cmd[2] ?? DEFAULT_LIST), 1), MAX_LIST);
    const list = listRecentContacts(db, connectionId, n, command === 'bot' ? now : undefined);
    if (list.length === 0) {
      clearPendingCommand(db, connectionId);
      return command === 'bot' ? 'No hay chats pausados.' : 'No hay chats recientes.';
    }
    setPendingCommand(db, connectionId, {
      command,
      contactIds: list.map((c) => c.id),
      expiresAt: new Date(now.getTime() + SELECTION_TTL_MS),
    });
    const lines = list.map((c, i) => {
      const paused = c.paused_until && new Date(c.paused_until) > now;
      return `${i + 1}. ${describeContact(c)}${paused ? ` · pausado hasta ${formatLocalShort(new Date(c.paused_until!), tz)}` : ''}`;
    });
    const title = command === 'pausa' ? '⏸️ ¿Qué chat pauso?' : '▶️ ¿Qué chat reactivo?';
    return `${title} Responde con su número (o varios: 1 3)\n\n${lines.join('\n')}`;
  }
  if (text.startsWith('#')) return HELP;

  const pending = getPendingCommand(db, connectionId, now);
  if (!pending || !/^\d+(?:[\s,y]+\d+)*$/i.test(text)) return null;
  const picks = [...new Set(text.match(/\d+/g)!.map(Number))];
  const max = pending.contactIds.length;
  if (picks.some((p) => p < 1 || p > max)) return `Responde con un número del 1 al ${max}.`;

  const contacts = picks.map((p) => getContact(db, connectionId, pending.contactIds[p - 1]!)).filter((c) => !!c);
  clearPendingCommand(db, connectionId);
  const names = contacts.map((c) => `• ${describeContact(c)}`).join('\n');
  if (pending.command === 'pausa') {
    const ms = scaleDelay((conn?.pause_default_min ?? 1440) * 60_000, opts.timeScale ?? 1);
    const until = new Date(now.getTime() + ms);
    db.transaction(() => {
      for (const c of contacts) setPause(db, connectionId, c.id, until, 'comando', now);
    })();
    return `⏸️ Bot pausado hasta ${formatLocalShort(until, tz)}:\n${names}`;
  }
  db.transaction(() => {
    for (const c of contacts) clearPause(db, connectionId, c.id, now);
  })();
  return `▶️ Bot reactivado:\n${names}`;
}
