import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/core/clock.js';
import { openDatabase } from '../../src/db/database.js';
import { createConnection, getConnection, setCallRejectMessage } from '../../src/db/repos/connections.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listMessages } from '../../src/db/repos/messages.js';
import { makeDataDir } from '../fixtures.js';
import { CLIENTA, CLIENTA2, setup } from '../helpers.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('persistencia multi-conexión (adaptador falso)', () => {
  it('sin flujo configurado guarda los mensajes sin responder y aísla por connection_id', async () => {
    const { db, manager, adapter } = setup();
    createConnection(db, 'ventas', 'Ventas');
    createConnection(db, 'otra', 'Otra');
    await manager.start('ventas');
    await manager.start('otra');

    await adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Quiero coser', pushName: 'Ana' });
    await adapter('otra').simulateMessage({ contact: CLIENTA2, text: 'hola' });

    expect(adapter('ventas').sent).toEqual([]);
    expect(adapter('otra').sent).toEqual([]);

    const ana = findContactByPhone(db, 'ventas', CLIENTA.phone)!;
    expect(ana).toMatchObject({ lid: CLIENTA.lid, name: 'Ana' });
    expect(listMessages(db, 'ventas').map((m) => [m.direction, m.sent_by, m.body])).toEqual([
      ['in', 'contact', 'Quiero coser'],
    ]);
    expect(findContactByPhone(db, 'otra', CLIENTA.phone)).toBeUndefined();
    expect(listMessages(db, 'otra')).toHaveLength(1);
    await manager.stopAll();
  });

  it('no duplica ni responde dos veces un evento repetido (reconexión)', async () => {
    const d = makeDataDir(['ventas']);
    tmpDirs.push(d.dataDir);
    const { db, manager, adapter } = setup({ dataDir: d.dataDir });
    createConnection(db, 'ventas', 'Ventas');
    await manager.start('ventas');
    const msg = await adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await adapter('ventas').emitMessage(msg);
    expect(adapter('ventas').sent).toHaveLength(1); // solo la bienvenida, una vez
    expect(listMessages(db, 'ventas')).toHaveLength(2);
  });

  it('registra mensajes escritos a mano como "human" sin responder', async () => {
    const { db, manager, adapter } = setup();
    createConnection(db, 'ventas', 'Ventas');
    await manager.start('ventas');
    await adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'te respondo yo', fromMe: true });
    expect(adapter('ventas').sent).toHaveLength(0);
    expect(listMessages(db, 'ventas')).toEqual([expect.objectContaining({ direction: 'out', sent_by: 'human' })]);
  });

  it('no guarda el chat "Yo" como conversación (es el canal de comandos)', async () => {
    const { db, manager, adapter } = setup();
    createConnection(db, 'ventas', 'Ventas');
    await manager.start('ventas');
    const self = adapter('ventas').self()!;
    await adapter('ventas').simulateMessage({ contact: self, text: 'nota para mí', fromMe: true });
    expect(adapter('ventas').sent).toHaveLength(0);
    expect(listMessages(db, 'ventas')).toHaveLength(0);
  });

  it('guarda la identidad propia y marca la conexión en línea', async () => {
    const now = new Date('2026-12-01T12:00:00Z');
    const { db, manager } = setup({ clock: new FakeClock(now) });
    createConnection(db, 'ventas', 'Ventas');
    await manager.start('ventas');
    expect(getConnection(db, 'ventas')).toMatchObject({
      status: 'open',
      self_lid: '960000000001',
      last_online_at: now.toISOString(),
    });
    await manager.stopAll();
    expect(getConnection(db, 'ventas')?.status).toBe('stopped');
  });

  it('rechaza llamadas, las registra y envía el mensaje configurado', async () => {
    const { db, manager, adapter } = setup();
    createConnection(db, 'ventas', 'Ventas');
    setCallRejectMessage(db, 'ventas', 'No recibimos llamadas, escríbenos por aquí');
    await manager.start('ventas');
    await adapter('ventas').simulateCall({ contact: CLIENTA, isVideo: true });
    expect(adapter('ventas').rejectedCalls).toHaveLength(1);
    expect(adapter('ventas').sent[0]?.text).toBe('No recibimos llamadas, escríbenos por aquí');
    expect(listMessages(db, 'ventas').map((m) => [m.type, m.body])).toEqual([
      ['call', 'videollamada'],
      ['text', 'No recibimos llamadas, escríbenos por aquí'],
    ]);
  });

  it('sin mensaje configurado, solo rechaza y registra', async () => {
    const { db, manager, adapter } = setup();
    createConnection(db, 'ventas', 'Ventas');
    await manager.start('ventas');
    await adapter('ventas').simulateCall({ contact: CLIENTA });
    expect(adapter('ventas').rejectedCalls).toHaveLength(1);
    expect(adapter('ventas').sent).toHaveLength(0);
    expect(listMessages(db, 'ventas')).toHaveLength(1);
  });

  it('tras reiniciar: conserva los datos y responde solo atrasados recientes', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mensajes-'));
    tmpDirs.push(dir);
    const d = makeDataDir(['ventas']);
    tmpDirs.push(d.dataDir);
    const file = path.join(dir, 'app.db');
    const clock = new FakeClock('2026-12-01T12:00:00Z');

    // Primera sesión: en línea a las 12:00, se detiene.
    const s1 = setup({ db: openDatabase(file), clock, dataDir: d.dataDir });
    createConnection(s1.db, 'ventas', 'Ventas');
    await s1.manager.start('ventas');
    await s1.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'antes' });
    await s1.manager.stopAll();
    s1.db.close();

    // Segunda sesión a las 13:30: llegan atrasados de 12:10 (fuera de margen) y 13:00 (dentro).
    clock.set('2026-12-01T13:30:00Z');
    const s2 = setup({ db: openDatabase(file), clock, dataDir: d.dataDir });
    await s2.manager.start('ventas');
    const a = s2.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser', offline: true, timestamp: new Date('2026-12-01T12:10:00Z') });
    await a.simulateMessage({ contact: CLIENTA2, text: 'Quiero coser', offline: true, timestamp: new Date('2026-12-01T13:00:00Z') });

    expect(a.sent.map((m) => m.chatId)).toEqual([`${CLIENTA2.lid}@lid`]); // bienvenida solo a la reciente
    const bodies = listMessages(s2.db, 'ventas').map((m) => m.body);
    expect(bodies.filter((b) => b === 'Quiero coser')).toHaveLength(2);
    expect(bodies).toContain('antes');
    await s2.manager.stopAll();
    s2.db.close();
  });

  it('no responde historial en la primera conexión', async () => {
    const { db, manager, adapter } = setup();
    createConnection(db, 'ventas', 'Ventas');
    await manager.start('ventas');
    await adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'historial', offline: true });
    expect(adapter('ventas').sent).toHaveLength(0);
    expect(listMessages(db, 'ventas')).toHaveLength(1);
  });

  it('encender y desvincular en marcha, sin tocar las demás conexiones; desvincular sin correr también borra la sesión', async () => {
    const { db, manager, adapter, adapters } = setup();
    createConnection(db, 'ventas', 'Ventas');
    createConnection(db, 'otra', 'Otra');
    await manager.start('ventas');
    await manager.start('otra');
    expect(getConnection(db, 'otra')!.self_phone).not.toBeNull();

    const before = adapter('otra');
    await manager.unlink('otra');
    expect(before.loggedOut).toBe(1);
    expect(manager.isRunning('otra')).toBe(false);
    expect(manager.status('ventas')).toBe('open');
    expect(getConnection(db, 'otra')).toMatchObject({ status: 'stopped', self_phone: null, self_lid: null });

    await manager.unlink('otra'); // ya detenida: crea un adaptador solo para cerrar la sesión
    expect(adapters.get('otra')).not.toBe(before);
    expect(adapter('otra').loggedOut).toBe(1);

    await manager.start('otra');
    expect(manager.status('otra')).toBe('open');
    await adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'hola' });
    expect(listMessages(db, 'ventas')).toHaveLength(1);
    await manager.stopAll();
  });
});
