import path from 'node:path';
import { loadConfig } from '../core/config.js';
import { openDatabase } from '../db/database.js';
import { aiCostSince } from '../db/repos/ai-calls.js';

/**
 * Muestra por conexión: estado, contactos, ejecuciones del flujo (con etiquetas y jobs pendientes)
 * y los últimos 10 mensajes (sin teléfonos completos).
 */
const config = loadConfig();
const db = openDatabase(path.join(config.dataDir, 'app.db'));
const out = (line = ''): void => void process.stdout.write(`${line}\n`);
const mask = (v: string | null): string => (v ? `${v.slice(0, 5)}…${v.slice(-3)}` : '-');

type Conn = { id: string; status: string; self_phone: string | null; last_online_at: string | null };
type Row = { wa_timestamp: string; direction: string; sent_by: string; type: string; body: string | null; phone: string | null; lid: string | null };
type Run = {
  id: number; status: string; current_sequence: string | null; current_step: string | null; end_reason: string | null;
  started_at: string; phone: string | null; lid: string | null; contact_id: number; paused_until: string | null;
};
type Job = { kind: string; step_id: string | null; run_at: string };

for (const c of db.prepare('SELECT id, status, self_phone, last_online_at FROM connections ORDER BY id').all() as Conn[]) {
  const n = (sql: string): number => (db.prepare(sql).get(c.id) as { n: number }).n;
  out(`== Conexión "${c.id}" | estado: ${c.status} | número: ${mask(c.self_phone)} | última vez en línea: ${c.last_online_at ?? '-'}`);
  out(`   contactos: ${n('SELECT COUNT(*) n FROM contacts WHERE connection_id = ?')} | mensajes: ${n('SELECT COUNT(*) n FROM messages WHERE connection_id = ?')}`);
  const hoy = aiCostSince(db, c.id, new Date(Date.now() - 24 * 3600_000));
  const total = aiCostSince(db, c.id, new Date(0));
  if (total.calls > 0) {
    out(
      `   IA (Claude): últimas 24 h ${hoy.calls} llamadas, US$ ${hoy.costUsd.toFixed(4)} | total ${total.calls} llamadas, US$ ${total.costUsd.toFixed(4)}`,
    );
  }
  const pagos = db
    .prepare('SELECT status, COUNT(*) n, COALESCE(SUM(amount), 0) monto FROM payments WHERE connection_id = ? GROUP BY status')
    .all(c.id) as { status: string; n: number; monto: number }[];
  if (pagos.length > 0) {
    const nombre: Record<string, string> = { valid: 'válidos', doubtful: 'por revisar', not_receipt: 'no comprobante' };
    const partes = pagos.map((p) => `${p.n} ${nombre[p.status] ?? p.status}${p.monto ? ` ($${p.monto.toLocaleString('es-CL')})` : ''}`);
    out(`   Comprobantes: ${partes.join(' | ')}`);
  }

  const runs = db
    .prepare(
      `SELECT r.*, c.phone, c.lid, s.paused_until FROM flow_runs r JOIN contacts c ON c.id = r.contact_id
       LEFT JOIN chat_state s ON s.connection_id = r.connection_id AND s.contact_id = r.contact_id
       WHERE r.connection_id = ? ORDER BY r.id DESC LIMIT 10`,
    )
    .all(c.id) as Run[];
  if (runs.length > 0) out('   Flujos (últimos 10):');
  for (const r of runs.reverse()) {
    const tags = (
      db
        .prepare('SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.connection_id = ? AND ct.contact_id = ?')
        .all(c.id, r.contact_id) as { name: string }[]
    ).map((t) => t.name);
    const jobs = db
      .prepare(`SELECT kind, step_id, run_at FROM scheduled_jobs WHERE connection_id = ? AND flow_run_id = ? AND status = 'pending' ORDER BY run_at`)
      .all(c.id, r.id) as Job[];
    const paused = r.paused_until && r.paused_until > new Date().toISOString() ? ` | PAUSADO hasta ${r.paused_until.slice(0, 16)}` : '';
    out(
      `   #${r.id} ${mask(r.phone ?? r.lid)} ${r.status}${r.end_reason ? ` (${r.end_reason})` : ''} | paso: ${r.current_sequence ?? '-'}/${r.current_step ?? '-'}` +
        `${tags.length ? ` | etiquetas: ${tags.join(', ')}` : ''}${paused}`,
    );
    for (const j of jobs) out(`        pendiente: ${j.kind} ${j.step_id ?? ''} a las ${j.run_at.slice(0, 19)} UTC`);
  }

  const rows = db
    .prepare(
      `SELECT m.wa_timestamp, m.direction, m.sent_by, m.type, m.body, c.phone, c.lid
       FROM messages m JOIN contacts c ON c.id = m.contact_id
       WHERE m.connection_id = ? ORDER BY m.wa_timestamp DESC, m.id DESC LIMIT 10`,
    )
    .all(c.id) as Row[];
  out('   Últimos mensajes:');
  for (const r of rows.reverse()) {
    const who = mask(r.phone ?? r.lid);
    const body = (r.body ?? '').replace(/\s+/g, ' ').slice(0, 60);
    out(`   ${r.wa_timestamp.slice(0, 19)} ${r.direction === 'in' ? '←' : '→'} ${who} [${r.sent_by}/${r.type}] ${body}`);
  }
  out();
}
db.close();
