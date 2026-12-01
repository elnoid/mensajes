import type { Clock } from '../core/clock.js';
import type { Logger } from '../core/logger.js';
import type { DB } from '../db/database.js';
import type { WhatsAppAdapter } from '../whatsapp/adapter.js';

/** Todo lo que necesita el procesamiento de una conexión. Una instancia por connection_id. */
export type ConnectionRuntime = {
  connectionId: string;
  db: DB;
  adapter: WhatsAppAdapter;
  log: Logger;
  clock: Clock;
  now: () => Date;
  /** last_online_at guardado antes de esta sesión (null si la conexión nunca estuvo en línea). */
  previousOnlineAt: Date | null;
};
