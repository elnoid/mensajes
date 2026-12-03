import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/database.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { clearFailedLogins, countAttempts, recordAttempt } from '../../src/db/repos/panel-auth.js';
import {
  approvePanelUser,
  canAccessConnection,
  createPanelUser,
  findPanelUser,
  rejectPanelUser,
  setUserConnections,
  userConnectionIds,
} from '../../src/db/repos/panel-users.js';
import { hashPassword, verifyPassword } from '../../src/panel/passwords.js';

const AT = new Date('2026-12-03T12:00:00Z');

function db3() {
  const db = openDatabase(':memory:');
  for (const id of ['a', 'b', 'c']) createConnection(db, id, id.toUpperCase());
  return db;
}

describe('usuarios del panel', () => {
  it('una solicitud queda pendiente y al aprobarla ve solo sus conexiones', () => {
    const db = db3();
    const u = createPanelUser(db, { username: 'leo', name: 'Leo', passwordHash: 'h', status: 'pending', at: AT });
    expect(u.status).toBe('pending');
    expect(userConnectionIds(db, u)).toEqual([]);
    expect(approvePanelUser(db, u.id, null, { all: false, connectionIds: ['b'] }, AT)).toBe(true);
    const ok = findPanelUser(db, 'LEO')!;
    expect(ok.status).toBe('active');
    expect(userConnectionIds(db, ok)).toEqual(['b']);
    expect(canAccessConnection(db, ok, 'b')).toBe(true);
    expect(canAccessConnection(db, ok, 'a')).toBe(false);
    expect(approvePanelUser(db, u.id, null, { all: true, connectionIds: [] }, AT)).toBe(false);
  });

  it('con todas las conexiones ve también las nuevas; rechazar borra la solicitud', () => {
    const db = db3();
    const owner = createPanelUser(db, { username: 'anto', name: 'Anto', passwordHash: 'h', status: 'active', at: AT });
    setUserConnections(db, owner.id, { all: true, connectionIds: [] });
    createConnection(db, 'd', 'D');
    expect(userConnectionIds(db, findPanelUser(db, 'anto')!)).toEqual(['a', 'b', 'c', 'd']);
    expect(canAccessConnection(db, findPanelUser(db, 'anto')!, 'zz')).toBe(false);

    const p = createPanelUser(db, { username: 'x', name: 'X', passwordHash: 'h', status: 'pending', at: AT });
    expect(rejectPanelUser(db, p.id)).toBe(true);
    expect(findPanelUser(db, 'x')).toBeUndefined();
    expect(rejectPanelUser(db, owner.id)).toBe(false);
  });

  it('cuenta intentos por IP o por usuario y los olvida tras entrar', () => {
    const db = db3();
    for (let i = 0; i < 3; i++) recordAttempt(db, 'login_failed', `1.1.1.${i}`, 'Anto', AT);
    expect(countAttempts(db, 'login_failed', new Date(AT.getTime() - 1000), { ip: '9.9.9.9', username: 'anto' })).toBe(3);
    expect(countAttempts(db, 'login_failed', new Date(AT.getTime() - 1000), { ip: '1.1.1.0' })).toBe(1);
    expect(countAttempts(db, 'login_failed', new Date(AT.getTime() + 1000), { ip: '1.1.1.0', username: 'anto' })).toBe(0);
    clearFailedLogins(db, 'ANTO');
    expect(countAttempts(db, 'login_failed', new Date(0), { ip: 'x', username: 'anto' })).toBe(0);
  });

  it('argon2: verifica la clave correcta y rechaza la incorrecta o un usuario inexistente', async () => {
    const hash = await hashPassword('una clave larga');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'una clave larga')).toBe(true);
    expect(await verifyPassword(hash, 'otra clave larga')).toBe(false);
    expect(await verifyPassword(null, 'una clave larga')).toBe(false);
  });
});
