import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { afterEach, describe, expect, it } from 'vitest';
import { getActiveFlow, listFlowVersions, syncFlowFromFile } from '../../src/db/repos/flows.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import type { FlowDefinition } from '../../src/flows/schema.js';
import { CLIENTA, CLIENTA2 } from '../helpers.js';
import { accountDir, readFlowBank } from '../../src/flows/loader.js';
import { saveCloudCredentials } from '../../src/whatsapp/cloud/credentials.js';
import { costuraFlow } from '../fixtures.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function hidden(body: string, name: string): string {
  const m = new RegExp(`name="${name}" value="([^"]*)"`).exec(body);
  return unescape(m![1]!);
}

/** Lo que enviaría el navegador con el formulario del editor tal como está en la página (sin el botón). */
function editorForm(body: string): Record<string, string> {
  const start = body.indexOf('class="editor-flujo');
  const form = body.slice(start, body.indexOf('</form>', start));
  const out: Record<string, string> = {};
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) {
    const name = /name="([^"]+)"/.exec(tag)?.[1];
    if (name && name !== '_csrf') out[name] = unescape(/value="([^"]*)"/.exec(tag)?.[1] ?? '');
  }
  for (const m of form.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) out[m[1]!] = unescape(m[2]!);
  for (const m of form.matchAll(/<select[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    out[m[1]!] = unescape(/<option value="([^"]*)" selected/.exec(m[2]!)?.[1] ?? /<option value="([^"]*)"/.exec(m[2]!)![1]!);
  }
  return out;
}

/** Abre el editor, cambia campos y aprieta un botón (por defecto «Revisar cambios»). */
async function submitEditor(b: Browser, changes: Record<string, string> = {}, accion = 'revisar', page?: string, flow = 'costura') {
  const html = page ?? (await b.get(`/c/ventas/flujos/${flow}`)).body;
  return b.post(`/c/ventas/flujos/${flow}/revisar`, { ...editorForm(html), ...changes, accion });
}

async function setup() {
  env = await panelWithBot();
  await addUser(env.db, 'anto');
  const b = new Browser(env.app);
  await b.login('anto');
  const active = getActiveFlow(env.db, null, 'costura')!;
  return { b, def: JSON.parse(active.definition_json) as FlowDefinition, version: active.version };
}

describe('panel: editar flujos', () => {
  it('editar un texto: revisar muestra la diferencia, guardar crea v2 y las clientas nuevas la reciben', async () => {
    const { b, def } = await setup();
    const a = env.adapter('ventas');
    // Ana empieza con v1 antes del cambio
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(1000);

    const editor = await b.get('/c/ventas/flujos/costura');
    expect(editor.body).toContain('name="texto:bienvenida"');
    expect(editor.body).toContain('Secuencia principal');
    const nuevo = `${def.texts.bienvenida} 🧵 (editado)`;
    const review = await submitEditor(b, { 'texto:bienvenida': nuevo });
    expect(review.statusCode).toBe(200);
    expect(review.body).toContain('1 cambio respecto a la versión 1');
    expect(review.body).toContain('Texto · Secuencia principal, paso 1');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(1);

    const saved = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    expect(saved.headers.location).toBe('/c/ventas/flujos/costura?aviso=flujo_guardado');
    const v2 = getActiveFlow(env.db, null, 'costura')!;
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
    const { b, def } = await setup();
    const empty = await submitEditor(b, { 'texto:bienvenida': '   ', disparadores: '' });
    expect(empty.statusCode).toBe(422);
    expect(empty.body).toContain('No se guardó');
    expect(empty.body).toContain('Secuencia principal, paso 1: el mensaje está vacío.');
    expect(empty.body).toContain('Escribe al menos una frase que inicie el flujo.');

    const badNumber = await submitEditor(b, { 'pausa:audio_apertura': 'abc' });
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
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(1);
  });

  it('guardar revalida en el servidor (no confía en el campo oculto) y sin cambios no crea versión', async () => {
    const { b, def } = await setup();
    const forged = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: JSON.stringify({ ...def, triggers: [] }) });
    expect(forged.statusCode).toBe(422);
    const same = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: JSON.stringify(def) });
    expect(same.headers.location).toContain('aviso=sin_cambios');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(1);
  });

  it('avisa si un texto deja de usar {{banco}}', async () => {
    const { b, def } = await setup();
    const key = Object.keys(def.texts).find((k) => def.texts[k]!.includes('{{banco}}'))!;
    const review = await submitEditor(b, { [`texto:${key}`]: 'Transfiere a la cuenta de siempre' });
    expect(review.statusCode).toBe(200);
    expect(review.body).toMatch(/Secuencia principal, paso \d+ «[^»]*» ya no incluye \{\{banco\}\}/);
  });

  it('si otra persona guardó mientras editaba, no pisa su versión', async () => {
    const { b } = await setup();
    const review = await submitEditor(b, { disparadores: 'quiero coser\nquiero aprender' });
    const json = hidden(review.body, 'json');
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json });
    const late = await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json });
    expect(late.statusCode).toBe(409);
  });

  it('activar una versión anterior (volver atrás) y descargarla en JSON', async () => {
    const { b } = await setup();
    const review = await submitEditor(b, { disparadores: 'quiero aprender' });
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    const a = env.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    expect(a.sent).toHaveLength(0); // v2 ya no reconoce "quiero coser"

    const back = await b.post('/c/ventas/flujos/costura/versiones/1/activar');
    expect(back.headers.location).toContain('aviso=flujo_activado');
    expect(getActiveFlow(env.db, null, 'costura')!.version).toBe(1);
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(1000);
    expect(a.sent.length).toBeGreaterThan(0);

    const dl = await b.get('/c/ventas/flujos/costura/versiones/2/json');
    expect(dl.headers['content-disposition']).toContain('costura-v2.json');
    expect((JSON.parse(dl.body) as FlowDefinition).triggers).toEqual(['quiero aprender']);
  });

  it('no activa una versión si le faltan archivos de media', async () => {
    const { b, def } = await setup();
    rmSync(path.join(env.dataDir, 'cuentas', 'sin-duena', 'media', 'entrega.jpg'));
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
    expect((await leo.post('/c/ventas/flujos/costura/estado', { encender: '0' })).statusCode).toBe(404);
    expect(JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json).enabled).toBeUndefined();
  });
});

