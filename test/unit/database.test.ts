import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from '../../src/db/database.js';
import { migrations } from '../../src/db/migrations.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
import { insertJob, listJobs } from '../../src/db/repos/jobs.js';
import { insertMessage, listMessages } from '../../src/db/repos/messages.js';

describe('base de datos', () => {
  it('aplica migraciones una sola vez', () => {
    const db = openDatabase(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);
    expect(() => migrate(db)).not.toThrow();
  });

  it('fusiona un contacto conocido primero por teléfono y luego por LID', () => {
    const db = openDatabase(':memory:');
    createConnection(db, 'c1', 'C1');
    const porTelefono = upsertContact(db, 'c1', { phone: '56911111111' });
    insertMessage(db, {
      connectionId: 'c1', contactId: porTelefono.id, waMessageId: 'm1', direction: 'in',
      type: 'text', body: 'hola', sentBy: 'contact', waTimestamp: new Date(),
    });
    const porLid = upsertContact(db, 'c1', { lid: '111' });
    expect(porLid.id).not.toBe(porTelefono.id);

    const fusionado = upsertContact(db, 'c1', { lid: '111', phone: '56911111111' }, 'Ana');
    expect(fusionado).toMatchObject({ id: porLid.id, lid: '111', phone: '56911111111', name: 'Ana' });
    expect(listMessages(db, 'c1', fusionado.id)).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) n FROM contacts').get()).toEqual({ n: 1 });
  });

  it('el mismo número en dos conexiones son contactos distintos', () => {
    const db = openDatabase(':memory:');
    createConnection(db, 'c1', 'C1');
    createConnection(db, 'c2', 'C2');
    const a = upsertContact(db, 'c1', { phone: '56911111111' });
    const b = upsertContact(db, 'c2', { phone: '56911111111' });
    expect(a.id).not.toBe(b.id);
  });
});

describe('migración 3 (IA)', () => {
  it('actualiza una base de la iteración 3 conservando los jobs y acepta ai_reply', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (let v = 0; v < 2; v++) {
      db.exec(migrations[v]!);
      db.pragma(`user_version = ${v + 1}`);
    }
    createConnection(db, 'c1', 'C1');
    const c = upsertContact(db, 'c1', { lid: '1' });
    insertJob(db, { connectionId: 'c1', contactId: c.id, flowRunId: null, kind: 'followup', runAt: new Date(), quietPolicy: 'defer', dedupeKey: 'k' });

    migrate(db);
    expect(listJobs(db, 'c1')).toEqual([expect.objectContaining({ kind: 'followup', dedupe_key: 'k', status: 'pending' })]);
    expect(insertJob(db, { connectionId: 'c1', contactId: c.id, flowRunId: null, kind: 'ai_reply', runAt: new Date(), quietPolicy: 'always', dedupeKey: 'r' })).toBeGreaterThan(0);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});
