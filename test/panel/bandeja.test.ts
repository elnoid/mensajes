import { existsSync } from 'node:fs';
import { activeFlowsForConnection, addFlowTarget, flowOwnerOf, upsertFlowVersion } from '../../src/db/repos/flows.js';
import { salesToLabel } from '../../src/db/repos/events.js';
import { afterEach, describe, expect, it } from 'vitest';
import { getChatState, setChatNote, setPause } from '../../src/db/repos/chat-state.js';
import { findContactByPhone, upsertContact } from '../../src/db/repos/contacts.js';
import { listMessages, setMessageStatus } from '../../src/db/repos/messages.js';
import { insertPayment, listPayments } from '../../src/db/repos/payments.js';
import { lastRun } from '../../src/db/repos/runs.js';
import { listContactTags } from '../../src/db/repos/tags.js';
import { listInbox, type Vista } from '../../src/panel/inbox.js';
import { CLIENTA, CLIENTA2 } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const HORA = 60 * 60_000;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('imagen de prueba')]);
const persona = (n: number) => ({ lid: `7000000000000${n}`, phone: `5693333333${n}` });

async function panel() {
  env = await panelWithBot();
  await addUser(env.db, 'anto');
  const b = new Browser(env.app);
  await b.login('anto');
  return { b, a: env.adapter('ventas') };
}
const contacto = (c: { phone: string }) => findContactByPhone(env.db, 'ventas', c.phone)!;
const bandeja = (vista: Vista) =>
  listInbox(env.db, 'ventas', {}, env.clock.now(), { vista, limit: 50, official: (id) => env.live.official(id) });
const nombres = (vista: Vista) => bandeja(vista).rows.map((r) => r.name);

/** Clienta que ya recibió el material y a la que se le pidió el aporte. */
async function hastaElAporte(c = CLIENTA, name = 'Ana') {
  const a = env.adapter('ventas');
  await a.simulateMessage({ contact: c, text: 'Quiero coser', pushName: name });
  await env.advance(60_000);
  await a.simulateMessage({ contact: c, text: 'sí', pushName: name });
  await env.advance(5 * 60_000);
  expect(lastRun(env.db, 'ventas', contacto(c).id)?.status).toBe('waiting_payment');
}

