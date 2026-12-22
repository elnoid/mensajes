import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { migrate, openDatabase } from '../../src/db/database.js';
import { parseFlowDefinition } from '../../src/flows/loader.js';
import { costuraFlow } from '../fixtures.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

it('migración 18: quita «¿te recuerdo?» de los flujos guardados, suelta a quien esperaba y cancela los recordatorios', () => {
  const file = costuraFlow();
  const old = JSON.parse(file.json) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  Object.assign(old.intents.pago_mas_tarde, { reply: 'preguntar_cuando', reminder: 'recordatorio', confirm: 'confirmar_recordatorio' });
  const { cierre_no_interesa, ...texts } = old.texts;
  old.texts = { ...texts, preguntar_cuando: '¿Cuándo?', recordatorio: 'Te recuerdo', cierre_no_interesa, confirmar_recordatorio: 'Te escribo {{cuando}}' };
  const oldJson = JSON.stringify(old);
  // Editado en el panel: otro texto y una plantilla para el recordatorio.
  const panel = JSON.stringify({ ...old, texts: { ...old.texts, bienvenida: 'Hola del panel' }, templates: { recordatorio: { name: 'r', language: 'es', params: [] } } });
  // Sin recordatorio y con su propia respuesta: no se toca.
  const own = JSON.stringify({ intents: { pago_mas_tarde: { cancel_followups: true, reply: 'dale' } }, texts: { dale: '¡Dale!' } });

  const db = openDatabase(':memory:');
  const flow = db.prepare('INSERT INTO flows (id, owner_id, name, version, definition_json, hash, active) VALUES (?, NULL, ?, ?, ?, ?, ?)');
  flow.run(1, 'costura', 1, oldJson, sha(oldJson), 0);
  flow.run(2, 'costura', 2, panel, sha(panel), 1);
  flow.run(3, 'otro', 1, own, 'intacto', 1);
  db.exec(`
    INSERT INTO connections (id, name) VALUES ('a', 'A');
    INSERT INTO contacts (id, connection_id, phone) VALUES (1, 'a', '1'), (2, 'a', '2');
    INSERT INTO flow_runs (id, connection_id, contact_id, flow_id, flow_version, status) VALUES (1, 'a', 1, 2, 2, 'asking_when'), (2, 'a', 2, 2, 2, 'waiting_payment');
    INSERT INTO scheduled_jobs (id, connection_id, contact_id, flow_run_id, kind, run_at, quiet_policy, dedupe_key, status) VALUES
      (1, 'a', 2, 2, 'reminder', 'x', 'exact', 'r', 'pending'), (2, 'a', 2, 2, 'followup', 'x', 'defer', 'f', 'pending'), (3, 'a', 1, 1, 'reminder', 'x', 'defer', 'h', 'done');
    INSERT INTO ai_stages_off (owner_id, flow_name, stage) VALUES (NULL, 'costura', 'asking_when'), (NULL, 'costura', 'paid');
  `);
  db.pragma('user_version = 17');
  migrate(db);

  const flows = db.prepare('SELECT definition_json AS json, hash FROM flows ORDER BY id').all() as { json: string; hash: string }[];
  // Igual al archivo nuevo: al arrancar no lo reimporta encima de lo editado en el panel.
  expect(flows[0]).toEqual({ json: file.json, hash: file.hash });
  const edited = parseFlowDefinition(JSON.parse(flows[1]!.json));
  expect(edited.issues).toEqual([]);
  expect(edited.flow!.hash).toBe(flows[1]!.hash);
  expect(edited.flow!.definition.texts).toEqual({ ...file.definition.texts, bienvenida: 'Hola del panel' });
  expect(edited.flow!.definition.templates).toBeUndefined();
  expect(flows[2]).toEqual({ json: own, hash: 'intacto' });

  expect(db.prepare('SELECT status FROM flow_runs ORDER BY id').pluck().all()).toEqual(['waiting_payment', 'waiting_payment']);
  expect(db.prepare('SELECT status FROM scheduled_jobs ORDER BY id').pluck().all()).toEqual(['cancelled', 'pending', 'done']);
  expect(db.prepare('SELECT stage FROM ai_stages_off').pluck().all()).toEqual(['paid']);
});
