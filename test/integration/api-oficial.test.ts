import { afterEach, describe, expect, it } from 'vitest';
import { createConnection } from '../../src/db/repos/connections.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listFlowEvents } from '../../src/db/repos/events.js';
import { listMessages } from '../../src/db/repos/messages.js';
import { countUnreadNotices, listUnreadNotices } from '../../src/db/repos/panel-notices.js';
import { listRuns } from '../../src/db/repos/runs.js';
import { selfChatJid } from '../../src/whatsapp/jid.js';
import { makeDataDir } from '../fixtures.js';
import { CLIENTA, setup } from '../helpers.js';

const S = 1000;
const MIN = 60 * S;
const HORA = 60 * MIN;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

/**
 * Flujo de costura en un número que se comporta como la API oficial (ventana de 24 h, sin chat «Yo»).
 * `plantillas` se agregan al flujo antes de arrancar (como si se hubieran puesto en el editor).
 */
async function iniciar(opts: { oficial?: boolean; plantillas?: Record<string, { name: string; language: string; params: string[] }> } = {}) {
  const d = makeDataDir(['ventas'], { silencio: null });
  cleanups.push(d.cleanup);
  const s = setup({ dataDir: d.dataDir });
  createConnection(s.db, 'ventas', 'ventas');
  if (opts.plantillas) s.setupFor('ventas').flows[0]!.definition.templates = opts.plantillas;
  await s.manager.start('ventas');
  const a = s.adapter('ventas');
  a.official = opts.oficial ?? true;
  const clienta = (text: string) => a.simulateMessage({ contact: CLIENTA, text, pushName: 'Ana' });
  const aClienta = () => a.sent.filter((m) => m.chatId === `${CLIENTA.lid}@lid`);
  const alYo = () => a.sent.filter((m) => m.chatId === selfChatJid(a.self()!));
  const contacto = () => findContactByPhone(s.db, 'ventas', CLIENTA.phone)!;
  const run = () => listRuns(s.db, 'ventas', contacto().id).at(-1)!;
  const eventos = () => listFlowEvents(s.db, 'ventas', run().id).map((e) => e.event);

  // Secuencia completa hasta los datos de transferencia; luego dice que paga más tarde, en 3 días.
  s.ai.intents.rules['lo hago más tarde'] = 'pago_mas_tarde';
  await clienta('Hola! Quiero coser 😊');
  await s.advance(8 * S);
  await clienta('sí');
  await s.advance(20 * S);
  const pagoEnTresDias = async () => {
    await clienta('lo hago más tarde');
    s.ai.when.next.push({ at: new Date(s.clock.now().getTime() + 72 * HORA), explicitTime: true });
    await clienta('el viernes a las 18');
    await s.advance(80 * HORA);
  };
  return { ...s, a, clienta, aClienta, alYo, contacto, run, eventos, pagoEnTresDias };
}

describe('API oficial: ventana de 24 horas', () => {
  it('dentro de las 24 h todo sale igual: el seguimiento de los 30 min va como texto', async () => {
    const t = await iniciar();
    await t.advance(40 * MIN);
    const ultimo = t.aClienta().at(-1)!;
    expect(ultimo.kind).toBe('text');
    expect(t.eventos()).toContain('followup_sent');
    expect(t.eventos()).not.toContain('fuera_de_ventana');
    expect(t.aClienta().some((m) => m.kind === 'template')).toBe(false);
  });

  it('un recordatorio a 3 días sin plantilla no se envía: queda anotado y avisa en el panel, no en «Yo»', async () => {
    const t = await iniciar();
    const antes = t.aClienta().length;
    await t.pagoEnTresDias();
    // Solo salen la pregunta y la confirmación (dentro de la ventana); el recordatorio no.
    expect(t.aClienta().length).toBe(antes + 2);
    expect(t.eventos()).toContain('fuera_de_ventana');
    expect(t.eventos()).not.toContain('reminder_sent');
    expect(t.alYo()).toEqual([]);
    const avisos = listUnreadNotices(t.db, ['ventas']);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.text).toMatch(/^⏰ No le envié «.+» a Ana \(\+56 9 1111 1111\): pasaron más de 24 horas/);
    expect(avisos[0]!.text).toContain('flujo «costura»');
    expect(t.run().status).toBe('waiting_payment');
  });

  it('con plantilla para ese texto, fuera de la ventana se envía la plantilla y queda en el chat', async () => {
    const t = await iniciar({ plantillas: { recordatorio: { name: 'recordatorio_aporte', language: 'es_CL', params: [] } } });
    await t.pagoEnTresDias();
    const ultimo = t.aClienta().at(-1)!;
    expect(ultimo.kind).toBe('template');
    expect(ultimo.template).toEqual({ name: 'recordatorio_aporte', language: 'es_CL', params: [] });
    expect(t.eventos()).toEqual(expect.arrayContaining(['template_sent', 'reminder_sent']));
    expect(countUnreadNotices(t.db, ['ventas'])).toBe(0);
    const guardado = listMessages(t.db, 'ventas', t.contacto().id).at(-1)!;
    expect(guardado).toMatchObject({ direction: 'out', sent_by: 'flow', body: '📋 Plantilla «recordatorio_aporte»' });
  });

  it('si la clienta vuelve a escribir, la ventana se abre otra vez y el recordatorio va como texto', async () => {
    const t = await iniciar({ plantillas: { recordatorio: { name: 'recordatorio_aporte', language: 'es', params: [] } } });
    await t.clienta('lo hago más tarde');
    t.ai.when.next.push({ at: new Date(t.clock.now().getTime() + 48 * HORA), explicitTime: true });
    await t.clienta('pasado mañana');
    await t.advance(47 * HORA);
    await t.clienta('ok, me acuerdo 😊');
    await t.advance(2 * HORA);
    expect(t.aClienta().at(-1)!.kind).toBe('text');
    expect(t.eventos()).not.toContain('template_sent');
  });
});

describe('avisos en el panel', () => {
  it('por QR el aviso llega al chat «Yo» y además queda en el panel', async () => {
    const t = await iniciar({ oficial: false });
    t.ai.receipts.next.push({ status: 'doubtful', reason: 'destinatario distinto' });
    await t.a.simulateMessage({ contact: CLIENTA, type: 'image' });
    await t.advance(MIN);
    const texto = '⚠️ Comprobante por revisar: Ana (+56 9 1111 1111)\nMotivo: destinatario distinto';
    expect(t.alYo().map((m) => m.text)).toEqual([texto]);
    expect(listUnreadNotices(t.db, ['ventas']).map((n) => n.text)).toEqual([texto]);
  });

  it('por la API oficial el mismo aviso queda solo en el panel', async () => {
    const t = await iniciar();
    t.ai.receipts.next.push({ status: 'doubtful', reason: 'destinatario distinto' });
    await t.a.simulateMessage({ contact: CLIENTA, type: 'image' });
    await t.advance(MIN);
    expect(t.alYo()).toEqual([]);
    expect(listUnreadNotices(t.db, ['ventas']).map((n) => n.text)).toEqual([
      '⚠️ Comprobante por revisar: Ana (+56 9 1111 1111)\nMotivo: destinatario distinto',
    ]);
  });
});
