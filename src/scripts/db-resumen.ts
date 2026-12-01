import path from 'node:path';
import { loadConfig } from '../core/config.js';
import { openDatabase } from '../db/database.js';

/** Muestra por conexión: estado, contactos, mensajes y los últimos 10 mensajes (sin teléfonos completos). */
const config = loadConfig();
const db = openDatabase(path.join(config.dataDir, 'app.db'));
const out = (line = ''): void => void process.stdout.write(`${line}\n`);
const mask = (v: string | null): string => (v ? `${v.slice(0, 5)}…${v.slice(-3)}` : '-');

type Conn = { id: string; status: string; self_phone: string | null; last_online_at: string | null };
type Row = { wa_timestamp: string; direction: string; sent_by: string; type: string; body: string | null; phone: string | null; lid: string | null };

for (const c of db.prepare('SELECT id, status, self_phone, last_online_at FROM connections ORDER BY id').all() as Conn[]) {
  const n = (sql: string): number => (db.prepare(sql).get(c.id) as { n: number }).n;
  out(`== Conexión "${c.id}" | estado: ${c.status} | número: ${mask(c.self_phone)} | última vez en línea: ${c.last_online_at ?? '-'}`);
  out(`   contactos: ${n('SELECT COUNT(*) n FROM contacts WHERE connection_id = ?')} | mensajes: ${n('SELECT COUNT(*) n FROM messages WHERE connection_id = ?')}`);
  const rows = db
    .prepare(
      `SELECT m.wa_timestamp, m.direction, m.sent_by, m.type, m.body, c.phone, c.lid
       FROM messages m JOIN contacts c ON c.id = m.contact_id
       WHERE m.connection_id = ? ORDER BY m.wa_timestamp DESC, m.id DESC LIMIT 10`,
    )
    .all(c.id) as Row[];
  for (const r of rows.reverse()) {
    const who = mask(r.phone ?? r.lid);
    out(`   ${r.wa_timestamp.slice(0, 19)} ${r.direction === 'in' ? '←' : '→'} ${who} [${r.sent_by}/${r.type}] ${(r.body ?? '').slice(0, 60)}`);
  }
  out();
}
db.close();