describe('panel: interruptor encendido/apagado', () => {
  it('en la lista de flujos un clic lo apaga (rojo) y otro lo enciende (verde); el bot lo respeta', async () => {
    const { b } = await setup();
    const lista = await b.get('/c/ventas/flujos');
    expect(lista.body).toMatch(/class="interruptor encendido" role="switch" aria-checked="true"/);
    expect(lista.body).toContain('action="/c/ventas/flujos/costura/estado"');

    const off = await b.post('/c/ventas/flujos/costura/estado', { encender: '0', volver: 'lista' });
    expect(off.headers.location).toBe('/c/ventas/flujos?aviso=flujo_apagado');
    const v2 = getActiveFlow(env.db, null, 'costura')!;
    expect(v2).toMatchObject({ version: 2, source: 'panel' });
    expect(JSON.parse(v2.definition_json).enabled).toBe(false);
    const apagada = await b.get('/c/ventas/flujos?aviso=flujo_apagado');
    expect(apagada.body).toMatch(/class="interruptor apagado" role="switch" aria-checked="false"/);
    expect(apagada.body).toContain('Flujo apagado');

    const a = env.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(60_000);
    expect(a.sent.filter((m) => m.chatId === `${CLIENTA.lid}@lid`)).toEqual([]);

    // Desde el editor vuelve al editor
    const on = await b.post('/c/ventas/flujos/costura/estado', { encender: '1', volver: 'editor' });
    expect(on.headers.location).toBe('/c/ventas/flujos/costura?aviso=flujo_encendido');
    expect(JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json).enabled).toBeUndefined();
    await a.simulateMessage({ contact: CLIENTA2, text: 'Quiero coser' });
    await env.advance(60_000);
    expect(a.sent.some((m) => m.chatId === `${CLIENTA2.lid}@lid`)).toBe(true);

    // Apretar dos veces lo mismo no crea versiones de más
    await b.post('/c/ventas/flujos/costura/estado', { encender: '1', volver: 'lista' });
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(3);
  });

  it('no enciende un flujo cuya frase choca con otro encendido en el mismo número', async () => {
    const { b } = await setup();
    await b.post('/c/ventas/flujos/nuevo', { nombre: 'Copia', frase: 'quiero coser' });
    const res = await b.post('/c/ventas/flujos/copia/estado', { encender: '1', volver: 'lista' });
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain('No se pudo cambiar «Copia»');
    expect(JSON.parse(getActiveFlow(env.db, null, 'copia')!.definition_json).enabled).toBe(false);
  });
});