describe('bandeja: «Te esperan» por urgencia', () => {
  it('por QR ordena por quien lleva más tiempo esperando, contando desde su primer mensaje sin responder', async () => {
    const { b, a } = await panel();
    for (const n of [1, 2, 3]) {
      await a.simulateMessage({ contact: persona(n), text: 'hola', pushName: `P${n}` });
      setPause(env.db, 'ventas', contacto(persona(n)).id, new Date(env.clock.now().getTime() + 100 * HORA), 'test', env.clock.now());
      await env.advance(HORA);
    }
    // Insistir no la manda al final: sigue contando su primer mensaje.
    await a.simulateMessage({ contact: persona(1), text: '¿hola?', pushName: 'P1' });
    expect(nombres('esperan')).toEqual(['P1', 'P2', 'P3']);
    const html = (await b.get('/c/ventas/chats?vista=esperan')).body;
    expect(html).toMatch(/Te esperan <span class="n">3<\/span>/);
    expect(html).toContain('primero quien lleva más esperando');
    expect(html).not.toContain('Por vencer');
    expect(html.indexOf('>P1<')).toBeLessThan(html.indexOf('>P2<'));
    expect((await b.get('/')).body + (await b.get('/c/ventas/chats')).body).toContain('Te esperan');
  });

  it('por la API oficial van primero las ventanas que cierran pronto, y las cerradas dicen «solo con plantilla»', async () => {
    const { b, a } = await panel();
    a.official = true;
    const lejos = new Date(env.clock.now().getTime() + 100 * HORA);
    const llega = async (n: number) => {
      await a.simulateMessage({ contact: persona(n), text: 'hola', pushName: `P${n}` });
      setPause(env.db, 'ventas', contacto(persona(n)).id, lejos, 'test', env.clock.now());
    };
    await llega(1); // cerrada
    await env.advance(5 * HORA);
    await llega(2); // vence en 2 h
    await env.advance(HORA);
    await llega(3); // vence en 3 h
    await env.advance(16 * HORA);
    await llega(4); // abierta de sobra
    await env.advance(5 * HORA);
    expect(nombres('esperan')).toEqual(['P2', 'P3', 'P1', 'P4']);
    expect(nombres('vencer')).toEqual(['P2', 'P3']);
    const html = (await b.get('/c/ventas/chats?vista=esperan')).body;
    expect(html).toMatch(/Por vencer <span class="n">2<\/span>/);
    expect(html).toContain('Ventana vence en 2 h');
    expect(html).toContain('solo con plantilla');
    expect(html).toContain('primero los que vencen pronto');
  });

  it('sale de la lista al responderle o al marcar «No requiere respuesta», y vuelve si escribe de nuevo', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA, text: 'hola', pushName: 'Ana' });
    const id = contacto(CLIENTA).id;
    setPause(env.db, 'ventas', id, new Date(env.clock.now().getTime() + 50 * HORA), 'test', env.clock.now());
    expect(nombres('esperan')).toEqual(['Ana']);
    await env.advance(1000);
    expect((await b.get(`/c/ventas/chats/${id}`)).body).toContain('No requiere respuesta');
    const listo = await b.post(`/c/ventas/chats/${id}/listo`, { lista: 'vista=esperan&q=an&malo=1' });
    expect(listo.headers.location).toBe(`/c/ventas/chats/${id}?aviso=sin_pendiente&q=an&vista=esperan`);
    expect(nombres('esperan')).toEqual([]);

    await env.advance(1000);
    await a.simulateMessage({ contact: CLIENTA, text: 'otra cosa', pushName: 'Ana' });
    expect(nombres('esperan')).toEqual(['Ana']);
    await env.advance(1000);
    await b.post(`/c/ventas/chats/${id}/responder`, { tipo: 'texto', texto: 'dime' });
    expect(nombres('esperan')).toEqual([]);
  });

  it('quien conversa con el bot no espera; un comprobante dudoso sí', async () => {
    const { a } = await panel();
    await hastaElAporte();
    expect(nombres('bot')).toEqual(['Ana']);
    expect(nombres('esperan')).toEqual([]);
    env.ai.receipts.next.push({ status: 'doubtful', amount: 2000, reason: 'el RUT no coincide' });
    await a.simulateMessage({ contact: CLIENTA, type: 'image', mimetype: 'image/png', media: PNG, pushName: 'Ana' });
    expect(nombres('esperan')).toEqual(['Ana']);
    expect(nombres('bot')).toEqual([]);
  });

  it('cuenta los mensajes nuevos y abrir el chat los deja leídos', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA2, text: 'hola', pushName: 'Bea' });
    await a.simulateMessage({ contact: CLIENTA2, text: '¿están?', pushName: 'Bea' });
    expect(bandeja('todos').rows[0]!.unread).toBe(2);
    expect((await b.get('/c/ventas/chats')).body).toContain('title="Mensajes nuevos">2<');
    expect((await b.get(`/c/ventas/chats/${contacto(CLIENTA2).id}`)).body).not.toContain('Mensajes nuevos');
    expect(bandeja('todos').rows[0]!.unread).toBe(0);
  });

  it('busca también en lo que se dijo; un número ajeno no se ve', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA2, text: '¿Despachan a Valdivia?', pushName: 'Bea' });
    expect((await b.get('/c/ventas/chats?q=valdivia')).body).toContain('Bea');
    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    const id = contacto(CLIENTA2).id;
    for (const ruta of ['comprobante', 'reenviar', 'listo', 'nota', 'rapidas', 'rapidas/borrar', 'envios/cancelar']) {
      expect((await leo.post(`/c/ventas/chats/${id}/${ruta}`)).statusCode).toBe(404);
      expect((await b.post(`/c/ventas/chats/${id}/${ruta}`, {}, { csrf: false })).statusCode).toBe(403);
    }
  });
});

