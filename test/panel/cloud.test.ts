import { existsSync, readFileSync, statSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { getConnection } from '../../src/db/repos/connections.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { addPanelNotice, countUnreadNotices } from '../../src/db/repos/panel-notices.js';
import type { CloudCheck, CloudSubscribe } from '../../src/whatsapp/cloud/cloud-adapter.js';
import { type CloudCredentials, cloudCredentialsPath, saveCloudCredentials } from '../../src/whatsapp/cloud/credentials.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

const TOKEN = 'EAAG-token-secreto-de-prueba-123456';
const PNID = '123456789012345';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

/** Meta simulada para el panel: acepta solo TOKEN. Registra lo que se revisó. */
function verificador() {
  const revisados: CloudCredentials[] = [];
  const fn = async (c: CloudCredentials): Promise<CloudCheck> => {
    revisados.push(c);
    return c.token === TOKEN ? { ok: true, phone: '56955550000', name: 'Costura' } : { ok: false, reason: 'Meta rechazó el token (vencido, mal copiado o sin permisos de WhatsApp).' };
  };
  return { fn, revisados };
}

async function iniciar(suscripcion: CloudSubscribe = { ok: true }) {
  const v = verificador();
  const suscritas: string[] = [];
  env = await panelWithBot(['ventas', 'otra'], {
    cloudVerifier: v.fn,
    cloudSubscriber: async (c) => {
      suscritas.push(c.wabaId ?? '');
      return suscripcion;
    },
  });
  await addUser(env.db, 'anto');
  const b = new Browser(env.app);
  await b.login('anto');
  return { b, v, suscritas, meta: (id: string) => cloudCredentialsPath(env.dataDir, id) };
}

describe('panel: números por la API oficial', () => {
  it('agregar un número por la API: Meta lo confirma, el token queda en data/ con permisos 600 y nunca a la vista', async () => {
    const { b, v, meta } = await iniciar();
    const form = await b.get('/numeros/nuevo');
    expect(form.body).toContain('API oficial de WhatsApp');
    expect(form.body).toContain('action="/numeros/nuevo-api"');

    const res = await b.post('/numeros/nuevo-api', { nombre: 'Ventas API', phone_number_id: PNID, token: TOKEN, waba_id: '' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/c/ventas-api/numero?aviso=numero_creado_api');
    expect(v.revisados).toEqual([{ phoneNumberId: PNID, token: TOKEN }]);
    expect(JSON.parse(readFileSync(meta('ventas-api'), 'utf8'))).toEqual({ phone_number_id: PNID, token: TOKEN });
    if (process.platform !== 'win32') expect(statSync(meta('ventas-api')).mode & 0o777).toBe(0o600);

    const pagina = await b.get('/c/ventas-api/numero');
    expect(pagina.body).toContain('API oficial de WhatsApp');
    expect(pagina.body).toContain('Datos de la API oficial');
    expect(pagina.body).not.toContain(TOKEN);
    const edicion = await b.get('/c/ventas-api/api-oficial');
    expect(edicion.body).toContain(`value="${PNID}"`);
    expect(edicion.body).not.toContain(TOKEN);
    const audit = listPanelAudit(env.db).find((a) => a.action === 'crear_numero')!;
    expect(audit.detail_json).toContain('api_oficial');
    expect(audit.detail_json).not.toContain(TOKEN);
  });

  it('si Meta rechaza los datos, no se crea el número ni se guarda nada', async () => {
    const { b, meta } = await iniciar();
    const res = await b.post('/numeros/nuevo-api', { nombre: 'Ventas API', phone_number_id: PNID, token: 'EAAG-token-equivocado-1234567' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Meta rechazó el token');
    expect(res.body).toContain(`value="${PNID}"`); // lo escrito se conserva…
    expect(res.body).not.toContain('EAAG-token-equivocado'); // …menos el token
    expect(getConnection(env.db, 'ventas-api')).toBeUndefined();
    expect(existsSync(meta('ventas-api'))).toBe(false);

    const malo = await b.post('/numeros/nuevo-api', { nombre: 'Ventas API', phone_number_id: 'abc', token: TOKEN });
    expect(malo.statusCode).toBe(400);
    expect(malo.body).toContain('solo dígitos');
  });

  it('el mismo número de Meta no puede estar en dos números del panel', async () => {
    const { b } = await iniciar();
    saveCloudCredentials(env.dataDir, 'otra', { phoneNumberId: PNID, token: TOKEN });
    const res = await b.post('/numeros/nuevo-api', { nombre: 'Copia', phone_number_id: PNID, token: TOKEN });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('ya está conectado en «otra»');
  });

  it('pasar un número de QR a la API: se cierra la sesión por QR y responde por la API; el token vacío conserva el guardado', async () => {
    const { b, v, meta } = await iniciar();
    const resumen = await b.get('/c/ventas/numero');
    expect(resumen.body).toContain('QR (dispositivo vinculado)');
    expect(resumen.body).toContain('href="/c/ventas/api-oficial"');
    expect((await b.get('/c/ventas/api-oficial')).body).toContain('se cierra la sesión por QR');

    const res = await b.post('/c/ventas/api-oficial', { phone_number_id: PNID, token: TOKEN });
    expect(res.headers.location).toBe('/c/ventas/numero?aviso=api_guardada');
    expect(existsSync(meta('ventas'))).toBe(true);
    expect(listPanelAudit(env.db).map((a) => a.action)).toContain('pasar_a_api_oficial');

    // Cambiar solo el identificador de la cuenta: sin escribir el token otra vez
    const otra = await b.post('/c/ventas/api-oficial', { phone_number_id: PNID, token: '', waba_id: '987654321' });
    expect(otra.headers.location).toBe('/c/ventas/numero?aviso=api_guardada');
    expect(v.revisados.at(-1)).toEqual({ phoneNumberId: PNID, token: TOKEN, wabaId: '987654321' });
    expect(JSON.parse(readFileSync(meta('ventas'), 'utf8'))).toEqual({ phone_number_id: PNID, token: TOKEN, waba_id: '987654321' });
    expect(listPanelAudit(env.db).map((a) => a.action)).toContain('cambiar_api_oficial');
  });

  it('desconectar de la API borra el token; eliminar el número también', async () => {
    const { b, meta } = await iniciar();
    saveCloudCredentials(env.dataDir, 'ventas', { phoneNumberId: PNID, token: TOKEN });
    saveCloudCredentials(env.dataDir, 'otra', { phoneNumberId: '555555555', token: TOKEN });
    const confirmar = await b.get('/c/ventas/desvincular');
    expect(confirmar.body).toContain('Desconectar de la API oficial');
    const res = await b.post('/c/ventas/desvincular');
    expect(res.headers.location).toBe('/c/ventas/numero?aviso=api_desconectada');
    expect(existsSync(meta('ventas'))).toBe(false);
    expect((await b.get('/c/ventas/numero')).body).toContain('QR (dispositivo vinculado)');

    await b.get('/c/otra/eliminar');
    await b.post('/c/otra/eliminar');
    expect(existsSync(meta('otra'))).toBe(false);
  });

  it('una cuenta sin acceso al número no ve ni cambia sus datos de la API', async () => {
    const { b } = await iniciar();
    await addUser(env.db, 'vale', { conns: ['otra'] });
    const vale = new Browser(env.app);
    await vale.login('vale');
    expect((await vale.get('/c/ventas/api-oficial')).statusCode).toBe(404);
    expect((await vale.post('/c/ventas/api-oficial', { phone_number_id: PNID, token: TOKEN })).statusCode).toBe(404);
    expect(existsSync(cloudCredentialsPath(env.dataDir, 'ventas'))).toBe(false);
    expect((await b.get('/c/ventas/api-oficial')).statusCode).toBe(200);
  });

  it('sin verificador (p. ej. la demostración) no se ofrece la API', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'anto');
    const b = new Browser(env.app);
    await b.login('anto');
    expect((await b.get('/numeros/nuevo')).body).not.toContain('nuevo-api');
    expect((await b.get('/c/ventas/api-oficial')).statusCode).toBe(404);
    expect((await b.get('/c/ventas/numero')).body).not.toContain('api-oficial');
  });
});

describe('panel: avisos del bot', () => {
  it('se ven en «Resumen» y «Chats», y se marcan como leídos solo con acceso al número', async () => {
    const { b } = await iniciar();
    addPanelNotice(env.db, 'ventas', '⏰ No le envié «Hola» a Ana: pasaron más de 24 horas', env.clock.now());
    addPanelNotice(env.db, 'otra', 'Aviso de otro número', env.clock.now());

    const resumen = (await b.get('/c/ventas')).body;
    expect(resumen).toContain('Avisos del bot');
    expect(resumen).toContain('⏰ No le envié «Hola» a Ana');
    expect(resumen).not.toContain('Aviso de otro número');
    expect((await b.get('/c/ventas/chats')).body).toContain('1 aviso del bot sin leer');

    await addUser(env.db, 'leo', { conns: ['otra'] });
    const leo = new Browser(env.app);
    await leo.login('leo');
    expect((await leo.post('/c/ventas/avisos/leidos', {})).statusCode).toBe(404);
    expect(countUnreadNotices(env.db, ['ventas'])).toBe(1);

    const leidos = await b.post('/c/ventas/avisos/leidos', {});
    expect(leidos.statusCode).toBe(303);
    expect(leidos.headers.location).toBe('/c/ventas');
    expect(countUnreadNotices(env.db, ['ventas'])).toBe(0);
    expect(countUnreadNotices(env.db, ['otra'])).toBe(1);
    expect((await b.get('/c/ventas')).body).not.toContain('Avisos del bot');
    expect((await b.get('/c/ventas/chats')).body).not.toContain('sin leer');
  });
});

describe('panel: suscripción de la app a la cuenta de WhatsApp Business', () => {
  it('con el identificador de la cuenta, suscribe la app al guardar; sin él, no lo intenta', async () => {
    const { b, suscritas } = await iniciar();
    await b.post('/numeros/nuevo-api', { nombre: 'Sin cuenta', phone_number_id: PNID, token: TOKEN, waba_id: '' });
    expect(suscritas).toEqual([]);
    const res = await b.post('/c/sin-cuenta/api-oficial', { phone_number_id: PNID, token: '', waba_id: '555666777' });
    expect(res.headers.location).toBe('/c/sin-cuenta/numero?aviso=api_guardada');
    expect(suscritas).toEqual(['555666777']);
    expect(listPanelAudit(env.db).at(-1)!.detail_json).toContain('"suscripcion":"ok"');
  });

  it('si Meta no suscribe la app, el número queda guardado pero se avisa', async () => {
    const { b, meta } = await iniciar({ ok: false, reason: 'Meta respondió 400.' });
    const res = await b.post('/numeros/nuevo-api', { nombre: 'Ventas API', phone_number_id: PNID, token: TOKEN, waba_id: '555666777' });
    expect(res.headers.location).toBe('/c/ventas-api/numero?aviso=api_sin_suscripcion');
    expect(existsSync(meta('ventas-api'))).toBe(true);
    expect((await b.get('/c/ventas-api?aviso=api_sin_suscripcion')).body).toContain('Meta no suscribió tu app');
  });
});
