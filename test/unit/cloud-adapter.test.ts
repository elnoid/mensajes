import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { IncomingMessage } from '../../src/whatsapp/adapter.js';
import { CloudAdapter, subscribeCloudApp } from '../../src/whatsapp/cloud/cloud-adapter.js';
import { MetaAppConfig, validAppSecret } from '../../src/whatsapp/cloud/app-config.js';
import { readCloudCredentials } from '../../src/whatsapp/cloud/credentials.js';
import { CloudWebhookHub, signBody, validSignature } from '../../src/whatsapp/cloud/webhook.js';
import { silentLog } from '../helpers.js';
import { AHORA, aviso, fakeMeta, mensajeDeTexto, PNID } from '../cloud-fakes.js';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function crear(meta = fakeMeta()) {
  const hub = new CloudWebhookHub();
  const a = new CloudAdapter({
    connectionId: 'ventas',
    credentials: { phoneNumberId: PNID, token: 'EAAG-token-de-prueba-123456' },
    hub,
    logger: silentLog,
    fetch: meta.fetch,
    now: () => AHORA,
  });
  const recibidos: IncomingMessage[] = [];
  const estados: string[] = [];
  a.on('message', (m) => void recibidos.push(m));
  a.on('status', (s) => void estados.push(s));
  const entregas: unknown[] = [];
  a.on('delivery', (d) => void entregas.push(d));
  return { a, hub, meta, recibidos, estados, entregas };
}

describe('API oficial: conexión', () => {
  it('al iniciar revisa el número con Meta y queda conectado, sin QR', async () => {
    const t = crear();
    await t.a.start();
    expect(t.estados).toEqual(['connecting', 'open']);
    expect(t.a.self()).toEqual({ phone: '56955550000' });
    expect(t.meta.calls[0]!.url).toBe(`https://graph.facebook.com/v24.0/${PNID}?fields=display_phone_number,verified_name`);
    expect(t.meta.calls[0]!.headers.authorization).toBe('Bearer EAAG-token-de-prueba-123456');
    expect(t.hub.has(PNID)).toBe(true);
    await t.a.stop();
    expect(t.hub.has(PNID)).toBe(false);
    expect(t.estados.at(-1)).toBe('stopped');
  });

  it('con el token rechazado queda «sesión cerrada» y no reintenta', async () => {
    const t = crear(fakeMeta({ status: 401 }));
    await t.a.start();
    expect(t.estados).toEqual(['connecting', 'logged_out']);
    await t.a.stop();
  });
});