describe('bandeja: archivos', () => {
  it('muestra la imagen recibida, y solo desde su propio chat', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA2, type: 'image', mimetype: 'image/png', media: PNG, pushName: 'Bea' });
    await a.simulateMessage({ contact: CLIENTA, text: 'hola', pushName: 'Ana' });
    const bea = contacto(CLIENTA2);
    const m = listMessages(env.db, 'ventas', bea.id).find((x) => x.type === 'image')!;
    const url = `/c/ventas/chats/${bea.id}/archivo/${m.id}`;
    expect((await b.get(`/c/ventas/chats/${bea.id}`)).body).toContain(`<img src="${url}"`);
    const res = await b.get(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('private, max-age=600');
    expect(res.rawPayload.equals(PNG)).toBe(true);
    const parte = await b.get(url, { range: 'bytes=0-3' });
    expect(parte.statusCode).toBe(206);
    expect(parte.headers['content-range']).toBe(`bytes 0-3/${PNG.length}`);
    expect(parte.rawPayload.length).toBe(4);
    expect((await b.get(url, { range: `bytes=${PNG.length}-` })).statusCode).toBe(416);

    expect((await b.get(`/c/ventas/chats/${contacto(CLIENTA).id}/archivo/${m.id}`)).statusCode).toBe(404);
    expect((await new Browser(env.app).get(url)).statusCode).not.toBe(200);
    // Una ruta que no es de las carpetas del número no se sirve.
    env.db.prepare('UPDATE messages SET media_path = ? WHERE id = ?').run('/etc/passwd', m.id);
    expect((await b.get(url)).statusCode).toBe(404);
  });

  it('lo que no es imagen, audio ni video se descarga, no se abre en el panel', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({
      contact: CLIENTA2, type: 'document', mimetype: 'text/html', fileName: 'x.html', media: Buffer.from('<script>1</script>'), pushName: 'Bea',
    });
    const m = listMessages(env.db, 'ventas', contacto(CLIENTA2).id).find((x) => x.type === 'document')!;
    const res = await b.get(`/c/ventas/chats/${contacto(CLIENTA2).id}/archivo/${m.id}`);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toBe("attachment; filename*=UTF-8''x.html");
  });

  it('adjunta una imagen con texto y un PDF; rechaza lo demás sin perder lo escrito', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA2, text: 'hola', pushName: 'Bea' });
    const url = `/c/ventas/chats/${contacto(CLIENTA2).id}`;
    const foto = await b.postFiles(`${url}/responder`, { tipo: 'texto', texto: 'Mira', pausar: '1' }, { archivo: { filename: 'f.png', data: PNG } });
    expect(foto.headers.location).toBe(`${url}?aviso=respuesta_enviada_pausa#responder`);
    expect(a.sent.at(-1)).toMatchObject({ kind: 'image', text: 'Mira' });
    const m = listMessages(env.db, 'ventas', contacto(CLIENTA2).id).at(-1)!;
    expect(existsSync(m.media_path!)).toBe(true);
    expect((await b.get(`${url}/archivo/${m.id}`)).rawPayload.equals(PNG)).toBe(true);

    await b.postFiles(`${url}/responder`, { tipo: 'texto', texto: 'Ahí va' }, { archivo: { filename: 'Mi guía.pdf', data: Buffer.concat([Buffer.from('%PDF-1.4 x'), Buffer.alloc(2 * 1024 * 1024)]) } });
    expect(a.sent.slice(-2)).toMatchObject([{ kind: 'document', fileName: 'Mi guía.pdf' }, { kind: 'text', text: 'Ahí va' }]);

    const malo = await b.postFiles(`${url}/responder`, { tipo: 'texto', texto: 'no me pierdas' }, { archivo: { filename: 'x.exe', data: Buffer.from('MZ') } });
    expect(malo.statusCode).toBe(400);
    expect(malo.body).toContain('no me pierdas</textarea>');
    expect(malo.body).toContain('Solo se pueden enviar imágenes');
  });

  it('una nota de voz grabada en el navegador sale como OGG Opus', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA2, text: 'hola', pushName: 'Bea' });
    const wav = Buffer.alloc(44 + 8000, 128);
    wav.write('RIFF', 0, 'latin1'); wav.writeUInt32LE(36 + 8000, 4); wav.write('WAVEfmt ', 8, 'latin1');
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36, 'latin1'); wav.writeUInt32LE(8000, 40);
    const url = `/c/ventas/chats/${contacto(CLIENTA2).id}`;
    const res = await b.postFiles(`${url}/responder`, { tipo: 'texto', texto: '' }, { archivo: { filename: 'nota.wav', data: wav } });
    expect(res.statusCode).toBe(303);
    expect(a.sent.at(-1)).toMatchObject({ kind: 'voice' });
    const m = listMessages(env.db, 'ventas', contacto(CLIENTA2).id).at(-1)!;
    expect((await b.get(`${url}/archivo/${m.id}`)).headers['content-type']).toBe('audio/ogg');
  });
});

