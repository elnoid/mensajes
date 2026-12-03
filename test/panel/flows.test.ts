import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getActiveFlow, listFlowVersions, syncFlowFromFile } from '../../src/db/repos/flows.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import type { FlowDefinition } from '../../src/flows/schema.js';
import { numberFields, textFields } from '../../src/panel/flow-editor.js';
import { CLIENTA, CLIENTA2 } from '../helpers.js';
import { costuraFlow } from '../fixtures.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

/** Formulario guiado con los valores actuales del flujo y los cambios indicados. */
function guidedForm(def: FlowDefinition, version: number, changes: Record<string, string> = {}) {
  const form: Record<string, string> = { base: String(version), disparadores: def.triggers.join('\n') };
  for (const t of textFields(def)) form[`texto:${t.key}`] = t.value;
  for (const n of numberFields(def)) form[`numero:${n.id}`] = String(n.value);
  return { ...form, ...changes };
}

function hidden(body: string, name: string): string {
  const m = new RegExp(`name="${name}" value="([^"]*)"`).exec(body);
  return m![1]!.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

async function setup() {
  env = await panelWithBot();
  await addUser(env.db, 'anto');
  const b = new Browser(env.app);
  await b.login('anto');
  const active = getActiveFlow(env.db, 'ventas', 'costura')!;
  return { b, def: JSON.parse(active.definition_json) as FlowDefinition, version: active.version };
}

describe('panel: editar flujos', () => {
  it('editar un texto: revisar muestra la diferencia, guardar crea v2 y las clientas nuevas la reciben', async () => {
    const { b, def, version } = await setup();
    const a = env.adapter('ventas');
    // Ana empieza con v1 antes del cambio
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(1000);

    const editor = await b.get('/c/ventas/flujos/costura');
    expect(editor.body).toContain('name="texto:bienvenida"');
    const nuevo = `${def.texts.bienvenida} 🧵 (editado)`;
    const review = await b.post('/c/ventas/flujos/costura/revisar', guidedForm(def, version, { 'texto:bienvenida': nuevo }));
    expect(review.statusCode).toBe(200);
    expect(review.body).toContain('1 cambio respecto a v1');
    expect(review.body).toContain('Texto «bienvenida»');
    expect(listFlowVersions(env.db, 'ventas', 'costura')).toHaveLength(1);

    const saved = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    expect(saved.headers.location).toBe('/c/ventas/flujos/costura?aviso=flujo_guardado');
    const v2 = getActiveFlow(env.db, 'ventas', 'costura')!;
    expect(v2).toMatchObject({ version: 2, source: 'panel' });
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'guardar_flujo' });

    // Bea (nueva) recibe el texto editado; Ana sigue en v1
    await a.simulateMessage({ contact: CLIENTA2, text: 'Quiero coser' });
    await env.advance(1000);
    expect(a.sent.some((m) => m.chatId === `${CLIENTA2.lid}@lid` && m.text === nuevo)).toBe(true);
    expect(a.sent.some((m) => m.chatId === `${CLIENTA.lid}@lid` && m.text === nuevo)).toBe(false);
    const runs = env.db.prepare('SELECT contact_id, flow_version FROM flow_runs ORDER BY id').all();
    expect(runs.map((r) => (r as { flow_version: number }).flow_version)).toEqual([1, 2]);
  });

  it('un flujo inválido no se guarda y muestra los errores', async () => {
    const { b, def, version } = await setup();
    const empty = await b.post('/c/ventas/flujos/costura/revisar', guidedForm(def, version, { 'texto:bienvenida': '   ', disparadores: '' }));
    expect(empty.statusCode).toBe(422);
    expect(empty.body).toContain('No se guardó');
    expect(empty.body).toContain('texts.bienvenida');
    expect(empty.body).toContain('triggers');

    const badNumber = await b.post('/c/ventas/flujos/costura/revisar', guidedForm(def, version, { 'numero:inicio/bienvenida/pausa': 'abc' }));
    expect(badNumber.statusCode).toBe(422);
    expect(badNumber.body).toContain('escribe un número');

    const json = JSON.parse(JSON.stringify(def)) as FlowDefinition;
    (json.sequences.inicio!.steps[1] as { file: string }).file = 'no-existe.ogg';
    const missing = await b.post('/c/ventas/flujos/costura/revisar', { base: '1', modo: 'avanzado', json: JSON.stringify(json) });
    expect(missing.statusCode).toBe(422);
    expect(missing.body).toContain('falta el archivo');
    expect(missing.body).toContain('no-existe.ogg');

    const broken = await b.post('/c/ventas/flujos/costura/revisar', { base: '1', modo: 'avanzado', json: '{"name": ' });
    expect(broken.body).toContain('El JSON no es válido');

    const renamed = await b.post('/c/ventas/flujos/costura/revisar', { base: '1', modo: 'avanzado', json: JSON.stringify({ ...def, name: 'otro' }) });
    expect(renamed.body).toContain('debe seguir siendo');
    expect(listFlowVersions(env.db, 'ventas', 'costura')).toHaveLength(1);
  });

  it('guardar revalida en el servidor (no confía en el campo oculto) y sin cambios no crea versión', async () => {
    const { b, def } = await setup();
    const forged = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: JSON.stringify({ ...def, triggers: [] }) });
    expect(forged.statusCode).toBe(422);
    const same = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: JSON.stringify(def) });
    expect(same.headers.location).toContain('aviso=sin_cambios');
    expect(listFlowVersions(env.db, 'ventas', 'costura')).toHaveLength(1);
  });

  it('avisa si un texto deja de usar {{banco}}', async () => {
    const { b, def, version } = await setup();
    const key = Object.keys(def.texts).find((k) => def.texts[k]!.includes('{{banco}}'))!;
    const review = await b.post('/c/ventas/flujos/costura/revisar', guidedForm(def, version, { [`texto:${key}`]: 'Transfiere a la cuenta de siempre' }));
    expect(review.statusCode).toBe(200);
    expect(review.body).toContain(`El texto «${key}» ya no incluye {{banco}}`);
  });

  it('si otra persona guardó mientras editaba, no pisa su versión', async () => {
    const { b, def, version } = await setup();
    const review = await b.post('/c/ventas/flujos/costura/revisar', guidedForm(def, version, { disparadores: 'quiero coser\nquiero aprender' }));
    const json = hidden(review.body, 'json');
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json });
    const late = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json });
    expect(late.statusCode).toBe(409);
  });

  it('activar una versión anterior (volver atrás) y descargarla en JSON', async () => {
    const { b, def, version } = await setup();
    const review = await b.post('/c/ventas/flujos/costura/revisar', guidedForm(def, version, { disparadores: 'quiero aprender' }));
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    const a = env.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    expect(a.sent).toHaveLength(0); // v2 ya no reconoce "quiero coser"

    const back = await b.post('/c/ventas/flujos/costura/versiones/1/activar');
    expect(back.headers.location).toContain('aviso=flujo_activado');
    expect(getActiveFlow(env.db, 'ventas', 'costura')!.version).toBe(1);
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(1000);
    expect(a.sent.length).toBeGreaterThan(0);

    const dl = await b.get('/c/ventas/flujos/costura/versiones/2/json');
    expect(dl.headers['content-disposition']).toContain('costura-v2.json');
    expect((JSON.parse(dl.body) as FlowDefinition).triggers).toEqual(['quiero aprender']);
  });

  it('no activa una versión si le faltan archivos de media', async () => {
    const { b, def } = await setup();
    rmSync(path.join(env.dataDir, 'media', 'ventas', 'entrega.jpg'));
    const review = await b.post('/c/ventas/flujos/costura/revisar', { base: '1', modo: 'avanzado', json: JSON.stringify(def) });
    expect(review.statusCode).toBe(422);
    expect(review.body).toContain('entrega.jpg');
  });

  it('otra persona sin acceso a la conexión no ve ni edita sus flujos', async () => {
    await setup();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.get('/c/ventas/flujos/costura')).statusCode).toBe(404);
    expect((await leo.post('/c/ventas/flujos/costura/versiones/1/activar')).statusCode).toBe(404);
  });
});

