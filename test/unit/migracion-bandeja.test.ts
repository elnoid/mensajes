import { expect, it } from 'vitest';
import { migrate, openDatabase } from '../../src/db/database.js';
import { migrations } from '../../src/db/migrations.js';

it('migración 15: los chats que ya existían quedan leídos y conservan su pausa', () => {
  const db = openDatabase(':memory:');
  // Se vuelve a la versión 14, con datos, y se migra otra vez.
  db.exec(`DROP TABLE quick_replies; DROP INDEX flow_events_contact; DROP INDEX messages_inbox;
    ALTER TABLE chat_state DROP COLUMN read_message_id; ALTER TABLE chat_state DROP COLUMN handled_at; ALTER TABLE chat_state DROP COLUMN note;
    ALTER TABLE messages DROP COLUMN status; ALTER TABLE messages DROP COLUMN status_detail; ALTER TABLE messages DROP COLUMN file_name;
    INSERT INTO connections (id, name, created_at) VALUES ('a', 'A', '2026-01-01');
    INSERT INTO contacts (id, connection_id, phone, created_at, updated_at) VALUES (1, 'a', '1', 'x', 'x'), (2, 'a', '2', 'x', 'x');
    INSERT INTO chat_state (connection_id, contact_id, paused_until) VALUES ('a', 1, '2027-01-01');`);
  const add = db.prepare(
    `INSERT INTO messages (id, connection_id, contact_id, wa_message_id, direction, type, sent_by, offline, wa_timestamp, created_at)
     VALUES (?, 'a', ?, ?, 'in', 'text', 'contact', 0, 'x', 'x')`,
  );
  for (const [id, c] of [[1, 1], [2, 2], [3, 1]] as const) add.run(id, c, `m${id}`);
  db.pragma('user_version = 14');
  migrate(db);
  expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);
  expect(db.prepare('SELECT contact_id, read_message_id, paused_until FROM chat_state ORDER BY contact_id').all()).toEqual([
    { contact_id: 1, read_message_id: 3, paused_until: '2027-01-01' },
    { contact_id: 2, read_message_id: 2, paused_until: null },
  ]);
});