describe('panel: armar flujos', () => {
  it('agregar, mover, duplicar y borrar mensajes no guarda nada hasta revisar; los tiempos van con unidad', async () => {
    const { b } = await setup();
    const added = await submitEditor(b, {}, 'agregar:inicio:texto');
    expect(added.statusCode).toBe(200);
    expect(added.body).toContain('name="texto:mensaje_1"');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(1);

    const moved = await submitEditor(b, { 'texto:mensaje_1': 'Mensaje nuevo de prueba' }, 'subir:mensaje_1', added.body);
    expect(moved.body.indexOf('id="p-mensaje_1"')).toBeLessThan(moved.body.indexOf('id="p-urgencia"'));
    expect(moved.body).toContain('Mensaje nuevo de prueba');

    const dup = await submitEditor(b, {}, 'duplicar:bienvenida', moved.body);
    expect(dup.body).toContain('id="p-mensaje_2"');
    const gone = await submitEditor(b, {}, 'borrar:mensaje_2', dup.body);
    expect(gone.body).not.toContain('id="p-mensaje_2"');

    const review = await submitEditor(b, { 'pausa:bienvenida': '2', 'pausa:bienvenida:unidad': 'minutos' }, 'revisar', gone.body);
    expect(review.statusCode).toBe(200);
    expect(review.body).toContain('Mensajes de «Secuencia principal»');
    expect(review.body).toContain('Mensaje nuevo de prueba');
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });

    const v2 = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    const ids = v2.sequences.inicio!.steps.map((st) => st.id);
    expect(ids.indexOf('mensaje_1')).toBe(ids.indexOf('urgencia') - 1);
    expect(ids).not.toContain('mensaje_2');
    expect(v2.texts.mensaje_2).toBeUndefined();
    expect(v2.sequences.inicio!.steps[0]).toMatchObject({ id: 'bienvenida', pause_s: 120 });
  });

  it('imagen con texto: se agrega bajo la imagen, se guarda y la clienta lo recibe junto a la imagen', async () => {
    const { b } = await setup();
    const editor = (await b.get('/c/ventas/flujos/costura')).body;
    expect(editor).toContain('value="texto_imagen:imagen_entrega"');
    const added = await submitEditor(b, {}, 'texto_imagen:imagen_entrega', editor);
    expect(added.body).toContain('name="texto:texto_imagen_entrega_1"');
    expect(added.body).toContain('value="sin_texto_imagen:imagen_entrega"');
    const texto = '📦 Esto es todo lo que vas a recibir';
    const review = await submitEditor(b, { 'texto:texto_imagen_entrega_1': texto }, 'revisar', added.body);
    expect(review.statusCode).toBe(200);
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    const v2 = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    expect(v2.sequences.inicio!.steps.find((st) => st.id === 'imagen_entrega')).toMatchObject({ caption: 'texto_imagen_entrega_1' });

    const a = env.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(60_000);
    expect(a.sent.find((m) => m.kind === 'image')).toMatchObject({ file: 'entrega.jpg', text: texto });

    // Quitar el texto deja la imagen sola y borra el texto del borrador
    const again = (await b.get('/c/ventas/flujos/costura')).body;
    const removed = await submitEditor(b, {}, 'sin_texto_imagen:imagen_entrega', again);
    expect(removed.body).not.toContain('name="texto:texto_imagen_entrega_1"');
    expect(removed.body).toContain('value="texto_imagen:imagen_entrega"');
  });

  it('seguimiento en su propia tarjeta y vista previa de media; sin tarjetas de banco ni «Cómo escribir»', async () => {
    const { b } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).toContain('id="seguimiento-inicio"');
    expect(page).toContain('<img class="vista-imagen" src="/c/ventas/media/entrega.jpg"');
    expect(page).toContain('<audio controls preload="none" src="/c/ventas/media/');
    expect(page).not.toContain('Datos de banco');
    expect(page).not.toContain('Cómo escribir');
    expect(page).toContain('Exportar');
    expect((await b.post('/c/ventas/flujos/costura/banco', { banco: 'Otro banco' })).statusCode).toBe(404);

    const img = await b.get('/c/ventas/media/entrega.jpg');
    expect(img.statusCode).toBe(200);
    expect((await b.get('/c/ventas/media/..%2Fconexiones%2Fventas%2Fbanco.txt')).statusCode).toBe(404);
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.get('/c/ventas/media/entrega.jpg')).statusCode).toBe(404);
  });

  it('datos de la cuenta del flujo: van antes de «cuando paga», se guardan fuera del flujo y sin perder el borrador', async () => {
    const { b, def } = await setup();
    const lista = (await b.get('/c/ventas/flujos/costura?modo=lista')).body;
    const card = lista.indexOf('id="cuenta-pago"');
    expect(card).toBeGreaterThan(lista.indexOf('id="secuencia-inicio"'));
    expect(card).toBeLessThan(lista.indexOf('id="secuencia-si_paga"'));
    // En el lienzo, van en el panel del bloque «Espera el comprobante».
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    const cajon = page.indexOf('id="cajon-comprobante"');
    expect(cajon).toBeGreaterThan(0);
    expect(page.indexOf('id="cuenta-pago"')).toBeGreaterThan(cajon);
    expect(page).toContain('Vacío: se usan los datos generales de la cuenta (banco.txt).');

    const cuenta = 'Banco de Chile · Cuenta Vista\r\nN° 99887766\r\nRUT 11.111.111-1';
    const nuevo = `${def.texts.bienvenida} (borrador)`;
    const res = await submitEditor(b, { cuenta_pago: cuenta, 'texto:bienvenida': nuevo }, 'cuenta_pago', page);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Listo: los comprobantes de este flujo se revisan con estos datos desde ahora.');
    expect(res.body).toContain('Guardados: los comprobantes de este flujo se revisan con estos datos.');
    expect(res.body).toContain('(borrador)');
    expect(readFlowBank(accountDir(env.dataDir, null), 'costura')).toBe('Banco de Chile · Cuenta Vista\nN° 99887766\nRUT 11.111.111-1');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(1);
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'cuenta_pago_flujo' });
    expect(JSON.stringify(getActiveFlow(env.db, null, 'costura'))).not.toContain('99887766');

    // Otro botón del editor con los mismos datos no vuelve a guardar; vaciarlos vuelve a los de la cuenta.
    const audits = listPanelAudit(env.db, 'ventas').length;
    await submitEditor(b, {}, 'actualizar', res.body);
    expect(listPanelAudit(env.db, 'ventas')).toHaveLength(audits);
    await submitEditor(b, { cuenta_pago: '' }, 'cuenta_pago');
    expect(readFlowBank(accountDir(env.dataDir, null), 'costura')).toBe('');

    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.post('/c/ventas/flujos/costura/revisar', { cuenta_pago: 'x', accion: 'cuenta_pago', base: '1' })).statusCode).toBe(404);
    expect(readFlowBank(accountDir(env.dataDir, null), 'costura')).toBe('');
  });

  it('en la vista de lista, el «+» entre mensajes agrega el bloque justo ahí', async () => {
    const { b, def } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura?modo=lista')).body;
    const ids = def.sequences.inicio!.steps.map((st) => st.id);
    expect(page).toContain('value="agregar:inicio:texto:1"');
    expect(page.indexOf('id="p-insertar-inicio-1"')).toBeLessThan(page.indexOf(`id="p-${ids[1]}"`));
    expect(page.indexOf('id="p-insertar-inicio-1"')).toBeGreaterThan(page.indexOf(`id="p-${ids[0]}"`));

    const added = await submitEditor(b, {}, 'agregar:inicio:texto:1', page);
    const body = added.body;
    expect(body.indexOf('id="p-mensaje_1"')).toBeGreaterThan(body.indexOf(`id="p-${ids[0]}"`));
    expect(body.indexOf('id="p-mensaje_1"')).toBeLessThan(body.indexOf(`id="p-${ids[1]}"`));

    const review = await submitEditor(b, { 'texto:mensaje_1': 'Nuevo en el medio' }, 'revisar', body);
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    const v2 = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    expect(v2.sequences.inicio!.steps.map((st) => st.id).slice(0, 3)).toEqual([ids[0], 'mensaje_1', ids[1]]);
  });

  it('una imagen nueva viene con su cuadro de texto; si queda vacío, se envía sin texto', async () => {
    const { b } = await setup();
    const added = await submitEditor(b, {}, 'agregar:inicio:imagen:0');
    expect(added.body).toMatch(/<textarea name="texto:texto_mensaje_1_1"[^>]*placeholder="Texto bajo la imagen \(opcional\)"/);
    expect(added.body).toContain('value="sin_texto_imagen:mensaje_1"');

    // Vacío: se guarda la imagen sola.
    const review = await submitEditor(b, {}, 'revisar', added.body);
    expect(review.statusCode).toBe(200);
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    const v2 = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    expect(v2.sequences.inicio!.steps[0]).toMatchObject({ id: 'mensaje_1', send: 'image' });
    expect(v2.sequences.inicio!.steps[0]).not.toHaveProperty('caption');
    expect(v2.texts.texto_mensaje_1_1).toBeUndefined();

    // Con texto: va bajo la imagen.
    const again = await submitEditor(b, {}, 'agregar:inicio:imagen:0');
    const id = /name="texto:(texto_mensaje_\d+_1)"/.exec(again.body)![1]!;
    const review2 = await submitEditor(b, { [`texto:${id}`]: 'Mira este molde' }, 'revisar', again.body);
    await b.post('/c/ventas/flujos/costura/guardar', { base: '2', json: hidden(review2.body, 'json') });
    const v3 = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    const step = v3.sequences.inicio!.steps[0] as { caption?: string };
    expect(v3.texts[step.caption!]).toBe('Mira este molde');
  });

  it('subir archivos desde el editor: se guardan en la carpeta de media y quedan elegidos en el borrador', async () => {
    const { b } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).toContain('enctype="multipart/form-data"');
    expect(page).toContain('name="subir:pdf_18_proyectos"');
    const form = editorForm(page);
    const pdf = Buffer.from('%PDF-1.4 guía de prueba');

    const res = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...form, accion: 'cargar:pdf_18_proyectos' }, {
      'subir:pdf_18_proyectos': { filename: 'Guía Nº 2 (final).PDF', data: pdf },
    });
    expect(res.statusCode).toBe(200);
    const mediaDir = path.join(env.dataDir, 'cuentas', 'sin-duena', 'media');
    expect(readFileSync(path.join(mediaDir, 'guia-n-2-final.pdf')).equals(pdf)).toBe(true);
    expect(res.body).toContain('<option value="guia-n-2-final.pdf" selected>');
    expect(res.body).toContain('value="Guía Nº 2 (final).PDF"'); // nombre que verá la clienta
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(1); // no se guarda hasta revisar
    // «Subir archivo» solo sube: el PDF no cambia de lugar
    const ids = (b: string) => JSON.parse(hidden(b, 'borrador')).sequences.inicio.steps.map((st: { id: string }) => st.id);
    expect(ids(res.body)).toEqual(ids(page));
    expect(page).toContain('value="cargar:pdf_18_proyectos"');

    // Otro archivo distinto con el mismo nombre no pisa el anterior
    const otro = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...editorForm(res.body), accion: 'cargar:pdf_bolsos' }, {
      'subir:pdf_bolsos': { filename: 'guia n 2 final.pdf', data: Buffer.from('%PDF-1.4 otra') },
    });
    expect(otro.body).toContain('<option value="guia-n-2-final-2.pdf" selected>');

    // Tipo equivocado o contenido que no corresponde: no se guarda
    const malo = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...form, accion: 'cargar:audio_apertura' }, {
      'subir:audio_apertura': { filename: 'audio.mp3', data: Buffer.from('ID3 mp3') },
    });
    expect(malo.body).toContain('no se pudo convertir el audio');
    expect(existsSync(path.join(mediaDir, 'audio.ogg'))).toBe(false);
    const video = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...form, accion: 'cargar:audio_apertura' }, {
      'subir:audio_apertura': { filename: 'audio.exe', data: Buffer.from('MZ') },
    });
    expect(video.body).toContain('las notas de voz tienen que ser .mp3, .m4a, .wav, .aac, .ogg u .opus');
    const falso = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...form, accion: 'cargar:imagen_entrega' }, {
      'subir:imagen_entrega': { filename: 'foto.jpg', data: Buffer.from('<html>no es imagen</html>') },
    });
    expect(falso.body).toContain('Las imágenes tienen que ser');
    expect(existsSync(path.join(mediaDir, 'foto.jpg'))).toBe(false);

    // Revisar y guardar con el archivo nuevo
    const review = await submitEditor(b, {}, 'revisar', res.body);
    expect(review.statusCode).toBe(200);
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    const v2 = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    expect(v2.sequences.inicio!.steps.find((st) => st.id === 'pdf_18_proyectos')).toMatchObject({ file: 'guia-n-2-final.pdf' });
  });

  it('un audio .mp3 o .wav se convierte solo a nota de voz de WhatsApp (OGG Opus)', async () => {
    const { b } = await setup();
    const form = editorForm((await b.get('/c/ventas/flujos/costura')).body);
    const mediaDir = path.join(env.dataDir, 'cuentas', 'sin-duena', 'media');
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'audio-test-'));
    const wav = toneWav(1);
    writeFileSync(path.join(tmp, 'tono.wav'), wav);
    execFileSync(ffmpegPath as unknown as string, ['-loglevel', 'error', '-i', path.join(tmp, 'tono.wav'), '-c:a', 'libmp3lame', path.join(tmp, 'tono.mp3')]);
    const mp3 = readFileSync(path.join(tmp, 'tono.mp3'));
    rmSync(tmp, { recursive: true, force: true });

    const res = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...form, accion: 'cargar:audio_apertura' }, {
      'subir:audio_apertura': { filename: 'Saludo Inicial.mp3', data: mp3 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<option value="saludo-inicial.ogg" selected>');
    const ogg = readFileSync(path.join(mediaDir, 'saludo-inicial.ogg'));
    expect(ogg.subarray(0, 4).toString('latin1')).toBe('OggS');
    expect(ogg.subarray(0, 200).includes('OpusHead')).toBe(true);
    expect(existsSync(path.join(mediaDir, 'saludo-inicial.mp3'))).toBe(false);

    const deWav = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...editorForm(res.body), accion: 'cargar:audio_apertura' }, {
      'subir:audio_apertura': { filename: 'grabación.wav', data: wav },
    });
    expect(deWav.body).toContain('<option value="grabacion.ogg" selected>');
  }, 30_000);

  it('sin sesión o sin el token no se acepta ningún archivo', async () => {
    const { b } = await setup();
    const form = editorForm((await b.get('/c/ventas/flujos/costura')).body);
    const file = { 'subir:pdf_bolsos': { filename: 'x.pdf', data: Buffer.from('%PDF-1.4 x') } };
    const anon = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...form, accion: 'cargar:pdf_bolsos' }, file, { cookie: false });
    expect(anon.statusCode).toBe(401);
    b.csrf = 'otro';
    const forged = await b.postFiles('/c/ventas/flujos/costura/revisar', { ...form, accion: 'cargar:pdf_bolsos' }, file);
    expect(forged.statusCode).toBe(403);
    expect(existsSync(path.join(env.dataDir, 'cuentas', 'sin-duena', 'media', 'x.pdf'))).toBe(false);
  });

  it('no deja una secuencia sin mensajes', async () => {
    const { b } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    let body = page;
    for (const id of ['gracias', 'ahora_enviamos_pago', 'pdf_hecho_en_casa', 'pdf_tu_rincon']) body = (await submitEditor(b, {}, `borrar:${id}`, body)).body;
    const last = await submitEditor(b, {}, 'borrar:pdf_navidad', body);
    expect(last.body).toContain('Cada secuencia necesita al menos un mensaje.');
    expect(last.body).toContain('id="p-pdf_navidad"');
  });

  it('crear un flujo: parte apagado y responde solo cuando se enciende', async () => {
    const { b } = await setup();
    const res = await b.post('/c/ventas/flujos/nuevo', { nombre: 'Clases de Tejido', frase: 'Quiero tejer' });
    expect(res.headers.location).toBe('/c/ventas/flujos/clases_de_tejido?aviso=flujo_creado');
    expect((await b.post('/c/ventas/flujos/nuevo', { nombre: 'clases de tejido', frase: 'otra' })).body).toContain('Ya existe un flujo');
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'crear_flujo' });

    const a = env.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Hola, quiero tejer' });
    await env.advance(5000);
    expect(a.sent).toHaveLength(0);

    const review = await submitEditor(b, { estado: 'encendido' }, 'revisar', undefined, 'clases_de_tejido');
    expect(review.body).toContain('Encendido');
    await b.post('/c/ventas/flujos/clases_de_tejido/guardar', { base: '1', json: hidden(review.body, 'json') });
    await a.simulateMessage({ contact: CLIENTA2, text: 'Quiero tejer!' });
    await env.advance(5000);
    expect(a.sent.map((m) => m.text)).toContain('¡Hola! 👋 Gracias por escribirnos.');
    // El flujo del archivo sigue funcionando igual
    expect((await b.get('/c/ventas/flujos')).body).toContain('Clases de Tejido');
  });
});

