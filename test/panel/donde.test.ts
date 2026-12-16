import { afterEach, describe, expect, it } from 'vitest';
import { transferNumber } from '../../src/connections/ownership.js';
import { getActiveFlow, listFlowNames, listFlowTargets } from '../../src/db/repos/flows.js';
import { CLIENTA, CLIENTA2 } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

/** Vale es dueña de «ventas» y «otra» (el flujo costura pasa a su cuenta) y agrega un tercer número. */
async function setup() {
  env = await panelWithBot();
  const vale = await addUser(env.db, 'vale', { conns: [] });
  for (const id of ['ventas', 'otra']) {
    expect(transferNumber(env.db, env.dataDir, id, vale.id)).toMatchObject({ ok: true });
    env.live.ownerChanged(id);
  }
  const b = new Browser(env.app);
  await b.login('vale');
  const created = await b.post('/numeros/nuevo', { nombre: 'Tienda' });
  expect(created.headers.location).toBe('/c/tienda/numero?aviso=numero_creado');
  return { b, vale };
}

describe('flujos de la cuenta: dónde funciona', () => {
  it('el flujo es de la cuenta; se marca en otro número y ese número empieza a responder', async () => {
    const { b, vale } = await setup();
    expect(listFlowNames(env.db, vale.id)).toEqual(['costura']);
    expect(listFlowTargets(env.db, vale.id, 'costura')).toEqual(['otra', 'ventas']);

    const list = await b.get('/c/tienda/flujos');
    expect(list.body).toContain('Ventas costura');
    expect(list.body).toContain('no en este número');
    const editor = await b.get('/c/tienda/flujos/costura');
    expect(editor.body).toContain('Dónde funciona');
    // ventas y otra lo piden en su config.json: marcadas y sin poder desmarcarse
    expect(editor.body).toMatch(/value="ventas" checked\s+disabled/);
    expect(editor.body).toMatch(/value="tienda" \s*>/);

    const t = env.adapter('tienda');
    await t.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(5000);
    expect(t.sent).toHaveLength(0);

    const saved = await b.post('/c/tienda/flujos/costura/donde', { numero: ['tienda', 'numero-ajeno'] });
    expect(saved.headers.location).toBe('/c/tienda/flujos/costura?aviso=donde_guardado#donde');
    expect(listFlowTargets(env.db, vale.id, 'costura')).toEqual(['otra', 'tienda', 'ventas']);
    await t.simulateMessage({ contact: CLIENTA2, text: 'Quiero coser' });
    await env.advance(5000);
    expect(t.sent.length).toBeGreaterThan(0);

    // Desmarcar: ventas y otra siguen (lo pide el servidor); tienda se quita.
    await b.post('/c/tienda/flujos/costura/donde', {});
    expect(listFlowTargets(env.db, vale.id, 'costura')).toEqual(['otra', 'ventas']);
  });

  it('un flujo nuevo parte marcado en el número desde donde se crea; no se enciende si repite la frase de otro', async () => {
    const { b, vale } = await setup();
    await b.get('/c/ventas/flujos');
    const created = await b.post('/c/ventas/flujos/nuevo', { nombre: 'Clases', frase: 'quiero coser' });
    expect(created.headers.location).toBe('/c/ventas/flujos/clases?aviso=flujo_creado');
    expect(listFlowTargets(env.db, vale.id, 'clases')).toEqual(['ventas']);

    const def = JSON.parse(getActiveFlow(env.db, vale.id, 'clases')!.definition_json) as Record<string, unknown>;
    delete def.enabled;
    const review = await b.post('/c/ventas/flujos/clases/revisar', { modo: 'avanzado', base: '1', json: JSON.stringify(def) });
    expect(review.statusCode).toBe(422);
    expect(review.body).toContain('ya inicia el flujo');

    // En un número donde costura no funciona, sí se puede encender.
    await b.post('/c/ventas/flujos/clases/donde', { numero: 'tienda' });
    expect(listFlowTargets(env.db, vale.id, 'clases')).toEqual(['tienda']);
    const ok = await b.post('/c/ventas/flujos/clases/revisar', { modo: 'avanzado', base: '1', json: JSON.stringify(def) });
    expect(ok.statusCode).toBe(200);
    // …pero ya encendido no se puede marcar donde choca.
    const json = /name="json" value="([^"]*)"/.exec(ok.body)![1]!.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    await b.post('/c/ventas/flujos/clases/guardar', { base: '1', json });
    const clash = await b.post('/c/ventas/flujos/clases/donde', { numero: ['tienda', 'ventas'] });
    expect(clash.statusCode).toBe(422);
    expect(clash.body).toContain('Ventas costura');
    expect(listFlowTargets(env.db, vale.id, 'clases')).toEqual(['tienda']);
  });

  it('otra cuenta no ve ni marca flujos ajenos', async () => {
    await setup();
    const bea = await addUser(env.db, 'bea', { conns: [] });
    const b2 = new Browser(env.app);
    await b2.login('bea');
    await b2.post('/numeros/nuevo', { nombre: 'Bea uno' });
    expect((await b2.get('/c/ventas/flujos/costura')).statusCode).toBe(404);
    expect((await b2.get('/c/bea-uno/flujos')).body).not.toContain('Clases de Tejido');
    await b2.post('/c/bea-uno/flujos/nuevo', { nombre: 'Mío', frase: 'hola' });
    await b2.post('/c/bea-uno/flujos/mio/donde', { numero: ['bea-uno', 'ventas'] });
    expect(listFlowTargets(env.db, bea.id, 'mio')).toEqual(['bea-uno']);
  });
});

describe('Todos mis números', () => {
  it('Chats, Resumen y Embudo pueden mirar todos los números de la cuenta a la vez', async () => {
    const { b } = await setup();
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.adapter('otra').simulateMessage({ contact: CLIENTA2, text: 'Quiero coser' });
    await env.advance(60_000);

    const one = await b.get('/c/ventas/chats');
    expect(one.body).toContain('Todos mis números');
    expect(one.body).toContain('1 chat');
    const all = await b.get('/c/ventas/chats?numeros=todos');
    expect(all.body).toContain('2 chats');
    expect(all.body).toContain('class="ficha-numero">otra<');
    expect(all.body).toContain(`href="/c/otra/chats/`);

    const resumen = await b.get('/c/ventas?numeros=todos');
    expect(resumen.body).toMatch(/Llegaron<\/span><strong>2</);
    expect((await b.get('/c/ventas')).body).toMatch(/Llegaron<\/span><strong>1</);

    const embudo = await b.get('/c/ventas/embudo?numeros=todos');
    expect(embudo.body).toContain('2 clientas iniciaron');
    expect((await b.get('/c/ventas/embudo')).body).toContain('1 clienta inició');

    const csv = await b.get('/c/ventas/exportar?formato=csv&numeros=todos');
    expect(csv.body.split('\r\n')[0]).toMatch(/^\uFEFFnumero;fecha/);
  });
});
