import { afterEach, describe, expect, it } from 'vitest';
import { localParts } from '../../src/core/time.js';
import { getChatState } from '../../src/db/repos/chat-state.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { insertPayment } from '../../src/db/repos/payments.js';
import { listContactTags } from '../../src/db/repos/tags.js';
import { csvCell } from '../../src/panel/routes/export.js';
import { CLIENTA, CLIENTA2 } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

async function conClientas() {
  env = await panelWithBot();
  await addUser(env.db, 'anto');
  const a = env.adapter('ventas');
  await a.simulateMessage({ contact: CLIENTA, text: 'Hola! Quiero coser', pushName: 'Ana <b>' });
  await env.advance(60_000);
  await a.simulateMessage({ contact: CLIENTA2, text: 'hola, ¿de qué se trata?', pushName: 'Bea' });
  await env.advance(1000);
  const b = new Browser(env.app);
  await b.login('anto');
  const ana = findContactByPhone(env.db, 'ventas', CLIENTA.phone)!;
  const bea = findContactByPhone(env.db, 'ventas', CLIENTA2.phone)!;
  return { b, ana, bea, a };
}

describe('panel: chats', () => {
  it('lista los chats con filtros por texto, estado y paso; escapa el HTML', async () => {
    const { b } = await conClientas();
    const all = await b.get('/c/ventas/chats');
    expect(all.statusCode).toBe(200);
    expect(all.body).toContain('2 chats');
    expect(all.body).toContain('Ana &lt;b&gt;');
    expect(all.body).not.toContain('Ana <b>');

    expect((await b.get('/c/ventas/chats?q=bea')).body).toMatch(/\b1 chat\b/);
    expect((await b.get('/c/ventas/chats?q=2222')).body).toContain('Bea');
    const enFlujo = await b.get('/c/ventas/chats?estado=en_flujo');
    expect(enFlujo.body).toContain('Ana');
    expect(enFlujo.body).not.toContain('Bea');
    const paso = await b.get('/c/ventas/chats?paso=espera_respuesta');
    expect(paso.body).toMatch(/\b1 chat\b/);
    expect((await b.get('/c/ventas/chats?estado=sin_flujo')).body).toContain('Bea');
    // htmx pide la misma página; el navegador reemplaza solo #lista
    expect((await b.get('/c/ventas/chats?q=ana', { 'hx-request': 'true' })).body).toContain('id="lista"');
  });

  it('muestra la conversación con quién envió cada mensaje y el paso actual', async () => {
    const { b, ana } = await conClientas();
    const res = await b.get(`/c/ventas/chats/${ana.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Hola! Quiero coser');
    expect(res.body).toContain('Flujo ·');
    expect(res.body).toContain('Esperando su respuesta');
    expect(res.body).toMatch(/Esperando su respuesta<\/strong>\s+· Espera respuesta/);
    expect(res.body).toContain('Fin de la espera · Espera respuesta');
    expect((await b.get('/c/ventas/chats/99999')).statusCode).toBe(404);
  });

  it('pausar desde el panel detiene el bot en ese chat y reanudar lo reactiva', async () => {
    const { b, bea, a } = await conClientas();
    const paused = await b.post(`/c/ventas/chats/${bea.id}/pausar`, { minutos: '60' });
    expect(paused.statusCode).toBe(303);
    const state = getChatState(env.db, 'ventas', bea.id)!;
    expect(new Date(state.paused_until!).getTime() - env.clock.now().getTime()).toBe(60 * 60_000);
    expect(state.paused_by).toBe('panel: anto');
    expect((await b.get(`/c/ventas/chats/${bea.id}`)).body).toContain('Reactivar el bot');

    const before = a.sent.length;
    await a.simulateMessage({ contact: CLIENTA2, text: 'Quiero coser', pushName: 'Bea' });
    await env.advance(60_000);
    expect(a.sent.length).toBe(before);

    await b.post(`/c/ventas/chats/${bea.id}/reanudar`);
    await a.simulateMessage({ contact: CLIENTA2, text: 'Quiero coser', pushName: 'Bea' });
    await env.advance(60_000);
    expect(a.sent.length).toBeGreaterThan(before);
    expect(listPanelAudit(env.db, 'ventas').map((x) => x.action)).toEqual(expect.arrayContaining(['pausar', 'reanudar']));
  });

  it('una duración de pausa no ofrecida usa la de la conexión', async () => {
    const { b, bea } = await conClientas();
    await b.post(`/c/ventas/chats/${bea.id}/pausar`, { minutos: '999999' });
    const state = getChatState(env.db, 'ventas', bea.id)!;
    expect(new Date(state.paused_until!).getTime() - env.clock.now().getTime()).toBe(24 * 60 * 60_000);
  });

  it('agrega, filtra y quita etiquetas', async () => {
    const { b, bea } = await conClientas();
    await b.post(`/c/ventas/chats/${bea.id}/etiquetas`, { etiqueta: '  clienta   frecuente ' });
    expect(listContactTags(env.db, 'ventas', bea.id)).toEqual(['clienta frecuente']);
    const filtered = await b.get('/c/ventas/chats?etiqueta=clienta%20frecuente');
    expect(filtered.body).toContain('Bea');
    expect(filtered.body).not.toContain('Hola! Quiero coser');
    await b.post(`/c/ventas/chats/${bea.id}/etiquetas/quitar`, { etiqueta: 'clienta frecuente' });
    expect(listContactTags(env.db, 'ventas', bea.id)).toEqual([]);
    expect((await b.post(`/c/ventas/chats/${bea.id}/etiquetas`, { etiqueta: '   ' })).statusCode).toBe(400);
  });

  it('no deja ver ni tocar chats de una conexión ajena (aunque adivine el id)', async () => {
    const { bea } = await conClientas();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.get(`/c/ventas/chats/${bea.id}`)).statusCode).toBe(404);
    expect((await leo.post(`/c/ventas/chats/${bea.id}/pausar`, { minutos: '60' })).statusCode).toBe(404);
    expect((await leo.get(`/c/otra/chats/${bea.id}`)).statusCode).toBe(404);
    expect((await leo.get('/c/ventas/exportar?formato=csv')).statusCode).toBe(404);
    expect(getChatState(env.db, 'ventas', bea.id)).toBeUndefined();
  });
});

describe('panel: exportar', () => {
  it('CSV para Excel (BOM, ";", una fila por mensaje) respetando los filtros', async () => {
    const { b } = await conClientas();
    const res = await b.get('/c/ventas/exportar?formato=csv&q=bea');
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="chats-ventas-\d{8}\.csv"/);
    expect(res.body.startsWith('﻿fecha;nombre;telefono;')).toBe(true);
    const lines = res.body.trim().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(';Bea;56922222222;');
    expect(lines[1]).toContain('hola, ¿de qué se trata?');
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'exportar' });
  });

  it('JSON con un objeto por chat y sus mensajes', async () => {
    const { b } = await conClientas();
    const res = await b.get('/c/ventas/exportar?formato=json&estado=en_flujo');
    const data = JSON.parse(res.body) as { chats: { contacto: { nombre: string }; flujo: { paso: string }; mensajes: unknown[] }[] };
    expect(data.chats).toHaveLength(1);
    expect(data.chats[0]!.contacto.nombre).toBe('Ana <b>');
    expect(data.chats[0]!.flujo.paso).toBe('espera_respuesta');
    expect(data.chats[0]!.mensajes.length).toBeGreaterThan(5);
  });

  it('las celdas CSV escapan comillas, ";" y fórmulas', () => {
    expect(csvCell('hola; "tú"')).toBe('"hola; ""tú"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('línea\notra')).toBe('"línea\notra"');
    expect(csvCell(null)).toBe('');
  });
});

describe('panel: meta del día y avisos del resumen', () => {
  it('guardar, medir, cambiar y quitar la meta del día; otra cuenta no puede tocarla', async () => {
    const { b, ana } = await conClientas();
    expect((await b.get('/c/ventas')).body).toContain('Ponte una meta para hoy');

    const saved = await b.post('/c/ventas/meta', { tipo: 'monto', valor: '$20.000' });
    expect(saved.headers.location).toBe('/c/ventas?aviso=meta_guardada#meta');
    insertPayment(env.db, { connectionId: 'ventas', contactId: ana.id, flowRunId: null, waMessageId: 'p1', amount: 15000, status: 'valid', at: env.clock.now() });
    const page = await b.get('/c/ventas?periodo=30'); // la meta mide hoy, aunque se mire otro período
    expect(page.body).toContain('<strong>$20.000 vendidos</strong>');
    expect(page.body).toContain('<strong>Llevas $15.000</strong> (75 %)');
    expect(page.body).toContain('faltan $5.000');
    expect(page.body).toContain('aria-valuenow="75"');

    await b.post('/c/ventas/meta', { tipo: 'ventas', valor: '1' });
    expect((await b.get('/c/ventas')).body).toContain('Meta cumplida');
    await b.post('/c/ventas/meta', { tipo: 'roas', valor: '2,5' });
    expect((await b.get('/c/ventas')).body).toContain('<strong>ROAS 2,5</strong>');
    expect((await b.get('/c/ventas')).body).toContain('se mide con lo que gastas en Meta Ads');

    expect((await b.post('/c/ventas/meta', { tipo: 'monto', valor: 'mucho' })).headers.location).toBe('/c/ventas?aviso=meta_invalida#meta');
    expect((await b.post('/c/ventas/meta', { tipo: 'otra', valor: '5' })).headers.location).toBe('/c/ventas?aviso=meta_invalida#meta');
    expect((await b.get('/c/ventas')).body).toContain('<strong>ROAS 2,5</strong>');

    expect((await b.post('/c/ventas/meta/quitar')).headers.location).toBe('/c/ventas?aviso=meta_quitada');
    expect((await b.get('/c/ventas')).body).toContain('Ponte una meta para hoy');
    expect(listPanelAudit(env.db, 'ventas').map((a) => a.action)).toEqual(expect.arrayContaining(['meta_del_dia', 'meta_quitada']));

    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.post('/c/ventas/meta', { tipo: 'ventas', valor: '3' })).statusCode).toBe(404);
  });

  it('avisa arriba del resumen cuando un número de la cuenta se desconecta', async () => {
    const { b } = await conClientas();
    expect((await b.get('/c/ventas')).body).not.toContain('está desconectado');
    await env.adapter('otra').simulateStatus('logged_out');
    const page = await b.get('/c/ventas');
    expect(page.body).toContain('«otra» está desconectado: el bot no responde a nadie en ese número.');
    expect(page.body).toContain('<a href="/c/otra/numero">Conectar</a>');
  });
});

describe('panel: conexión y QR', () => {
  it('muestra el estado en vivo y el QR cuando WhatsApp lo pide', async () => {
    const { b, a } = await conClientas();
    const home = await b.get('/');
    expect(home.body).toContain('Ventas costura');
    const page = await b.get('/c/ventas/numero');
    expect(page.body).toContain('Conectada');
    expect(page.body).toContain('hx-trigger="every 3s"');

    await a.simulateQr('2@prueba-de-qr,abc,def');
    const qr = await b.get('/c/ventas/estado', { 'hx-request': 'true' });
    expect(qr.body).toContain('Esperando QR');
    expect(qr.body).toContain('<svg');
    env.clock.advance(61_000);
    expect((await b.get('/c/ventas/estado')).body).not.toContain('<svg');

    await a.simulateStatus('open');
    expect((await b.get('/c/ventas/estado')).body).toContain('Conectada');
  });

  it('el resumen de ventas cuenta llegadas y compras del período, por hora y por flujo', async () => {
    const { b, ana } = await conClientas();
    const run = env.db.prepare('SELECT id FROM flow_runs WHERE contact_id = ?').get(ana.id) as { id: number };
    const pay = (amount: number, at: Date, flowRunId: number | null) => {
      insertPayment(env.db, { connectionId: 'ventas', contactId: ana.id, flowRunId, waMessageId: `m${amount}`, amount, status: 'valid', at });
    };
    pay(15000, env.clock.now(), run.id);
    pay(5000, new Date(env.clock.now().getTime() - 2 * 86_400_000), null); // hace dos días, sin flujo

    const hoy = await b.get('/c/ventas');
    expect(hoy.body).toContain('Resumen de ventas');
    expect(hoy.body).toContain('aria-current="page">Hoy');
    // Solo cuenta a quienes entraron al flujo: Bea escribió fuera del flujo y no suma.
    expect(hoy.body).toMatch(/Llegaron<\/span><strong>1<\/strong>/);
    expect(hoy.body).toMatch(/Compraron<\/span><strong>1<\/strong>/);
    expect(hoy.body).toContain('class="monto">$15.000<');
    expect(hoy.body).toContain('1 de 1 clienta · 100 % conv.');
    expect(hoy.body).toContain('Ritmo de ventas por hora');
    const hora = localParts(env.clock.now(), 'America/Santiago').hour;
    const hh = String(hora).padStart(2, '0');
    expect(hoy.body).toContain(`Mejor hora: ${hh}:00`);
    expect(hoy.body).toContain(`aria-label="${hh}:00 a ${String((hora + 1) % 24).padStart(2, '0')}:00: 1 llegó · 1 compró · $15.000"`);
    expect(hoy.body).toMatch(/href="\/c\/ventas\/flujos\/costura">costura<\/a>/);
    expect(hoy.body).not.toContain('Necesitan atención'); // lo operativo quedó en Chats

    const semana = await b.get('/c/ventas?periodo=7');
    expect(semana.body).toContain('Ritmo de ventas por día');
    expect(semana.body).toContain('class="monto">$20.000<');
    expect(semana.body).toContain('Ticket promedio</span><strong>$10.000<');
    expect(semana.body).toContain('Sin flujo');
    expect((await b.get('/c/ventas?periodo=30')).body).toContain('aria-current="page">30 días');

    const ayer = await b.get('/c/ventas?periodo=ayer');
    expect(ayer.body).toContain('Nadie llegó ni compró en este período.');
    expect(ayer.body).toContain('Ningún flujo tuvo llegadas ni compras');

    const malo = await b.get('/c/ventas?periodo=rango&desde=2026-13-01&hasta=x');
    expect(malo.body).toContain('Elige una fecha de inicio y una de fin.');
    const desde = new Date(env.clock.now().getTime() - 3 * 86_400_000).toISOString().slice(0, 10);
    const rango = await b.get(`/c/ventas?periodo=rango&desde=${desde}&hasta=2099-01-01`);
    expect(rango.body).toContain('class="monto">$20.000<');
    expect(rango.body).toContain('value="2099-01-01"'.replace('2099-01-01', env.clock.now().toISOString().slice(0, 10)));
    expect(malo.body).toMatch(/<details class="rango" open>/);
  });
});

describe('panel: responder desde el chat', () => {
  it('por QR: el mensaje sale por WhatsApp, queda como «Escrito por ti» y en el registro; el bot se pausa si queda marcado', async () => {
    const { b, ana, a } = await conClientas();
    const pagina = (await b.get(`/c/ventas/chats/${ana.id}`)).body;
    expect(pagina).toContain(`action="/c/ventas/chats/${ana.id}/responder"`);
    expect(pagina).toMatch(/name="pausar" value="1" checked> Al enviar, pausar el bot 24 h/);

    const res = await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: '  Hola Ana, te escribo yo 😊\r\nCualquier duda me dices  ' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`/c/ventas/chats/${ana.id}?aviso=respuesta_enviada#responder`);
    expect(a.sent.at(-1)).toMatchObject({ chatId: `${CLIENTA.lid}@lid`, kind: 'text', text: 'Hola Ana, te escribo yo 😊\nCualquier duda me dices' });
    const despues = (await b.get(`/c/ventas/chats/${ana.id}`)).body;
    expect(despues).toContain('Escrito por ti');
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'responder_chat' });
    expect(listPanelAudit(env.db, 'ventas').at(-1)!.detail_json).not.toContain('Hola Ana');
    expect(getChatState(env.db, 'ventas', ana.id)?.paused_until ?? null).toBeNull(); // se desmarcó

    const conPausa = await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: 'Sigo yo', pausar: '1' });
    expect(conPausa.headers.location).toBe(`/c/ventas/chats/${ana.id}?aviso=respuesta_enviada_pausa#responder`);
    const hasta = getChatState(env.db, 'ventas', ana.id)!;
    expect(hasta.paused_by).toBe('panel: anto');
    expect(new Date(hasta.paused_until!).getTime() - env.clock.now().getTime()).toBe(24 * 60 * 60_000);
    // Una pausa que ya había no se acorta ni se alarga al volver a escribir.
    await env.advance(60_000);
    await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: 'Otra', pausar: '1' });
    expect(getChatState(env.db, 'ventas', ana.id)!.paused_until).toBe(hasta.paused_until);
  });

  it('un mensaje vacío no se envía; si WhatsApp falla se muestra el motivo y no se pierde lo escrito', async () => {
    const { b, ana, a } = await conClientas();
    const antes = a.sent.length;
    expect((await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: '   ' })).statusCode).toBe(400);
    a.failNextSends = 1;
    const fallo = await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: 'Hola <b>Ana</b>' });
    expect(fallo.statusCode).toBe(422);
    expect(fallo.body).toContain('WhatsApp no aceptó el mensaje: envío falso fallido');
    expect(fallo.body).toContain('Hola &lt;b&gt;Ana&lt;/b&gt;</textarea>');
    expect(a.sent.length).toBe(antes);
  });

  it('API oficial: dentro de 24 h dice hasta cuándo; después solo deja enviar una plantilla', async () => {
    const { b, ana, a } = await conClientas();
    a.official = true;
    expect((await b.get(`/c/ventas/chats/${ana.id}`)).body).toContain('Puedes escribirle libremente hasta el');

    await env.advance(25 * 60 * 60_000);
    const pagina = (await b.get(`/c/ventas/chats/${ana.id}`)).body;
    expect(pagina).toContain('Pasaron más de 24 horas desde su último mensaje');
    expect(pagina).toContain('name="plantilla"');
    expect(pagina).not.toContain('name="texto"');

    const texto = await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: 'hola' });
    expect(texto.statusCode).toBe(422);
    expect(texto.body).toContain('solo se le puede escribir con una plantilla');
    expect((await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'plantilla', plantilla: 'Mal Nombre' })).statusCode).toBe(400);

    const ok = await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'plantilla', plantilla: 'retomar_conversacion', idioma: 'es_CL', valores: 'Ana\n' });
    expect(ok.statusCode).toBe(303);
    expect(a.sent.at(-1)).toMatchObject({ kind: 'template', template: { name: 'retomar_conversacion', language: 'es_CL', params: ['Ana'] } });
    expect((await b.get(`/c/ventas/chats/${ana.id}`)).body).toContain('📋 Plantilla «retomar_conversacion»: Ana');
  });

  it('sin acceso al número no se puede responder; con el número desconectado no se ofrece', async () => {
    const { b, ana } = await conClientas();
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: 'hola' })).statusCode).toBe(404);
    await env.adapter('ventas').stop();
    const pagina = (await b.get(`/c/ventas/chats/${ana.id}`)).body;
    expect(pagina).toContain('el número tiene que estar conectado');
    expect((await b.post(`/c/ventas/chats/${ana.id}/responder`, { tipo: 'texto', texto: 'hola' })).statusCode).toBe(422);
  });
});