describe('bandeja: aprobar un comprobante a mano', () => {
  /** Ventas anotadas para avisar que hay que ponerles «Pagado». */
  const porEtiquetar = () => salesToLabel(env.db, ['ventas'], new Date(0)).length;

  it('el dudoso pasa a válido, sigue la secuencia de «pagó» y no se repite', async () => {
    const { b, a } = await panel();
    await hastaElAporte();
    const ana = contacto(CLIENTA);
    env.ai.receipts.next.push({ status: 'doubtful', amount: 2000, reason: 'el RUT no coincide' });
    await a.simulateMessage({ contact: CLIENTA, type: 'image', mimetype: 'image/png', media: PNG, pushName: 'Ana' });
    const m = listMessages(env.db, 'ventas', ana.id).find((x) => x.type === 'image' && x.direction === 'in')!;
    const url = `/c/ventas/chats/${ana.id}`;
    const pagina = (await b.get(url)).body;
    expect(pagina).toContain('Comprobante dudoso');
    expect(pagina).toContain('Pedir otro');
    // Aunque el bot esté en pausa en este chat: aprobar lo reactiva.
    setPause(env.db, 'ventas', ana.id, new Date(env.clock.now().getTime() + HORA), 'test', env.clock.now());

    expect((await b.post(`${url}/comprobante`, { mensaje: String(m.id), monto: 'abc' })).statusCode).toBe(400);
    const antes = a.sent.length;
    const ok = await b.post(`${url}/comprobante`, { mensaje: String(m.id), monto: '$5.000' });
    expect(ok.headers.location).toContain('aviso=aporte_aprobado');
    await env.advance(10 * 60_000);
    expect(a.sent.length).toBeGreaterThan(antes);
    expect(listPayments(env.db, 'ventas', ana.id)).toMatchObject([{ status: 'valid', amount: 5000, reason: 'aprobado a mano por anto' }]);
    expect(lastRun(env.db, 'ventas', ana.id)?.status).toBe('paid');
    const tags = listContactTags(env.db, 'ventas', ana.id);
    expect(tags).toContain('pagado');
    expect(tags).not.toContain('revisar');

    const enviados = a.sent.length;
    expect((await b.post(`${url}/comprobante`, { mensaje: String(m.id), monto: '5000' })).statusCode).toBe(422);
    await env.advance(10 * 60_000);
    expect(a.sent.length).toBe(enviados);
    expect(listPayments(env.db, 'ventas', ana.id)).toHaveLength(1);
    expect(porEtiquetar()).toBe(1);
  });

  it('una imagen que llegó con el bot en pausa también se puede aprobar', async () => {
    const { b, a } = await panel();
    await hastaElAporte();
    const ana = contacto(CLIENTA);
    setPause(env.db, 'ventas', ana.id, new Date(env.clock.now().getTime() + 48 * HORA), 'test', env.clock.now());
    await env.advance(26 * HORA); // el seguimiento descartado por la pausa no debe impedirlo
    await a.simulateMessage({ contact: CLIENTA, type: 'image', mimetype: 'image/png', media: PNG, pushName: 'Ana' });
    const m = listMessages(env.db, 'ventas', ana.id).at(-1)!;
    expect((await b.get(`/c/ventas/chats/${ana.id}`)).body).toContain('¿Es un comprobante?');
    await b.post(`/c/ventas/chats/${ana.id}/comprobante`, { mensaje: String(m.id), monto: '' });
    await env.advance(10 * 60_000);
    expect(lastRun(env.db, 'ventas', ana.id)?.status).toBe('paid');
  });

  it('por la API con la ventana cerrada no aprueba a medias: explica qué hacer', async () => {
    const { b, a } = await panel();
    await hastaElAporte();
    a.official = true;
    const ana = contacto(CLIENTA);
    env.ai.receipts.next.push({ status: 'doubtful', amount: 2000, reason: 'el RUT no coincide' });
    await a.simulateMessage({ contact: CLIENTA, type: 'image', mimetype: 'image/png', media: PNG, pushName: 'Ana' });
    const m = listMessages(env.db, 'ventas', ana.id).at(-1)!;
    await env.advance(25 * HORA);
    const antes = a.sent.length;
    const res = await b.post(`/c/ventas/chats/${ana.id}/comprobante`, { mensaje: String(m.id), monto: '5000' });
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain('Escríbele con una plantilla');
    expect(listPayments(env.db, 'ventas', ana.id)[0]!.status).toBe('doubtful');
    expect(a.sent.length).toBe(antes);
    // Cuando vuelve a escribir se puede aprobar y recibe todo.
    await a.simulateMessage({ contact: CLIENTA, text: 'hola', pushName: 'Ana' });
    await b.post(`/c/ventas/chats/${ana.id}/comprobante`, { mensaje: String(m.id), monto: '5000' });
    await env.advance(10 * 60_000);
    expect(lastRun(env.db, 'ventas', ana.id)?.status).toBe('paid');
  });

  it('sin flujo queda registrado como venta, sin enviar nada', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA2, type: 'image', mimetype: 'image/png', media: PNG, pushName: 'Bea' });
    const bea = contacto(CLIENTA2);
    const m = listMessages(env.db, 'ventas', bea.id)[0]!;
    insertPayment(env.db, { connectionId: 'ventas', contactId: bea.id, flowRunId: null, waMessageId: m.wa_message_id, amount: null, status: 'doubtful', at: env.clock.now() });
    const antes = a.sent.length;
    const res = await b.post(`/c/ventas/chats/${bea.id}/comprobante`, { mensaje: String(m.id), monto: '4000' });
    expect(res.headers.location).toContain('aviso=aporte_registrado');
    expect(a.sent.length).toBe(antes);
    expect(listPayments(env.db, 'ventas', bea.id)[0]).toMatchObject({ status: 'valid', amount: 4000 });
    expect(porEtiquetar()).toBe(1);
  });
});