describe('API oficial: envíos', () => {
  it('envía texto al número de la clienta y devuelve el id de Meta', async () => {
    const t = crear();
    await t.a.start();
    const id = await t.a.sendText('56911111111@s.whatsapp.net', 'Hola 👋');
    expect(id).toBe('wamid.1');
    expect(t.meta.sends()[0]!.json).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '56911111111',
      type: 'text',
      text: { body: 'Hola 👋', preview_url: false },
    });
  });

  it('cita un mensaje de la clienta', async () => {
    const t = crear();
    await t.a.start();
    await t.a.sendText('56911111111@s.whatsapp.net', '¡Sí!', { id: 'wamid.pregunta', text: '¿es digital?' });
    expect(t.meta.sends()[0]!.json).toMatchObject({ text: { body: '¡Sí!' }, context: { message_id: 'wamid.pregunta' } });
  });

  it('no puede escribir al chat «Yo» ni a un chat sin número', async () => {
    const t = crear();
    await t.a.start();
    await expect(t.a.sendText('56955550000@s.whatsapp.net', 'aviso')).rejects.toThrow(/chat «Yo»/);
    await expect(t.a.sendText('176400000000001@lid', 'hola')).rejects.toThrow(/número de la clienta/);
    expect(t.meta.sends()).toHaveLength(0);
  });

  it('sube cada archivo una vez y lo reusa; la nota de voz va con la marca de voz', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cloud-'));
    dirs.push(dir);
    const pdf = path.join(dir, 'libro.pdf');
    const ogg = path.join(dir, 'audio.ogg');
    writeFileSync(pdf, '%PDF-1.4');
    writeFileSync(ogg, 'OggS');
    const t = crear();
    await t.a.start();
    await t.a.sendMedia('56911111111@s.whatsapp.net', { kind: 'document', path: pdf, fileName: 'Libro.pdf' });
    await t.a.sendMedia('56922222222@s.whatsapp.net', { kind: 'document', path: pdf, fileName: 'Libro.pdf' });
    await t.a.sendMedia('56911111111@s.whatsapp.net', { kind: 'voice', path: ogg });
    const subidas = t.meta.calls.filter((c) => c.url.endsWith('/media'));
    expect(subidas).toHaveLength(2);
    expect(subidas[0]!.form!.get('type')).toBe('application/pdf');
    expect(subidas[1]!.form!.get('type')).toBe('audio/ogg; codecs=opus');
    const envios = t.meta.sends().map((c) => c.json);
    expect(envios[0]).toMatchObject({ to: '56911111111', type: 'document', document: { id: 'media-1', filename: 'Libro.pdf' } });
    expect(envios[1]).toMatchObject({ to: '56922222222', type: 'document', document: { id: 'media-1' } });
    expect(envios[2]).toMatchObject({ type: 'audio', audio: { id: 'media-4', voice: true } });
  });

  it('un error de Meta llega con su mensaje y, si es conocido, explicado', async () => {
    const malo = crear(fakeMeta({ status: 400, errorCode: 131047 }));
    await expect(malo.a.sendText('56911111111@s.whatsapp.net', 'x')).rejects.toThrow(
      /Meta respondió 400: Invalid OAuth.*pasaron más de 24 horas/,
    );
  });

  it('envía una plantilla aprobada con su idioma y los valores de {{1}}, {{2}}', async () => {
    const t = crear();
    await t.a.start();
    expect(t.a.official).toBe(true);
    await t.a.sendTemplate('56911111111@s.whatsapp.net', { name: 'recordatorio_aporte', language: 'es_CL', params: ['Ana', 'mañana'] });
    await t.a.sendTemplate('56911111111@s.whatsapp.net', { name: 'hola', language: 'es', params: [] });
    const [conValores, sinValores] = t.meta.sends();
    expect(conValores!.json).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '56911111111',
      type: 'template',
      template: {
        name: 'recordatorio_aporte',
        language: { code: 'es_CL' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'Ana' }, { type: 'text', text: 'mañana' }] }],
      },
    });
    expect(sinValores!.json!.template).toEqual({ name: 'hola', language: { code: 'es' } });
  });

});