describe('flujos: archivo frente a panel al arrancar', () => {
  it('si el archivo no cambió se respeta la edición del panel; si cambió, el archivo gana', async () => {
    const { b } = await setup();
    const review = await submitEditor(b, { disparadores: 'quiero aprender' });
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });

    const file = costuraFlow();
    expect(syncFlowFromFile(env.db, null, 'ventas', 'costura', file.json, file.hash)).toMatchObject({
      row: { version: 2, source: 'panel' },
      replacedPanel: false,
    });
    const changed = { ...file.definition, triggers: ['quiero coser', 'nuevo disparador'] };
    const json = JSON.stringify(changed);
    const res = syncFlowFromFile(env.db, null, 'ventas', 'costura', json, 'hash-nuevo');
    expect(res).toMatchObject({ row: { version: 3, source: 'archivo' }, replacedPanel: true });
  });
});

describe('flujos: un flujo apagado sigue apagado aunque cambie su archivo', () => {
  it('apagado en el panel: al reiniciar con un flows/costura.json distinto, la versión nueva queda apagada', async () => {
    const { b, def } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    // Apagado en el panel, con un texto distinto al del archivo (como una versión vieja)
    await submitEditor(b, { estado: 'apagado', 'texto:bienvenida': `${def.texts.bienvenida} (viejo)` }, 'guardar', page);
    expect(JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json).enabled).toBe(false);
    // Simula que el archivo cambió desde la última vez que se importó (como al bajar una actualización)
    env.db.prepare(`UPDATE flows SET hash = 'archivo-anterior' WHERE source = 'archivo'`).run();

    await env.manager.stop('ventas');
    await env.manager.start('ventas');
    const active = getActiveFlow(env.db, null, 'costura')!;
    expect(active).toMatchObject({ version: 3, source: 'archivo' });
    expect(JSON.parse(active.definition_json).enabled).toBe(false);
    // …y el contenido nuevo del archivo sí entró (la espera de 10 min)
    expect(active.definition_json).toContain('"wait_reply_s":600');

    const a = env.adapter('ventas');
    await a.simulateMessage({ contact: CLIENTA, text: 'Hola! Quiero coser 😊' });
    await env.advance(60 * 60_000);
    expect(a.sent.filter((m) => m.chatId === `${CLIENTA.lid}@lid`)).toEqual([]);

    // Reiniciar de nuevo no crea más versiones
    await env.manager.stop('ventas');
    await env.manager.start('ventas');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(3);
  });

  it('encendido: el archivo nuevo entra encendido como siempre', () => {
    const file = costuraFlow();
    const changed = JSON.stringify({ ...file.definition, triggers: ['quiero coser', 'otro'] });
    const off = JSON.stringify({ ...JSON.parse(changed), enabled: false });
    return setup().then(() => {
      const res = syncFlowFromFile(env.db, null, 'ventas', 'costura', changed, 'h-nuevo', { json: off, hash: 'h-nuevo-off' });
      expect(res).toMatchObject({ row: { version: 2, hash: 'h-nuevo' }, keptOff: false });
    });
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
    await env.advance(60_000);
    await a.simulateMessage({ contact: CLIENTA2, text: 'no gracias' }); // Bea dice que no: se corta
    await env.advance(60 * 60_000);

    const res = await b.get('/c/ventas/embudo?periodo=todo');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('2 clientas iniciaron');
    const row = (id: string) => new RegExp(`data-paso="${id}">[\\s\\S]*?<td class="num">(\\d+)</td>`).exec(res.body)?.[1];
    expect(row('bienvenida')).toBe('2');
    expect(row('espera_respuesta')).toBe('1');
    expect(row('ahora_enviamos')).toBe('1');
    expect(res.body).toContain('dijo que no');
    expect(res.body).toContain('Secuencia principal');
    expect(res.body).not.toContain('<code>');
  });
});