describe('bandeja: escribir y ordenar', () => {
  it('respuestas rápidas: las del flujo, las propias y reenviar los PDF', async () => {
    const { b, a } = await panel();
    await hastaElAporte();
    const url = `/c/ventas/chats/${contacto(CLIENTA).id}`;
    const pagina = (await b.get(url)).body;
    expect(pagina).toContain('Pedir comprobante');
    expect(pagina).toContain('Datos de transferencia');
    await b.post(`${url}/rapidas`, { titulo: 'Saludo', texto: 'Hola {{nombre}}, ¿cómo estás?' });
    const con = (await b.get(url)).body;
    const key = /rapida=(\d+)#responder/.exec(con)![1]!;
    expect((await b.get(`${url}?rapida=${key}`)).body).toContain('Hola Ana, ¿cómo estás?</textarea>');
    await b.post(`${url}/rapidas/borrar`, { id: key });
    expect((await b.get(url)).body).not.toContain('Saludo');

    const pdfs = new Set(a.sent.filter((s) => s.kind === 'document').map((s) => s.file)).size;
    expect(pdfs).toBeGreaterThan(0);
    const antes = a.sent.length;
    expect((await b.post(`${url}/reenviar`)).statusCode).toBe(303);
    expect(a.sent.slice(antes).map((s) => s.kind)).toEqual(Array(pdfs).fill('document'));
  });

  it('guarda la nota privada, y al unir contactos no se pierde', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA, text: 'hola', pushName: 'Ana' });
    const id = contacto(CLIENTA).id;
    await b.post(`/c/ventas/chats/${id}/nota`, { nota: 'Prefiere <audio>' });
    expect(getChatState(env.db, 'ventas', id)?.note).toBe('Prefiere <audio>');
    expect((await b.get(`/c/ventas/chats/${id}`)).body).toContain('Prefiere &lt;audio&gt;</textarea>');
    // WhatsApp junta después el mismo contacto visto por LID y por teléfono.
    const c = { phone: '56944444444', lid: '80000000000001' };
    const porTelefono = upsertContact(env.db, 'ventas', { phone: c.phone });
    const porLid = upsertContact(env.db, 'ventas', { lid: c.lid });
    for (const x of [porTelefono, porLid]) setChatNote(env.db, 'ventas', x.id, `nota ${x.id}`, env.clock.now());
    const junto = upsertContact(env.db, 'ventas', c);
    const nota = getChatState(env.db, 'ventas', junto.id)?.note ?? '';
    expect(nota).toContain(`nota ${porTelefono.id}`);
    expect(nota).toContain(`nota ${porLid.id}`);
  });

  it('cancela un seguimiento, pero no un paso ni una espera', async () => {
    const { b } = await panel();
    await hastaElAporte();
    const id = contacto(CLIENTA).id;
    const job = env.db.prepare(`SELECT id, kind FROM scheduled_jobs WHERE contact_id = ? AND status = 'pending'`).get(id) as { id: number; kind: string };
    expect(job.kind).toBe('followup');
    expect((await b.get(`/c/ventas/chats/${id}`)).body).toContain('Cancelar este envío');
    const url = `/c/ventas/chats/${id}/envios/cancelar`;
    expect((await b.post(url, { envio: String(job.id) })).headers.location).toContain('envio_cancelado');
    expect((await b.post(url, { envio: String(job.id) })).headers.location).toContain('envio_no_cancelado');
  });

  it('muestra si el mensaje se entregó, se leyó o falló, sin retroceder', async () => {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA2, text: 'hola', pushName: 'Bea' });
    const url = `/c/ventas/chats/${contacto(CLIENTA2).id}`;
    await b.post(`${url}/responder`, { tipo: 'texto', texto: 'hola!' });
    const id = a.sent.at(-1)!.id;
    await a.simulateDelivery(id, 'read');
    await a.simulateDelivery(id, 'delivered');
    expect((await b.get(url)).body).toMatch(/· Leído/);
    await b.post(`${url}/responder`, { tipo: 'texto', texto: 'otra' });
    setMessageStatus(env.db, 'ventas', a.sent.at(-1)!.id, 'failed', 'sin WhatsApp');
    expect((await b.get(url)).body).toContain('No se entregó: sin WhatsApp');
  });
});

