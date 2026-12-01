import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from '../../src/db/database.js';
import { migrations } from '../../src/db/migrations.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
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
