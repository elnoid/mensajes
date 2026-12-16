import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { transferNumber } from '../../src/connections/ownership.js';
import { migrate, openDatabase } from '../../src/db/database.js';
import { migrations } from '../../src/db/migrations.js';
import { effectiveAiContext, getActiveAiContext, listAiContextVersions, savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { listAiStagesOff, setAiStage } from '../../src/db/repos/ai-settings.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
import {
  activeFlowsForConnection,
  addFlowTarget,
  getActiveFlow,
  listFlowNames,
  listFlowTargets,
  listFlowVersions,
  setFlowTargets,
  upsertFlowVersion,
} from '../../src/db/repos/flows.js';
import { createPanelUser, setConnectionOwner } from '../../src/db/repos/panel-users.js';
import { createRun } from '../../src/db/repos/runs.js';
import { accountDir, loadConnectionSetup, readFlowBank, saveFlowBank } from '../../src/flows/loader.js';
import { triggerConflicts, triggersClash } from '../../src/panel/flow-places.js';

const T = new Date('2026-12-04T12:00:00Z');

const def = (name: string, triggers: string[], enabled = true) =>
  JSON.stringify({ name, enabled, triggers, start: 'inicio', texts: {}, sequences: { inicio: { steps: [], followups: [] } } });

function base() {
  const db = openDatabase(':memory:');
  const ana = createPanelUser(db, { username: 'ana', name: 'Ana', passwordHash: 'x', status: 'active', at: T }).id;
  const bea = createPanelUser(db, { username: 'bea', name: 'Bea', passwordHash: 'x', status: 'active', at: T }).id;
  for (const id of ['a1', 'a2', 'b1']) createConnection(db, id, id.toUpperCase());
  setConnectionOwner(db, 'a1', ana);
  setConnectionOwner(db, 'a2', ana);
  setConnectionOwner(db, 'b1', bea);
  return { db, ana, bea };
}

describe('migración 7: flujos de la cuenta', () => {
  it('junta los flujos de los números de una cuenta sin perder versiones, ejecuciones ni historial', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (const sql of migrations.slice(0, 6)) db.exec(sql);
    db.pragma('user_version = 6');
    const ana = Number(
      db.prepare(`INSERT INTO panel_users (username, name, password_hash, status) VALUES ('ana', 'Ana', 'h', 'active')`).run()
        .lastInsertRowid,
    );
    db.prepare(`INSERT INTO connections (id, name, owner_id) VALUES ('ventas', 'Ventas', ?), ('zona-2', 'Respaldo', ?), ('libre', 'Libre', NULL)`).run(ana, ana);
    const flow = db.prepare(
      'INSERT INTO flows (connection_id, name, version, definition_json, hash, active, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    flow.run('ventas', 'costura', 1, def('costura', ['quiero coser']), 'h1', 0, 'archivo');
    const v2 = Number(flow.run('ventas', 'costura', 2, def('costura', ['quiero coser']), 'h2', 1, 'panel').lastInsertRowid);
    const otro = Number(flow.run('zona-2', 'costura', 1, def('costura', ['coser']), 'h3', 1, 'archivo').lastInsertRowid);
    flow.run('libre', 'tejido', 1, def('tejido', ['tejer']), 'h4', 1, 'archivo');
    const contact = upsertContact(db, 'zona-2', { lid: '1' });
    const run = createRun(db, { connectionId: 'zona-2', contactId: contact.id, flowId: otro, flowVersion: 1, sequence: 'inicio', at: T });

    migrate(db);

    expect(listFlowNames(db, ana)).toEqual(['costura', 'costura_zona_2']);
    expect(listFlowVersions(db, ana, 'costura').map((v) => v.version)).toEqual([2, 1]);
    expect(getActiveFlow(db, ana, 'costura')?.id).toBe(v2);
    const renamed = getActiveFlow(db, ana, 'costura_zona_2')!;
    expect(renamed.id).toBe(otro);
    expect(JSON.parse(renamed.definition_json).name).toBe('costura_zona_2');
    expect(listFlowTargets(db, ana, 'costura')).toEqual(['ventas']);
    expect(listFlowTargets(db, ana, 'costura_zona_2')).toEqual(['zona-2']);
    expect(listFlowTargets(db, null, 'tejido')).toEqual(['libre']);
    expect(db.prepare('SELECT flow_id FROM flow_runs WHERE id = ?').get(run.id)).toEqual({ flow_id: otro });
    expect(activeFlowsForConnection(db, 'zona-2').map((f) => f.name)).toEqual(['costura_zona_2']);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });
});

describe('flujos de la cuenta y dónde funcionan', () => {
  it('un número solo corre los flujos de su dueña marcados para él', () => {
    const { db, ana, bea } = base();
    upsertFlowVersion(db, ana, 'costura', def('costura', ['coser']), 'h1');
    upsertFlowVersion(db, ana, 'tejido', def('tejido', ['tejer']), 'h2');
    upsertFlowVersion(db, bea, 'costura', def('costura', ['coser']), 'h3');
    setFlowTargets(db, ana, 'costura', ['a1', 'a2']);
    addFlowTarget(db, ana, 'tejido', 'a2');
    addFlowTarget(db, ana, 'tejido', 'b1'); // un número de otra cuenta no corre flujos ajenos
    addFlowTarget(db, bea, 'costura', 'b1');
    expect(activeFlowsForConnection(db, 'a1').map((f) => f.name)).toEqual(['costura']);
    expect(activeFlowsForConnection(db, 'a2').map((f) => f.name)).toEqual(['costura', 'tejido']);
    expect(activeFlowsForConnection(db, 'b1').map((f) => [f.owner_id, f.name])).toEqual([[bea, 'costura']]);
  });

  it('frases repetidas: chocan entre flujos encendidos del mismo número, no si está apagado u en otro número', () => {
    const { db, ana } = base();
    upsertFlowVersion(db, ana, 'costura', def('costura', ['Quiero coser']), 'h1');
    setFlowTargets(db, ana, 'costura', ['a1']);
    const nuevo = JSON.parse(def('clases', ['quiero cosér'])) as never;
    expect(triggerConflicts(db, ana, 'clases', nuevo, ['a1'])[0]).toContain('ya inicia el flujo');
    expect(triggerConflicts(db, ana, 'clases', nuevo, ['a2'])).toEqual([]);
    expect(triggerConflicts(db, ana, 'clases', JSON.parse(def('clases', ['quiero coser'], false)) as never, ['a1'])).toEqual([]);
    expect(triggerConflicts(db, ana, 'clases', JSON.parse(def('clases', ['coser'])) as never, ['a1'])[0]).toContain('se cruza');
    expect(triggerConflicts(db, ana, 'costura', JSON.parse(def('costura', ['quiero coser'])) as never, ['a1'])).toEqual([]);
    expect(triggersClash('hola', 'chao')).toBe(false);
  });

  it('al pasar un número a otra cuenta, sus flujos y el banco lo acompañan', () => {
    const { db, ana, bea } = base();
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'cuentas-'));
    mkdirSync(accountDir(dataDir, ana), { recursive: true });
    writeFileSync(path.join(accountDir(dataDir, ana), 'banco.txt'), 'Banco de Ana\n');
    mkdirSync(accountDir(dataDir, bea), { recursive: true });
    writeFileSync(path.join(accountDir(dataDir, bea), 'banco.txt'), 'Banco de Bea\n');
    upsertFlowVersion(db, ana, 'solo_a2', def('solo_a2', ['uno']), 'h1');
    upsertFlowVersion(db, ana, 'solo_a2', def('solo_a2', ['uno', 'dos']), 'h2');
    setFlowTargets(db, ana, 'solo_a2', ['a2']);
    upsertFlowVersion(db, ana, 'costura', def('costura', ['coser']), 'h3');
    setFlowTargets(db, ana, 'costura', ['a1', 'a2']);
    upsertFlowVersion(db, bea, 'costura', def('costura', ['coser']), 'h4');
    setFlowTargets(db, bea, 'costura', ['b1']);
    saveFlowBank(accountDir(dataDir, ana), 'costura', 'Cuenta del flujo de Ana');

    expect(transferNumber(db, dataDir, 'a2', bea)).toMatchObject({ ok: true, flows: ['costura_a2', 'solo_a2'] });
    // Los datos de cuenta del flujo viajan con el nombre con que llegó; Ana los conserva.
    expect(readFlowBank(accountDir(dataDir, bea), 'costura_a2')).toBe('Cuenta del flujo de Ana');
    expect(readFlowBank(accountDir(dataDir, bea), 'costura')).toBe('');
    expect(readFlowBank(accountDir(dataDir, ana), 'costura')).toBe('Cuenta del flujo de Ana');
    // El flujo exclusivo se mueve con sus dos versiones; el compartido se copia y Ana lo conserva en a1.
    expect(listFlowVersions(db, bea, 'solo_a2')).toHaveLength(2);
    expect(listFlowNames(db, ana)).toEqual(['costura']);
    expect(listFlowTargets(db, ana, 'costura')).toEqual(['a1']);
    expect(JSON.parse(getActiveFlow(db, bea, 'costura_a2')!.definition_json).name).toBe('costura_a2');
    expect(activeFlowsForConnection(db, 'a2').map((f) => f.name)).toEqual(['costura_a2', 'solo_a2']);
    // Bea conserva su banco (nunca se sobrescribe); el número lee el de su nueva dueña.
    expect(readFileSync(path.join(accountDir(dataDir, bea), 'banco.txt'), 'utf8')).toBe('Banco de Bea\n');
    const setup = loadConnectionSetup({ flowsDir: path.join(dataDir, 'no-hay'), dataDir }, 'a2', bea);
    expect(setup.variables.banco).toBe('Banco de Bea');
  });

  it('al pasar un número, el prompt y los momentos de la IA de sus flujos lo acompañan', () => {
    const { db, ana, bea } = base();
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'cuentas-'));
    upsertFlowVersion(db, ana, 'solo_a2', def('solo_a2', ['uno']), 'h1');
    setFlowTargets(db, ana, 'solo_a2', ['a2']);
    upsertFlowVersion(db, ana, 'costura', def('costura', ['coser']), 'h3');
    setFlowTargets(db, ana, 'costura', ['a1', 'a2']);
    savePanelAiContext(db, ana, 'solo_a2', 'Solo v1', ana);
    savePanelAiContext(db, ana, 'solo_a2', 'Solo v2', ana);
    setAiStage(db, ana, 'solo_a2', 'paid', false);
    savePanelAiContext(db, ana, 'costura', 'Costura de Ana', ana);
    setAiStage(db, ana, 'costura', 'lost', false);

    // Bea ya tiene un flujo «costura» (otro): el de Ana llega como «costura_a2».
    upsertFlowVersion(db, bea, 'costura', def('costura', ['coser']), 'h4');
    setFlowTargets(db, bea, 'costura', ['b1']);
    savePanelAiContext(db, bea, 'costura', 'Costura de Bea', bea);
    expect(transferNumber(db, dataDir, 'a2', bea)).toMatchObject({ ok: true, flows: ['costura_a2', 'solo_a2'] });
    // El flujo exclusivo se lleva todas sus versiones y momentos; Ana ya no los tiene.
    expect(listAiContextVersions(db, bea, 'solo_a2').map((r) => [r.version, r.text, r.active])).toEqual([
      [2, 'Solo v2', 1],
      [1, 'Solo v1', 0],
    ]);
    expect(listAiContextVersions(db, ana, 'solo_a2')).toEqual([]);
    expect(listAiStagesOff(db, bea, 'solo_a2')).toEqual(['paid']);
    expect(listAiStagesOff(db, ana, 'solo_a2')).toEqual([]);
    // El compartido se copia (versión activa y momentos) con su nombre nuevo; Ana conserva el suyo.
    expect(effectiveAiContext(db, bea, 'costura_a2')).toMatchObject({ from: 'flujo', row: { text: 'Costura de Ana', version: 1 } });
    expect(listAiStagesOff(db, bea, 'costura_a2')).toEqual(['lost']);
    expect(getActiveAiContext(db, ana, 'costura')!.text).toBe('Costura de Ana');
    expect(getActiveAiContext(db, bea, 'costura')!.text).toBe('Costura de Bea');
    expect(getActiveAiContext(db, bea, null)).toBeUndefined(); // no hay contexto general que copiar
  });

  it('los archivos de antes (data/conexiones/<id>/) se copian a la cuenta sin borrarlos', () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'cuentas-'));
    const old = path.join(dataDir, 'conexiones', 'ventas');
    mkdirSync(old, { recursive: true });
    writeFileSync(path.join(old, 'banco.txt'), 'Banco antiguo\n');
    mkdirSync(path.join(dataDir, 'media', 'ventas'), { recursive: true });
    writeFileSync(path.join(dataDir, 'media', 'ventas', 'foto.jpg'), 'x');
    const setup = loadConnectionSetup({ flowsDir: path.join(dataDir, 'no-hay'), dataDir }, 'ventas', 7);
    expect(setup.variables.banco).toBe('Banco antiguo');
    expect(setup.mediaDir).toBe(path.join(dataDir, 'cuentas', '7', 'media'));
    expect(existsSync(path.join(setup.mediaDir, 'foto.jpg'))).toBe(true);
    expect(existsSync(path.join(old, 'banco.txt'))).toBe(true);
    expect(setup.receivedDir).toBe(path.join(dataDir, 'media', 'ventas', 'recibidos'));
  });
});