describe('panel: editor en lienzo', () => {
  it('muestra los bloques unidos, con un panel lateral por bloque, y la lista sigue disponible', async () => {
    const { b } = await setup();
    const res = await b.get('/c/ventas/flujos/costura');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-lienzo');
    expect(res.body).toContain('class="lz-nodo lz-inicio');
    expect(res.body).toContain('id="cajon-inicio"');
    expect(res.body).toContain('Espera su respuesta');
    expect(res.body).toContain('Dice que no');
    expect(res.body).toContain('id="cajon-comprobante"');
    // cada puerto apunta a un bloque que existe en la página
    for (const [, destino] of res.body.matchAll(/class="lz-puerto[^"]*" data-a="([^"]+)"/g)) {
      expect(res.body).toContain(`id="${destino}"`);
    }
    // cada bloque que se abre tiene su panel
    for (const [, cajon] of res.body.matchAll(/class="lz-abrir" href="#([^"]+)"/g)) {
      expect(res.body).toContain(`id="${cajon}"`);
    }
    expect(res.body).toContain('href="/c/ventas/flujos/costura?modo=lista"');
    expect(res.body).toContain('/static/lienzo.js');
    expect(res.body).toContain('data-tema-boton');
    expect(res.body).not.toMatch(/ style="/);

    const lista = await b.get('/c/ventas/flujos/costura?modo=lista');
    expect(lista.body).not.toContain('data-lienzo');
    expect(lista.body).toContain('name="texto:bienvenida"');
    expect(lista.body).toContain('name="vista" value="lista"');
  });

  it('el mismo formulario del lienzo guarda: editar un texto y desmarcar «si dice que no, se corta»', async () => {
    const { b, def } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).toMatch(/name="sino:espera_respuesta" value="1" checked/);
    const form = editorForm(page);
    expect(form.vista).toBe('lienzo');
    delete form['sino:espera_respuesta'];
    const review = await b.post('/c/ventas/flujos/costura/revisar', {
      ...form,
      'texto:bienvenida': `${def.texts.bienvenida} (lienzo)`,
      accion: 'revisar',
    });
    expect(review.statusCode).toBe(200);
    const json = JSON.parse(hidden(review.body, 'json')) as FlowDefinition;
    const espera = json.sequences.inicio!.steps.find((s) => s.id === 'espera_respuesta') as { on_no?: unknown };
    expect(espera.on_no).toBeUndefined();
    expect(json.texts.bienvenida).toContain('(lienzo)');
    expect(review.body).toContain('name="vista" value="lienzo"');
  });

  it('la salida es un bloque fijo: siempre está, se guarda y no acepta una frase que inicia el flujo', async () => {
    const { b } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).toContain('id="lz-salir"');
    expect(page).toContain('Sin palabra de salida');
    const form = editorForm(page);
    const mala = await b.post('/c/ventas/flujos/costura/revisar', { ...form, salida: 'quiero coser', accion: 'revisar' });
    expect(mala.body).toContain('Salida del flujo: «quiero coser» también inicia el flujo');
    const ok = await b.post('/c/ventas/flujos/costura/revisar', { ...form, salida: 'salir\r\n basta \r\n', accion: 'revisar' });
    expect((JSON.parse(hidden(ok.body, 'json')) as FlowDefinition).exit_words).toEqual(['salir', 'basta']);
    expect(ok.body).toContain('Palabras de salida');
    const vacia = await b.post('/c/ventas/flujos/costura/revisar', { ...form, salida: '', 'texto:bienvenida': 'Hola', accion: 'revisar' });
    expect((JSON.parse(hidden(vacia.body, 'json')) as FlowDefinition).exit_words).toBeUndefined();
    expect((await b.get('/c/ventas/flujos/costura?modo=lista')).body).toContain('name="salida"');
  });

  it('agregar una espera nueva desde el lienzo la deja cortando con un «no»', async () => {
    const { b } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    const res = await submitEditor(b, {}, 'agregar:inicio:espera', page);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-lienzo');
    const borrador = JSON.parse(hidden(res.body, 'borrador')) as FlowDefinition;
    const nueva = borrador.sequences.inicio!.steps.at(-1) as { wait_reply_s?: number; on_timeout?: string; on_no?: { tag?: string } };
    expect(nueva).toMatchObject({ wait_reply_s: 600, on_timeout: 'continue', on_no: { tag: 'dijo que no' } });
  });

  it('«Guardar cambios» (arriba a la derecha) guarda directo, sin la página de revisión', async () => {
    const { b, def } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).toMatch(/<button type="submit" class="primario boton-chico" form="editor-flujo" name="accion" value="guardar">/);
    expect(page).toContain('id="editor-flujo"');
    expect(page).not.toContain('Revisar cambios');
    const res = await submitEditor(b, { 'texto:bienvenida': `${def.texts.bienvenida} (directo)` }, 'guardar', page);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/c/ventas/flujos/costura?aviso=flujo_guardado');
    const v2 = getActiveFlow(env.db, null, 'costura')!;
    expect(v2.version).toBe(2);
    expect((JSON.parse(v2.definition_json) as FlowDefinition).texts.bienvenida).toContain('(directo)');
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'guardar_flujo' });

    // Sin cambios: no crea versión
    const same = await submitEditor(b, {}, 'guardar', (await b.get('/c/ventas/flujos/costura?modo=lista')).body);
    expect(same.headers.location).toBe('/c/ventas/flujos/costura?aviso=sin_cambios&modo=lista');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(2);
  });

  it('al guardar directo: un error no guarda, otra versión activada a medias se avisa y las advertencias se muestran', async () => {
    const { b, def } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    const vacio = await submitEditor(b, { 'texto:bienvenida': '' }, 'guardar', page);
    expect(vacio.statusCode).toBe(422);
    expect(vacio.body).toContain('No se guardó');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(1);

    // Otra pestaña guarda primero: esta no pisa la versión nueva
    await submitEditor(b, { 'texto:bienvenida': `${def.texts.bienvenida} (otra)` }, 'guardar', page);
    const tarde = await submitEditor(b, { 'texto:bienvenida': `${def.texts.bienvenida} (tarde)` }, 'guardar', page);
    expect(tarde.statusCode).toBe(409);
    expect(tarde.body).toContain('Mientras editabas se activó otra versión (2)');
    expect(listFlowVersions(env.db, null, 'costura')).toHaveLength(2);

    // Apagar el flujo se guarda, pero avisa
    const fresh = (await b.get('/c/ventas/flujos/costura')).body;
    const apagado = await submitEditor(b, { estado: 'apagado' }, 'guardar', fresh);
    expect(apagado.statusCode).toBe(200);
    expect(apagado.body).toContain('Flujo guardado (versión 3). Ojo: El flujo quedará apagado');
  });

  it('la ventana de un bloque tiene la barra para agregar al final, sin «+» entre mensajes, y cada tipo con su clase de color', async () => {
    const { b, def } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    const ids = def.sequences.inicio!.steps.map((st) => st.id);
    const espera = ids.indexOf('espera_respuesta');
    const cajon = page.slice(page.indexOf('id="cajon-inicio-0"'), page.indexOf('</aside>', page.indexOf('id="cajon-inicio-0"')));
    expect(cajon).toContain('class="lz-agregar-barra"');
    expect(cajon).toContain(`value="agregar:inicio:texto:${espera}" formaction="/c/ventas/flujos/costura/revisar#cajon-inicio-0-fin"`);
    expect(cajon).toContain('value="agregar:inicio:pdf:');
    expect(cajon).not.toContain('class="insertar');
    expect(cajon).toContain('class="paso-editor paso-voice"');
    expect(cajon).toContain('class="paso-editor paso-image"');
    expect(page).not.toMatch(/<\/span> antes<\/span>/);

    const added = await submitEditor(b, {}, `agregar:inicio:pdf:${espera}`, page);
    const borrador = JSON.parse(hidden(added.body, 'borrador')) as FlowDefinition;
    const steps = borrador.sequences.inicio!.steps;
    expect(steps.map((st) => st.id).slice(espera - 1, espera + 2)).toEqual([ids[espera - 1], 'mensaje_1', 'espera_respuesta']);
    expect(steps[espera]).toMatchObject({ send: 'document' });
  });

  it('subir y bajar mensajes en la página: el orden llega con «pos:<id>» y se guarda con el resto', async () => {
    const { b, def } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).toContain('data-mover="arriba"');
    const ids = def.sequences.inicio!.steps.map((st) => st.id);
    expect(page).toContain(`name="pos:${ids[0]}" value="0"`);
    // Lo que hace el navegador al apretar «subir» en el segundo mensaje: intercambia las posiciones
    const res = await submitEditor(b, { [`pos:${ids[0]}`]: '1', [`pos:${ids[1]}`]: '0' }, 'guardar', page);
    expect(res.statusCode).toBe(303);
    const v2 = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    expect(v2.sequences.inicio!.steps.map((st) => st.id).slice(0, 3)).toEqual([ids[1], ids[0], ids[2]]);
    // Posiciones repetidas o incompletas no cambian nada
    const fresh = (await b.get('/c/ventas/flujos/costura')).body;
    const same = await submitEditor(b, { [`pos:${ids[0]}`]: '1', [`pos:${ids[1]}`]: '1' }, 'guardar', fresh);
    expect(same.headers.location).toContain('aviso=sin_cambios');
  });

  it('la barra de la ventana de un bloque no tiene «Espera»', async () => {
    const { b } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    const barra = page.slice(page.indexOf('class="lz-agregar-barra"'), page.indexOf('</div>', page.indexOf('class="lz-agregar-barra"')));
    expect(barra).toContain('PDF');
    expect(barra).not.toContain(':espera:');
  });

  it('sirve los scripts del lienzo y del modo oscuro sin iniciar sesión', async () => {
    env = await panelWithBot();
    for (const url of ['/static/lienzo.js', '/static/tema.js']) {
      const res = await env.app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('javascript');
    }
  });
});

