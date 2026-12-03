import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { migrate, openDatabase } from '../../src/db/database.js';
import { migrations } from '../../src/db/migrations.js';
import { archiveConnection, connectionIdFromName, createConnection } from '../../src/db/repos/connections.js';
import { clearFailedLogins, countAttempts, recordAttempt } from '../../src/db/repos/panel-auth.js';
import {
  approvePanelUser,
  canAccessConnection,
  countOwnedConnections,
  createNumberFor,
  createPanelUser,
  findPanelUser,
  getPanelUser,
  isAdmin,
  rejectPanelUser,
  setConnectionOwner,
  setMaxConnections,
  setPanelUserAdmin,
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
  it('una solicitud queda pendiente; al aprobarla no ve nada hasta que le asignan números', () => {
    const db = db3();
    const u = createPanelUser(db, { username: 'leo', name: 'Leo', passwordHash: 'h', status: 'pending', at: AT });
    expect(u).toMatchObject({ status: 'pending', is_admin: 0, max_connections: 5 });
    expect(setConnectionOwner(db, 'b', u.id)).toEqual({ ok: false, reason: 'sin_cuenta' });
    expect(approvePanelUser(db, u.id, null, AT)).toBe(true);
    const ok = findPanelUser(db, 'LEO')!;
    expect(ok.status).toBe('active');
    expect(userConnectionIds(db, ok)).toEqual([]);
    expect(setConnectionOwner(db, 'b', ok.id)).toEqual({ ok: true });
    expect(userConnectionIds(db, ok)).toEqual(['b']);
    expect(canAccessConnection(db, ok, 'b')).toBe(true);
    expect(canAccessConnection(db, ok, 'a')).toBe(false);
    expect(approvePanelUser(db, u.id, null, AT)).toBe(false);
  });

  it('la administradora ve todos los números (también los nuevos y los sin dueña); rechazar borra la solicitud', () => {
    const db = db3();
    const admin = createPanelUser(db, { username: 'anto', name: 'Anto', passwordHash: 'h', status: 'active', admin: true, at: AT });
    expect(isAdmin(admin)).toBe(true);
    createConnection(db, 'd', 'D');
    expect(userConnectionIds(db, admin)).toEqual(['a', 'b', 'c', 'd']);
    expect(canAccessConnection(db, admin, 'd')).toBe(true);
    expect(canAccessConnection(db, admin, 'zz')).toBe(false);

    const p = createPanelUser(db, { username: 'x', name: 'X', passwordHash: 'h', status: 'pending', at: AT });
    expect(rejectPanelUser(db, p.id)).toBe(true);
    expect(findPanelUser(db, 'x')).toBeUndefined();
    expect(rejectPanelUser(db, admin.id)).toBe(false);
  });

  it('respeta el tope de números y no deja bajarlo por debajo de los que tiene', () => {
    const db = db3();
    const leo = createPanelUser(db, { username: 'leo', name: 'Leo', passwordHash: 'h', status: 'active', at: AT });
    expect(setMaxConnections(db, leo.id, 2)).toEqual({ ok: true });
    expect(setConnectionOwner(db, 'a', leo.id).ok).toBe(true);
    expect(setConnectionOwner(db, 'b', leo.id).ok).toBe(true);
    expect(setConnectionOwner(db, 'b', leo.id).ok).toBe(true); // ya era suyo: no cuenta dos veces
    expect(setConnectionOwner(db, 'c', leo.id)).toEqual({ ok: false, reason: 'tope', owned: 2, max: 2 });
    expect(countOwnedConnections(db, leo.id)).toBe(2);
    expect(setMaxConnections(db, leo.id, 1)).toEqual({ ok: false, reason: 'bajo_uso', owned: 2 });
    expect(setMaxConnections(db, leo.id, -1).ok).toBe(false);
    expect(setMaxConnections(db, leo.id, 51).ok).toBe(false);
    expect(setConnectionOwner(db, 'a', null)).toEqual({ ok: true });
    expect(userConnectionIds(db, leo)).toEqual(['b']);
    expect(setConnectionOwner(db, 'zz', leo.id)).toEqual({ ok: false, reason: 'sin_numero' });
    setPanelUserAdmin(db, leo.id, true);
    expect(userConnectionIds(db, getPanelUser(db, leo.id)!)).toEqual(['a', 'b', 'c']);
  });

  it('migración 5: el número que veía una sola cuenta normal pasa a ser suyo; los compartidos quedan sin dueña', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (const sql of migrations.slice(0, 4)) db.exec(sql);
    db.pragma('user_version = 4');
    for (const id of ['a', 'b', 'c', 'd']) db.prepare('INSERT INTO connections (id, name) VALUES (?, ?)').run(id, id);
    const user = (name: string, all: number) =>
      Number(
        db
          .prepare(`INSERT INTO panel_users (username, name, password_hash, status, all_connections) VALUES (?, ?, 'h', 'active', ?)`)
          .run(name, name, all).lastInsertRowid,
      );
    const anto = user('anto', 1);
    const leo = user('leo', 0);
    const vale = user('vale', 0);
    const grant = db.prepare('INSERT INTO user_connections (user_id, connection_id) VALUES (?, ?)');
    grant.run(leo, 'a'); // solo Leo → de Leo
    grant.run(leo, 'b'); // Leo y Vale → sin dueña
    grant.run(vale, 'b');
    grant.run(anto, 'c'); // la administradora no se cuenta → c sigue sin dueña
    grant.run(anto, 'd'); // administradora + Vale → de Vale
    grant.run(vale, 'd');
    migrate(db);
    const owners = Object.fromEntries(
      (db.prepare('SELECT id, owner_id FROM connections ORDER BY id').all() as { id: string; owner_id: number | null }[]).map((r) => [r.id, r.owner_id]),
    );
    expect(owners).toEqual({ a: leo, b: null, c: null, d: vale });
    expect(getPanelUser(db, anto)).toMatchObject({ is_admin: 1, max_connections: 5 });
    expect(getPanelUser(db, leo)).toMatchObject({ is_admin: 0 });
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'user_connections'`).get()).toBeUndefined();
  });

  it('id de un número nuevo a partir del nombre, sin repetir (ni con eliminados); los eliminados no cuentan', () => {
    const db = db3();
    expect(connectionIdFromName(db, 'Ñandú Café & Té')).toBe('nandu-cafe-te');
    expect(connectionIdFromName(db, '¿?')).toBe('numero');
    expect(connectionIdFromName(db, 'A')).toBe('a-2');
    expect(connectionIdFromName(db, 'x'.repeat(60))).toHaveLength(28);
    const leo = createPanelUser(db, { username: 'leo', name: 'Leo', passwordHash: 'h', status: 'active', at: AT });
    setMaxConnections(db, leo.id, 1);
    expect(createNumberFor(db, leo.id, 'Ventas')).toEqual({ ok: true, id: 'ventas' });
    expect(createNumberFor(db, leo.id, 'Otra')).toEqual({ ok: false, reason: 'tope', owned: 1, max: 1 });
    archiveConnection(db, 'ventas', AT);
    expect(userConnectionIds(db, leo)).toEqual([]);
    expect(canAccessConnection(db, leo, 'ventas')).toBe(false);
    expect(setConnectionOwner(db, 'ventas', leo.id)).toEqual({ ok: false, reason: 'sin_numero' });
    expect(createNumberFor(db, leo.id, 'Ventas')).toEqual({ ok: true, id: 'ventas-2' });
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