describe('iniciar un flujo a mano', () => {
  const eventos = (id: number) =>
    env.db.prepare(`SELECT detail_json FROM flow_events WHERE connection_id = 'ventas' AND contact_id = ? AND event = 'run_started'`).all(id) as { detail_json: string }[];

  /** Clienta que escribió sin la frase de inicio. */
  async function fueraDelFlujo() {
    const { b, a } = await panel();
    await a.simulateMessage({ contact: CLIENTA, text: 'hola, vi un anuncio', pushName: 'Ana' });
    await env.advance(60_000);
    const id = contacto(CLIENTA).id;
    return { b, a, id, url: `/c/ventas/chats/${id}` };
  }

  it('aparece si no va en ningún flujo, lo inicia, reactiva el bot y ya no se ofrece', async () => {
    const { b, a, id, url } = await fueraDelFlujo();
    expect(lastRun(env.db, 'ventas', id)).toBeUndefined();
    setPause(env.db, 'ventas', id, new Date(env.clock.now().getTime() + HORA), 'test', env.clock.now());
    expect((await b.get(url)).body).toContain('Iniciar «Costura»');
    const antes = a.sent.length;
    expect((await b.post(`${url}/flujo`, { flujo: 'costura' })).headers.location).toContain('flujo_iniciado');
    await env.advance(60_000);
    expect(a.sent.length).toBeGreaterThan(antes);
    expect(lastRun(env.db, 'ventas', id)?.status).toBe('waiting_reply');
    expect(getChatState(env.db, 'ventas', id)?.paused_until ?? null).toBeNull();
    expect(nombres('esperan')).toEqual([]);
    expect(JSON.parse(eventos(id)[0]!.detail_json)).toEqual({ manual: 'anto' });
    expect((await b.get(url)).body).not.toContain('/flujo"');
    // Un segundo clic no lo reinicia.
    const otra = await b.post(`${url}/flujo`, { flujo: 'costura' });
    expect(otra.statusCode).toBe(422);
    expect(otra.body).toContain('Ya va en un flujo');
    expect(eventos(id)).toHaveLength(1);
  });

  it('con varios flujos deja elegir; los apagados no se ofrecen ni se inician', async () => {
    const { b, id, url } = await fueraDelFlujo();
    const base = JSON.parse(activeFlowsForConnection(env.db, 'ventas')[0]!.definition_json) as Record<string, unknown>;
    const owner = flowOwnerOf(env.db, 'ventas');
    for (const [name, enabled] of [['tejido', true], ['bordado', false]] as const) {
      upsertFlowVersion(env.db, owner, name, JSON.stringify({ ...base, name, triggers: [`quiero ${name}`], enabled }), name);
      addFlowTarget(env.db, owner, name, 'ventas');
    }
    env.live.reloadFlows('ventas');
    const html = (await b.get(url)).body;
    expect(html).toContain('<option value="costura">Costura</option>');
    expect(html).toContain('<option value="tejido">Tejido</option>');
    expect(html).not.toContain('bordado');
    for (const flujo of ['bordado', 'no-existe', '']) expect((await b.post(`${url}/flujo`, { flujo })).statusCode).toBe(422);
    expect(lastRun(env.db, 'ventas', id)).toBeUndefined();
    await b.post(`${url}/flujo`, { flujo: 'tejido' });
    const run = lastRun(env.db, 'ventas', id)!;
    expect(activeFlowsForConnection(env.db, 'ventas').find((f) => f.id === run.flow_id)?.name).toBe('tejido');
  });

  it('por la API oficial, con la ventana de 24 h cerrada no se ofrece ni se inicia', async () => {
    const { b, a, id, url } = await fueraDelFlujo();
    a.official = true;
    await env.advance(25 * HORA);
    expect((await b.get(url)).body).not.toContain('/flujo"');
    const r = await b.post(`${url}/flujo`, { flujo: 'costura' });
    expect(r.statusCode).toBe(422);
    expect(r.body).toContain('24 horas');
    expect(lastRun(env.db, 'ventas', id)).toBeUndefined();
  });

  it('una cuenta sin acceso al número no puede iniciarlo', async () => {
    const { id, url } = await fueraDelFlujo();
    await addUser(env.db, 'ajena', { conns: [] });
    const b = new Browser(env.app);
    await b.login('ajena');
    expect((await b.post(`${url}/flujo`, { flujo: 'costura' })).statusCode).toBeGreaterThanOrEqual(403);
    expect(lastRun(env.db, 'ventas', id)).toBeUndefined();
  });
});