/** WAV de 8 bits con un tono, para probar la conversión de audio. */
function toneWav(seconds: number): Buffer {
  const rate = 8000;
  const n = Math.round(rate * seconds);
  const buf = Buffer.alloc(44 + n);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + n, 4);
  buf.write('WAVEfmt ', 8, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) buf[44 + i] = 128 + Math.round(60 * Math.sin((2 * Math.PI * 440 * i) / rate));
  return buf;
}

describe('panel: plantillas de Meta (API oficial)', () => {
  it('sin números por la API oficial el editor no muestra plantillas', async () => {
    const { b } = await setup();
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).not.toContain('name="plantilla:');
  });

  it('en un número por la API: seguimientos y recordatorios llevan «plantilla de Meta» y se guardan en el flujo', async () => {
    const { b } = await setup();
    saveCloudCredentials(env.dataDir, 'ventas', { phoneNumberId: '123456789012345', token: 'EAAG-token-de-prueba-123456' });
    const page = (await b.get('/c/ventas/flujos/costura')).body;
    expect(page).toContain('name="plantilla:seguimiento_30"');
    expect(page).toContain('name="plantilla:recordatorio"');
    expect(page).not.toContain('name="plantilla:bienvenida"');

    const mala = await submitEditor(b, { 'plantilla:recordatorio': 'Recordatorio Aporte' }, 'revisar', page);
    expect(mala.statusCode).toBe(422);
    expect(mala.body).toContain('el nombre de la plantilla de Meta lleva solo minúsculas, números y _');

    // {{cuando}} no existe al enviar el recordatorio (solo los datos de la cuenta).
    const sinVariable = await submitEditor(b, { 'plantilla:recordatorio': 'recordatorio_aporte', 'valores:recordatorio': '{{cuando}}' }, 'revisar', page);
    expect(sinVariable.statusCode).toBe(422);
    expect(sinVariable.body).toContain('Falta la variable {{cuando}}');

    const review = await submitEditor(
      b,
      { 'plantilla:recordatorio': 'recordatorio_aporte', 'idioma:recordatorio': 'es_CL', 'valores:recordatorio': 'tu aporte\n' },
      'revisar',
      page,
    );
    expect(review.statusCode).toBe(200);
    await b.post('/c/ventas/flujos/costura/guardar', { base: '1', json: hidden(review.body, 'json') });
    const def = JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition;
    expect(def.templates).toEqual({ recordatorio: { name: 'recordatorio_aporte', language: 'es_CL', params: ['tu aporte'] } });
    expect(def.texts.recordatorio).toBe(costuraFlow().definition.texts.recordatorio);

    // Al volver, el campo muestra la plantilla; vaciar el nombre la quita.
    const again = (await b.get('/c/ventas/flujos/costura')).body;
    expect(again).toContain('value="recordatorio_aporte"');
    const quitar = await submitEditor(b, { 'plantilla:recordatorio': '' }, 'revisar', again);
    await b.post('/c/ventas/flujos/costura/guardar', { base: '2', json: hidden(quitar.body, 'json') });
    expect((JSON.parse(getActiveFlow(env.db, null, 'costura')!.definition_json) as FlowDefinition).templates).toBeUndefined();
  });
});