describe('API oficial: avisos del webhook', () => {
  it('un texto llega como mensaje de la clienta, con su nombre; «escribiendo…» marca leído ese mensaje', async () => {
    const t = crear();
    await t.a.start();
    const r = await t.hub.dispatch(mensajeDeTexto('Quiero coser'));
    expect(r).toEqual({ delivered: 1, unknownNumbers: [], invalid: 0 });
    expect(t.recibidos).toEqual([
      {
        connectionId: 'ventas',
        id: 'wamid.ENTRA1',
        chatId: '56911111111@s.whatsapp.net',
        contact: { phone: '56911111111' },
        isSelfChat: false,
        offline: false,
        fromMe: false,
        type: 'text',
        text: 'Quiero coser',
        pushName: 'Ana',
        timestamp: AHORA,
      },
    ]);
    await t.a.sendPresence('56911111111@s.whatsapp.net', 'composing');
    const leido = t.meta.calls.find((c) => c.json?.status === 'read');
    expect(leido!.json).toEqual({ messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.ENTRA1', typing_indicator: { type: 'text' } });
  });

  it('un mensaje que llega atrasado queda marcado como «llegó con el bot apagado»', async () => {
    const t = crear();
    await t.a.start();
    await t.hub.dispatch(mensajeDeTexto('hola', { at: new Date(AHORA.getTime() - 10 * 60_000) }));
    expect(t.recibidos[0]!.offline).toBe(true);
  });

  it('una imagen (comprobante) se puede descargar con el token', async () => {
    const t = crear();
    await t.a.start();
    await t.hub.dispatch(
      aviso({
        contacts: [{ profile: { name: 'Ana' }, wa_id: '56911111111' }],
        messages: [{ from: '56911111111', id: 'wamid.IMG', timestamp: String(AHORA.getTime() / 1000), type: 'image', image: { id: 'media-recibida-7', mime_type: 'image/jpeg', caption: 'listo' } }],
      }),
    );
    const m = t.recibidos[0]!;
    expect(m).toMatchObject({ type: 'image', mimetype: 'image/jpeg', text: 'listo' });
    const bytes = await t.a.downloadMedia(m);
    expect(bytes?.toString()).toBe('bytes-del-comprobante');
    const descarga = t.meta.calls.find((c) => c.url === 'https://lookaside.example/archivo')!;
    expect(descarga.headers.authorization).toBe('Bearer EAAG-token-de-prueba-123456');
  });

  it('coexistencia: lo que la dueña escribe en la app llega como suyo (fromMe)', async () => {
    const t = crear();
    await t.a.start();
    await t.hub.dispatch(
      aviso({ message_echoes: [{ from: '56955550000', to: '56911111111', id: 'wamid.ECO', timestamp: String(AHORA.getTime() / 1000), type: 'text', text: { body: 'te atiendo yo' } }] }, 'smb_message_echoes'),
    );
    expect(t.recibidos[0]).toMatchObject({ fromMe: true, contact: { phone: '56911111111' }, text: 'te atiendo yo' });
  });

  it('reacciones y estados de entrega no son mensajes; un número que no está encendido se informa', async () => {
    const t = crear();
    await t.a.start();
    await t.hub.dispatch(aviso({ messages: [{ from: '56911111111', id: 'wamid.R', timestamp: '1', type: 'reaction', reaction: { emoji: '❤️' } }] }));
    await t.hub.dispatch(aviso({ statuses: [{ id: 'wamid.1', status: 'delivered', recipient_id: '56911111111' }] }));
    expect(t.recibidos).toHaveLength(0);
    expect(t.entregas).toEqual([{ id: 'wamid.1', status: 'delivered' }]);
    await t.hub.dispatch(aviso({ statuses: [{ id: 'wamid.2', status: 'failed', recipient_id: '56911111111', errors: [{ code: 131047, title: 'Re-engagement message' }] }] }));
    expect(t.entregas[1]).toMatchObject({ id: 'wamid.2', status: 'failed', detail: expect.stringContaining('más de 24 horas') as string });
    const otro = aviso({ messages: [] });
    (otro.entry[0]!.changes[0]!.value.metadata as { phone_number_id: string }).phone_number_id = '999999';
    expect(await t.hub.dispatch(otro)).toEqual({ delivered: 0, unknownNumbers: ['999999'], invalid: 0 });
    expect(await t.hub.dispatch({ object: 'page', entry: [] })).toEqual({ delivered: 0, unknownNumbers: [], invalid: 1 });
  });
});

describe('API oficial: firma y credenciales', () => {
  it('la firma del webhook se revisa sobre el cuerpo exacto', () => {
    const body = Buffer.from(JSON.stringify(mensajeDeTexto('hola')));
    const firma = signBody(body, 'secreto-de-la-app');
    expect(validSignature(body, firma, 'secreto-de-la-app')).toBe(true);
    expect(validSignature(body, firma, 'otro-secreto')).toBe(false);
    expect(validSignature(Buffer.concat([body, Buffer.from(' ')]), firma, 'secreto-de-la-app')).toBe(false);
    expect(validSignature(body, undefined, 'secreto-de-la-app')).toBe(false);
    expect(validSignature(body, 'sha256=xyz', 'secreto-de-la-app')).toBe(false);
  });

  it('meta.json: sin archivo es QR; con archivo válido es API oficial; con errores avisa claro', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cred-'));
    dirs.push(dir);
    expect(readCloudCredentials(dir, 'ventas')).toBeNull();
    const conf = path.join(dir, 'conexiones', 'ventas');
    mkdirSync(conf, { recursive: true });
    const file = path.join(conf, 'meta.json');
    writeFileSync(file, JSON.stringify({ phone_number_id: PNID, token: 'EAAG-token-de-prueba-123456' }), { mode: 0o600 });
    expect(readCloudCredentials(dir, 'ventas')).toEqual({ phoneNumberId: PNID, token: 'EAAG-token-de-prueba-123456' });
    writeFileSync(file, JSON.stringify({ phone_number_id: 'abc', token: 'x' }), { mode: 0o600 });
    expect(() => readCloudCredentials(dir, 'ventas')).toThrow(/phone_number_id: solo dígitos.*token/);
    if (process.platform !== 'win32') {
      writeFileSync(file, JSON.stringify({ phone_number_id: PNID, token: 'EAAG-token-de-prueba-123456' }));
      chmodSync(file, 0o644);
      expect(() => readCloudCredentials(dir, 'ventas')).toThrow(/chmod 600/);
    }
  });
});

describe('API oficial: conexión con la app de Meta', () => {
  it('suscribe la app a la cuenta de WhatsApp Business (y sin cuenta no lo intenta)', async () => {
    const meta = fakeMeta();
    const ok = await subscribeCloudApp({ phoneNumberId: PNID, token: 'EAAG-token-de-prueba-123456', wabaId: '987654321' }, { fetch: meta.fetch });
    expect(ok).toEqual({ ok: true });
    expect(meta.calls[0]).toMatchObject({ method: 'POST', url: 'https://graph.facebook.com/v24.0/987654321/subscribed_apps' });
    expect(meta.calls[0]!.headers.authorization).toBe('Bearer EAAG-token-de-prueba-123456');
    expect(await subscribeCloudApp({ phoneNumberId: PNID, token: 'x' }, { fetch: meta.fetch })).toMatchObject({ ok: false });
    const malo = await subscribeCloudApp({ phoneNumberId: PNID, token: 'x', wabaId: '1' }, { fetch: fakeMeta({ status: 400, errorCode: 100 }).fetch });
    expect(malo).toMatchObject({ ok: false, reason: expect.stringContaining('Meta respondió 400') });
  });

  it('App Secret y token de verificación: del .env o de data/meta-app.json (600); el token se crea solo', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'meta-app-'));
    dirs.push(dir);
    const a = new MetaAppConfig(dir);
    expect(a.appSecret()).toBeNull();
    const token = a.ensureVerifyToken();
    expect(a.ensureVerifyToken()).toBe(token);
    a.saveAppSecret('0123456789abcdef0123456789abcdef');
    const b = new MetaAppConfig(dir);
    expect(b.verifyToken()).toBe(token);
    expect(b.appSecret()).toBe('0123456789abcdef0123456789abcdef');
    if (process.platform !== 'win32') expect(statSync(path.join(dir, 'meta-app.json')).mode & 0o777).toBe(0o600);
    const env = new MetaAppConfig(dir, { appSecret: 'del-env', verifyToken: 'token-env' });
    expect([env.appSecret(), env.verifyToken()]).toEqual(['del-env', 'token-env']);
    expect(env.fromEnv()).toEqual({ appSecret: true, verifyToken: true });
    expect(validAppSecret('0123456789ABCDEF0123456789abcdef')).toBe(true);
    expect(validAppSecret('corto')).toBe(false);
  });
});