describe('flujos: archivo frente a panel al arrancar', () => {
  it('si el archivo no cambió se respeta la edición del panel; si cambió, el archivo gana', async () => {
    const { b, def, version } = await setup();
    const review = await b.post('/c/ventas/flujos/costura/revisar', guidedForm(def, version, { disparadores: 'quiero aprender' }));
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });

    const file = costuraFlow();
    expect(syncFlowFromFile(env.db, 'ventas', 'costura', file.json, file.hash)).toMatchObject({
      row: { version: 2, source: 'panel' },
      replacedPanel: false,
    });
    const changed = { ...file.definition, triggers: ['quiero coser', 'nuevo disparador'] };
    const json = JSON.stringify(changed);
    const res = syncFlowFromFile(env.db, 'ventas', 'costura', json, 'hash-nuevo');
    expect(res).toMatchObject({ row: { version: 3, source: 'archivo' }, replacedPanel: true });
  });
});

describe('panel: embudo', () => {
  it('cuenta cuántas clientas llegaron a cada paso y cómo terminaron', async () => {
    const { b } = await setup();
    const a = env.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(60_000);
    await a.simulateMessage({ contact: CLIENTA, text: 'sí' });
    await env.advance(10 * 60_000);
    await a.simulateMessage({ contact: CLIENTA2, text: 'Quiero coser' });
    await env.advance(8 * 86_400_000); // Bea no responde: se cierra a los 7 días
    await b.login('anto'); // la sesión dura 7 días

    const res = await b.get('/c/ventas/embudo?periodo=todo');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('2 clientas iniciaron');
    const row = (id: string) => new RegExp(`data-paso="${id}">[\\s\\S]*?<td class="num">(\\d+)</td>`).exec(res.body)?.[1];
    expect(row('bienvenida')).toBe('2');
    expect(row('espera_respuesta')).toBe('1');
    expect(row('recordatorio_espera')).toBe('1');
    expect(row('ahora_enviamos')).toBe('1');
    expect(res.body).toContain('sin respuesta');
    expect(res.body).toContain('Secuencia principal');
    expect(res.body).not.toContain('<code>');

    const empty = await b.get('/c/ventas/embudo?periodo=7');
    expect(empty.body).toContain('0 clientas iniciaron');
  });
});
