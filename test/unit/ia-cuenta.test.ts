import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from '../../src/db/database.js';
import { migrations } from '../../src/db/migrations.js';
import {
  activateAiContextVersion,
  aiContextHash,
  effectiveAiContext,
  getActiveAiContext,
  listAiContextVersions,
  listFlowsWithOwnAiContext,
  savePanelAiContext,
  syncAiContextFromFile,
} from '../../src/db/repos/ai-contexts.js';
import {
  aiConfigImported,
  aiStatusFor,
  getAiSettings,
  AI_STAGES,
  aiStageOn,
  listAiConnectionIds,
  listAiStagesOff,
  markAiConfigImported,
  setAiStage,
  setAiSettings,
  setConnectionAiEnabled,
  setPanelUserAiAllowed,
} from '../../src/db/repos/ai-settings.js';
import { archiveConnection, createConnection, setConnectionAiPrompt } from '../../src/db/repos/connections.js';
import { createPanelUser, getPanelUser, setConnectionOwner } from '../../src/db/repos/panel-users.js';

const T = new Date('2026-12-05T12:00:00Z');

function base() {
  const db = openDatabase(':memory:');
  const ana = createPanelUser(db, { username: 'ana', name: 'Ana', passwordHash: 'x', status: 'active', at: T }).id;
  const bea = createPanelUser(db, { username: 'bea', name: 'Bea', passwordHash: 'x', status: 'active', at: T }).id;
  for (const id of ['a1', 'a2', 'b1', 'libre']) createConnection(db, id, id.toUpperCase());
  setConnectionOwner(db, 'a1', ana);
  setConnectionOwner(db, 'a2', ana);
  setConnectionOwner(db, 'b1', bea);
  return { db, ana, bea };
}

describe('migración 8 (IA de la cuenta)', () => {
  it('actualiza una base de la migración 7 sin tocar números ni cuentas', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (let v = 0; v < 7; v++) {
      db.exec(migrations[v]!);
      db.pragma(`user_version = ${v + 1}`);
    }
    db.prepare(`INSERT INTO panel_users (username, name, password_hash, status) VALUES ('ana', 'Ana', 'x', 'active')`).run();
    db.prepare(`INSERT INTO connections (id, name, owner_id, ai_enabled, ai_prompt) VALUES ('prueba', 'Prueba', 1, 1, 'costura')`).run();

    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);
    expect(db.prepare('SELECT ai_enabled, ai_prompt, ai_config_imported_at FROM connections').get()).toEqual({
      ai_enabled: 1,
      ai_prompt: 'costura',
      ai_config_imported_at: null,
    });
    expect(db.prepare('SELECT ai_allowed FROM panel_users').get()).toEqual({ ai_allowed: 1 });
    expect(db.prepare('SELECT COUNT(*) n FROM ai_contexts').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) n FROM ai_settings').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('migración 10 (la IA vive en cada flujo)', () => {
  it('copia el contexto general a los flujos sin prompt y pasa la IA apagada a momentos apagados', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (let v = 0; v < 9; v++) {
      db.exec(migrations[v]!);
      db.pragma(`user_version = ${v + 1}`);
    }
    db.exec(`
      INSERT INTO panel_users (id, username, name, password_hash, status) VALUES (1, 'ana', 'Ana', 'x', 'active'), (2, 'bea', 'Bea', 'x', 'active');
      INSERT INTO connections (id, name, owner_id, ai_enabled) VALUES ('a1', 'A1', 1, 0), ('b1', 'B1', 2, 1);
      INSERT INTO flows (owner_id, name, version, definition_json, hash, active) VALUES
        (1, 'costura', 1, '{}', 'h', 0), (1, 'costura', 2, '{}', 'h2', 1), (1, 'velas', 1, '{}', 'h', 1), (2, 'tienda', 1, '{}', 'h', 1);
      INSERT INTO ai_contexts (owner_id, flow_name, version, text, hash, active, source) VALUES
        (1, NULL, 1, 'general viejo', 'g1', 0, 'archivo'), (1, NULL, 2, 'general de Ana', 'g2', 1, 'panel'),
        (1, 'velas', 1, 'propio de velas', 'v1', 1, 'panel'), (1, 'costura', 1, 'costura sin usar', 'c1', 0, 'panel');
      INSERT INTO ai_settings (owner_id, enabled, daily_limit) VALUES (2, 0, 9);
      INSERT INTO ai_stages_off (owner_id, flow_name, stage) VALUES (1, NULL, 'sin_flujo'), (1, 'velas', 'paid');
    `);

    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);
    const own = (o: number, f: string) => getActiveAiContext(db as never, o, f);
    expect(own(1, 'costura')).toMatchObject({ text: 'general de Ana', version: 2, source: 'panel' });
    expect(own(1, 'velas')).toMatchObject({ text: 'propio de velas', version: 1 });
    expect(own(2, 'tienda')).toBeUndefined(); // Bea no tenía contexto general
    expect(getActiveAiContext(db as never, 1, null)).toMatchObject({ text: 'general de Ana' }); // queda guardado

    expect(listAiStagesOff(db as never, 2, 'tienda')).toEqual(['waiting_reply', 'waiting_payment', 'asking_when', 'paid', 'lost', 'completed', 'cancelled']);
    expect(listAiStagesOff(db as never, 1, 'velas')).toEqual(['paid']);
    expect(listAiStagesOff(db as never, 1, null)).toEqual([]);
    expect(getAiSettings(db as never, 2)).toEqual({ enabled: true, dailyLimit: 9, saved: true });
    expect(db.prepare('SELECT id, ai_enabled FROM connections ORDER BY id').all()).toEqual([
      { id: 'a1', ai_enabled: 1 },
      { id: 'b1', ai_enabled: 1 },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('contextos de la IA', () => {
  it('guarda el texto tal cual (con {{banco}} sin reemplazar), byte a byte', () => {
    const { db, ana } = base();
    const costura = readFileSync('prompts/costura.md', 'utf8');
    const { row, created } = syncAiContextFromFile(db, ana, null, costura);
    expect(created).toBe(true);
    expect(row).toMatchObject({ owner_id: ana, flow_name: null, version: 1, active: 1, source: 'archivo' });
    expect(getActiveAiContext(db, ana, null)!.text).toBe(costura);
    expect(getActiveAiContext(db, ana, null)!.hash).toBe(aiContextHash(costura));
    expect(row.text).toContain('{{banco}}');
  });

  it('versiona como los flujos: sin cambios no crea versión; activar una anterior', () => {
    const { db, ana } = base();
    expect(savePanelAiContext(db, ana, null, 'v1', ana)).toMatchObject({ version: 1, source: 'panel', created_by: ana });
    expect(savePanelAiContext(db, ana, null, 'v1', ana)).toBeNull();
    expect(savePanelAiContext(db, ana, null, 'v2', ana)).toMatchObject({ version: 2 });
    expect(listAiContextVersions(db, ana, null).map((r) => [r.version, r.active])).toEqual([
      [2, 1],
      [1, 0],
    ]);
    expect(activateAiContextVersion(db, ana, null, 1)).toMatchObject({ version: 1, active: 1 });
    expect(getActiveAiContext(db, ana, null)!.text).toBe('v1');
    expect(activateAiContextVersion(db, ana, null, 9)).toBeUndefined();
    expect(getActiveAiContext(db, ana, null)!.text).toBe('v1');
  });

  it('el archivo no pisa una edición del panel salvo que el archivo cambie', () => {
    const { db, ana } = base();
    syncAiContextFromFile(db, ana, null, 'archivo 1');
    savePanelAiContext(db, ana, null, 'editado', ana);
    expect(syncAiContextFromFile(db, ana, null, 'archivo 1')).toMatchObject({ created: false, replacedPanel: false });
    expect(getActiveAiContext(db, ana, null)!.text).toBe('editado');
    expect(syncAiContextFromFile(db, ana, null, 'archivo 2')).toMatchObject({ created: true, replacedPanel: true });
    expect(getActiveAiContext(db, ana, null)).toMatchObject({ text: 'archivo 2', version: 3, source: 'archivo' });
  });

  it('la IA usa solo el prompt del flujo: sin flujo o sin prompt, null', () => {
    const { db, ana } = base();
    expect(effectiveAiContext(db, ana, 'costura')).toBeNull();
    savePanelAiContext(db, ana, null, 'general (ya no se usa)', ana);
    expect(effectiveAiContext(db, ana, 'costura')).toBeNull();
    expect(effectiveAiContext(db, ana, null)).toBeNull();
    savePanelAiContext(db, ana, 'costura', 'de costura', ana);
    expect(effectiveAiContext(db, ana, 'costura')).toMatchObject({ from: 'flujo', row: { text: 'de costura' } });
    expect(effectiveAiContext(db, ana, 'otro')).toBeNull();
    expect(listFlowsWithOwnAiContext(db, ana)).toEqual(['costura']);
  });

  it('cada cuenta tiene sus prompts (y los números sin dueña, los suyos)', () => {
    const { db, ana, bea } = base();
    savePanelAiContext(db, ana, 'costura', 'de Ana', ana);
    syncAiContextFromFile(db, null, 'costura', 'sin dueña');
    expect(effectiveAiContext(db, bea, 'costura')).toBeNull();
    expect(effectiveAiContext(db, ana, 'costura')!.row.text).toBe('de Ana');
    expect(effectiveAiContext(db, null, 'costura')!.row.text).toBe('sin dueña');
    savePanelAiContext(db, bea, 'costura', 'de Bea', bea);
    expect(getActiveAiContext(db, bea, 'costura')).toMatchObject({ version: 1 });
  });
});

describe('encendido y límite de la IA', () => {
  it('por defecto viene encendida: la cuenta, los números nuevos (límite 20) y todos los momentos', () => {
    const { db, ana } = base();
    expect(getAiSettings(db, ana)).toEqual({ enabled: true, dailyLimit: 20, saved: false });
    expect(aiStatusFor(db, 'a1')).toEqual({ active: true, owner: ana, dailyLimit: 20 });
    expect(listAiConnectionIds(db, ana)).toEqual(['a1', 'a2']);
    for (const stage of AI_STAGES) expect(aiStageOn(db, ana, 'costura', stage)).toBe(true);
  });

  it('la cuenta elige en qué momentos responde, por flujo (y aparte, sin flujo)', () => {
    const { db, ana, bea } = base();
    setAiStage(db, ana, 'costura', 'waiting_payment', false);
    setAiStage(db, ana, 'costura', 'paid', false);
    setAiStage(db, ana, null, 'sin_flujo', false);
    expect(aiStageOn(db, ana, 'costura', 'waiting_payment')).toBe(false);
    expect(aiStageOn(db, ana, 'costura', 'waiting_reply')).toBe(true);
    expect(aiStageOn(db, ana, 'otro', 'waiting_payment')).toBe(true);
    expect(aiStageOn(db, ana, null, 'sin_flujo')).toBe(false);
    expect(aiStageOn(db, bea, 'costura', 'waiting_payment')).toBe(true);
    expect(listAiStagesOff(db, ana, 'costura')).toEqual(['waiting_payment', 'paid']);
    expect(listAiStagesOff(db, ana, null)).toEqual(['sin_flujo']);
    setAiStage(db, ana, 'costura', 'paid', true);
    setAiStage(db, ana, 'costura', 'paid', true);
    expect(listAiStagesOff(db, ana, 'costura')).toEqual(['waiting_payment']);
    expect(() => setAiStage(db, ana, null, 'paid', false)).toThrow(RangeError);
  });

  it('la IA funciona en cada número salvo que la administradora le quite el permiso a la cuenta', () => {
    const { db, ana, bea } = base();
    // El encendido antiguo (cuenta y número) ya no cuenta: la IA va donde va el flujo.
    setConnectionAiEnabled(db, 'a1', false, T);
    setAiSettings(db, bea, { enabled: false }, bea, T);
    expect(aiStatusFor(db, 'a1')).toEqual({ active: true, owner: ana, dailyLimit: 20 });
    expect(aiStatusFor(db, 'b1')).toEqual({ active: true, owner: bea, dailyLimit: 20 });

    setPanelUserAiAllowed(db, ana, false);
    expect(getPanelUser(db, ana)!.ai_allowed).toBe(0);
    expect(aiStatusFor(db, 'a1')).toMatchObject({ active: false, reason: 'sin_permiso' });
    expect(aiStatusFor(db, 'b1')).toMatchObject({ active: true });
    setPanelUserAiAllowed(db, ana, true);

    setAiSettings(db, ana, { dailyLimit: 5 }, ana, T);
    expect(aiStatusFor(db, 'a1')).toEqual({ active: true, owner: ana, dailyLimit: 5 });
  });

  it('los números sin dueña no necesitan permiso; los eliminados nunca responden', () => {
    const { db, ana } = base();
    expect(aiStatusFor(db, 'libre')).toEqual({ active: true, owner: null, dailyLimit: 20 });

    setConnectionAiEnabled(db, 'a2', false, T);
    archiveConnection(db, 'a1', T);
    expect(aiStatusFor(db, 'a1')).toMatchObject({ active: false, reason: 'archivado' });
    expect(listAiConnectionIds(db, ana)).toEqual([]);
    expect(aiStatusFor(db, 'no-existe')).toMatchObject({ active: false, reason: 'sin_numero' });
  });

  it('rechaza límites fuera de 1 a 500', () => {
    const { db, ana } = base();
    for (const bad of [0, 501, 2.5]) expect(() => setAiSettings(db, ana, { dailyLimit: bad }, ana, T)).toThrow(RangeError);
    expect(getAiSettings(db, ana).saved).toBe(false);
    expect(setAiSettings(db, ana, { dailyLimit: 500 }, ana, T).dailyLimit).toBe(500);
  });

  it('anota que el "ia" de config.json ya se importó (sin tocar ai_enabled)', () => {
    const { db } = base();
    setConnectionAiPrompt(db, 'a1', 'costura');
    expect(aiConfigImported(db, 'a1')).toBe(false);
    markAiConfigImported(db, 'a1', T);
    expect(aiConfigImported(db, 'a1')).toBe(true);
    expect(aiConfigImported(db, 'a2')).toBe(false);
  });
});
