import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/core/clock.js';
import { openDatabase } from '../../src/db/database.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listFlowEvents } from '../../src/db/repos/events.js';
import { listJobs } from '../../src/db/repos/jobs.js';
import { listMessages } from '../../src/db/repos/messages.js';
import { listPayments } from '../../src/db/repos/payments.js';
import { getActiveRun, listRuns } from '../../src/db/repos/runs.js';
import { listContactTags } from '../../src/db/repos/tags.js';
import { saveFlowBank } from '../../src/flows/loader.js';
import { renderText } from '../../src/flows/schema.js';
import type { SentMessage } from '../../src/whatsapp/fake/fake-adapter.js';
import { selfChatJid } from '../../src/whatsapp/jid.js';
import { BANCO_PRUEBA, costuraFlow, makeDataDir } from '../fixtures.js';
import { CLIENTA, CLIENTA2, setup, type SetupOptions } from '../helpers.js';

const S = 1000;
const MIN = 60 * S;
const flow = costuraFlow().definition;
const keyByText = new Map(
  Object.entries(flow.texts)
    .filter(([, t]) => !t.includes('{{cuando}}'))
    .map(([k, t]) => [renderText(t, { banco: BANCO_PRUEBA }), k]),
);

/** Etiqueta legible de cada envío: clave del texto aprobado o nombre del archivo. */
function label(m: SentMessage): string {
  if (m.kind === 'text' && m.text?.startsWith('¡Perfecto! 🤍 Te escribo ')) return 'confirmar_recordatorio';
  if (m.kind === 'text') return keyByText.get(m.text!) ?? `«${m.text}»`;
  return m.file!;
}

const SECUENCIA_INICIAL = [
  'bienvenida',
  'audio-apertura.ogg',
  'entrega.jpg',
  'lo_que_recibes',
  'aporte_voluntario',
  'te_lo_mando',
  'ahora_enviamos',
  '18-proyectos-costura-hogar.pdf',
  'aviso_regalos',
  '12-accesorios-y-regalos-rapidos.pdf',
  'bolsos-carteras-y-mochilas.pdf',
  'invitacion_aporte',
  'datos_transferencia',
  'urgencia',
];
const SI_PAGA = [
  'gracias',
  'ahora_enviamos_pago',
  'hecho-en-casa-para-los-tuyos.pdf',
  'tu-rincon-de-costura.pdf',
  'navidad-hecha-en-casa.pdf',
];

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

async function iniciar(opts: Omit<SetupOptions, 'dataDir'> & { silencio?: string | null; conexiones?: string[] } = {}) {
  const ids = opts.conexiones ?? ['ventas'];
  const d = makeDataDir(ids, { silencio: opts.silencio === undefined ? '22:00-09:00' : opts.silencio });
  cleanups.push(d.cleanup);
  const s = setup({ ...opts, dataDir: d.dataDir });
  for (const id of ids) {
    if (!opts.db) createConnection(s.db, id, id);
    await s.manager.start(id);
  }
  const a = s.adapter(ids[0]!);
  const t0 = s.clock.now().getTime();
  const clienta = (text: string, contact = CLIENTA, conn = ids[0]!) =>
    s.adapter(conn).simulateMessage({ contact, text, pushName: contact === CLIENTA ? 'Ana' : 'Bea' });
  const imagen = (contact = CLIENTA) => a.simulateMessage({ contact, type: 'image' });
  const yo = (text: string, conn = ids[0]!) =>
    s.adapter(conn).simulateMessage({ contact: s.adapter(conn).self()!, text, fromMe: true });
  const aClienta = (conn = ids[0]!) => s.adapter(conn).sent.filter((m) => m.chatId === `${CLIENTA.lid}@lid`);
  const labels = (conn = ids[0]!) => aClienta(conn).map(label);
  const contacto = () => findContactByPhone(s.db, ids[0]!, CLIENTA.phone)!;
  const run = () => listRuns(s.db, ids[0]!, contacto().id).at(-1)!;
  const segundos = (m: SentMessage) => (m.at.getTime() - t0) / S;
  const alYo = (conn = ids[0]!) => s.adapter(conn).sent.filter((m) => m.chatId === selfChatJid(s.adapter(conn).self()!));
  /** Escribe el disparador y responde "sí" a "¿Te lo mando?" (a los 8 s). */
  const pedir = async (contact = CLIENTA, conn = ids[0]!) => {
    await clienta('Hola! Quiero coser 😊', contact, conn);
    await s.advance(8 * S);
    await clienta('sí', contact, conn);
  };
  return { ...s, a, t0, clienta, imagen, yo, aClienta, labels, contacto, run, segundos, alYo, pedir };
}

/** Lleva el flujo hasta el paso 15 (urgencia), respondiendo "sí" en la espera. */
async function hastaUrgencia(t: Awaited<ReturnType<typeof iniciar>>) {
  await t.pedir();
  await t.advance(20 * S);
  expect(t.labels()).toEqual(SECUENCIA_INICIAL);
  expect(t.run().status).toBe('waiting_payment');
}

describe('flujo de costura: secuencia', () => {
  it('envía la secuencia completa en orden, con sus pausas, y el seguimiento a los 30 min', async () => {
    const t = await iniciar();
    await t.pedir(); // responde "sí" a los 8 s
    await t.advance(40 * MIN);

    expect(t.labels()).toEqual([...SECUENCIA_INICIAL, 'seguimiento_30']);
    const tiempos = Object.fromEntries(t.aClienta().map((m) => [label(m), t.segundos(m)]));
    expect(tiempos).toEqual({
      bienvenida: 0,
      'audio-apertura.ogg': 1,
      'entrega.jpg': 4,
      lo_que_recibes: 5,
      aporte_voluntario: 6,
      te_lo_mando: 7,
      ahora_enviamos: 10, // respuesta a los 8 s + 2 s
      '18-proyectos-costura-hogar.pdf': 10,
      aviso_regalos: 12,
      '12-accesorios-y-regalos-rapidos.pdf': 12,
      'bolsos-carteras-y-mochilas.pdf': 12,
      invitacion_aporte: 17,
      datos_transferencia: 19,
      urgencia: 21,
      seguimiento_30: 21 + 30 * 60 + 2, // 30 min después de urgencia + "escribiendo…"
    });

    // Documentos con su nombre visible; audio como nota de voz; banco resuelto.
    const docs = t.aClienta().filter((m) => m.kind === 'document').map((m) => m.fileName);
    expect(docs).toEqual([
      '18 Proyectos de Costura para tu Hogar.pdf',
      '12 Accesorios y Regalos Rápidos.pdf',
      'Bolsos, Carteras y Mochilas.pdf',
    ]);
    expect(t.aClienta()[1]).toMatchObject({ kind: 'voice', mimetype: 'audio/ogg; codecs=opus' });
    expect(t.aClienta().find((m) => label(m) === 'datos_transferencia')!.text).toContain(BANCO_PRUEBA);

    // "grabando audio…" antes del audio y "escribiendo…" en las demás pausas.
    const presencias = t.a.presences.map((p) => [Math.round((p.at.getTime() - t.t0) / S), p.presence]);
    expect(presencias.slice(0, 3)).toEqual([[0, 'recording'], [1, 'composing'], [4, 'composing']]);

    // Todo queda en la base: mensajes salientes del flujo y el estado de la ejecución.
    const out = listMessages(t.db, 'ventas', t.contacto().id).filter((m) => m.direction === 'out');
    expect(out).toHaveLength(15);
    expect(new Set(out.map((m) => m.sent_by))).toEqual(new Set(['flow']));
    expect(t.run()).toMatchObject({ status: 'waiting_payment', current_sequence: 'inicio', current_step: 'urgencia' });
  });

  it('si la clienta responde durante la espera, sigue de inmediato', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    expect(t.labels().at(-1)).toBe('te_lo_mando');
    expect(t.run().status).toBe('waiting_reply');

    await t.clienta('Sí, porfa 🙏');
    await t.advance(2 * MIN);
    const tiempos = Object.fromEntries(t.aClienta().map((m) => [label(m), t.segundos(m)]));
    expect(tiempos.ahora_enviamos).toBe(22); // respuesta a los 20 s + 2 s
    expect(tiempos.urgencia).toBe(33);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL);
    const jobs = listJobs(t.db, 'ventas', { runId: t.run().id });
    expect(jobs.find((j) => j.kind === 'wait_timeout')?.status).toBe('cancelled');
  });

  it('sin respuesta: a los 10 min sigue igual con el material (no espera un «sí»)', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(9 * MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL.slice(0, 6)); // sigue esperando
    await t.advance(2 * MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL);
    const tiempos = Object.fromEntries(t.aClienta().map((m) => [label(m), t.segundos(m)]));
    expect(tiempos.ahora_enviamos).toBe(7 + 600 + 2); // 10 min después de "¿Te lo mando?" + 2 s
    expect(t.run().status).toBe('waiting_payment');
  });

  it('si responde que no, el flujo se corta y no se le envía nada más', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    await t.clienta('No, gracias 🙏');
    await t.advance(60 * MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL.slice(0, 6));
    expect(t.run()).toMatchObject({ status: 'lost', end_reason: 'dijo_que_no' });
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['dijo que no']);
    expect(listJobs(t.db, 'ventas', { runId: t.run().id }).every((j) => j.status !== 'pending')).toBe(true);
    expect(t.ai.intents.calls).toHaveLength(0); // un «no» claro no gasta IA

    // Si vuelve a escribir el disparador, empieza de nuevo.
    await t.clienta('quiero coser');
    expect(t.labels().at(-1)).toBe('bienvenida');
  });

  it('una respuesta que empieza con «no» pero no es clara la decide la IA', async () => {
    const t = await iniciar();
    t.ai.intents.rules['no tengo tiempo para coser'] = 'no_me_interesa';
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    await t.clienta('no me llegó el audio');
    await t.advance(MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL); // la IA dijo «otro»: sigue
    expect(t.ai.intents.calls).toHaveLength(1);

    await t.clienta('Quiero coser', CLIENTA2);
    await t.advance(20 * S);
    await t.clienta('no tengo tiempo para coser', CLIENTA2);
    await t.advance(MIN);
    const bea = findContactByPhone(t.db, 'ventas', CLIENTA2.phone)!;
    expect(listRuns(t.db, 'ventas', bea.id)[0]).toMatchObject({ status: 'lost', end_reason: 'dijo_que_no' });
  });

  it('si escribió algo antes de "¿Te lo mando?", no espera: sigue con el material', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(3 * S);
    await t.clienta('holaa 😊');
    await t.advance(30 * S);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL);
    const tiempos = Object.fromEntries(t.aClienta().map((m) => [label(m), t.segundos(m)]));
    expect(tiempos.ahora_enviamos).toBe(9); // "¿Te lo mando?" a los 7 s + 2 s
    expect(listJobs(t.db, 'ventas', { runId: t.run().id }).some((j) => j.kind === 'wait_timeout')).toBe(false);
  });

  it('humaniza las pausas cortas ±30 %', async () => {
    const lento = await iniciar({ random: () => 1 });
    await lento.clienta('quiero coser');
    await lento.advance(10 * S);
    expect(lento.aClienta().slice(0, 3).map(lento.segundos)).toEqual([0, 1.3, 1.3 + 3.9]);

    const rapido = await iniciar({ random: () => 0 });
    await rapido.clienta('quiero coser');
    await rapido.advance(10 * S);
    expect(rapido.aClienta().slice(0, 3).map(rapido.segundos)).toEqual([0, 0.7, 0.7 + 2.1]);
  });

  it('reinicia el flujo si la clienta vuelve a escribir el disparador', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(5 * S); // ya recibió bienvenida, audio, imagen y lo_que_recibes
    await t.clienta('QUIERO   CÓSER!!');
    await t.advance(8 * S);
    await t.clienta('sí');
    await t.advance(40 * MIN);

    const runs = listRuns(t.db, 'ventas', t.contacto().id);
    expect(runs.map((r) => [r.status, r.end_reason])).toEqual([
      ['cancelled', 'reinicio'],
      ['waiting_payment', null],
    ]);
    expect(t.labels()).toEqual([
      ...SECUENCIA_INICIAL.slice(0, 4),
      ...SECUENCIA_INICIAL,
      'seguimiento_30',
    ]);
    expect(listJobs(t.db, 'ventas', { runId: runs[0]!.id }).every((j) => j.status !== 'pending')).toBe(true);
  });

  it('mensajes fuera del flujo quedan guardados sin respuesta', async () => {
    const t = await iniciar();
    await t.clienta('hola, ¿cuánto cuesta?');
    await t.advance(5 * MIN);
    expect(t.aClienta()).toHaveLength(0);
    expect(listMessages(t.db, 'ventas')).toHaveLength(1);
  });

  it('modo acelerado (solo desarrollo): seguimiento a los 30 s y la espera de 10 min en 10 s', async () => {
    const t = await iniciar({ timeScale: 60 });
    await t.pedir();
    await t.advance(3 * MIN);
    const tiempos = Object.fromEntries(t.aClienta().map((m) => [label(m), t.segundos(m)]));
    expect(tiempos.ahora_enviamos).toBe(10);
    expect(tiempos.seguimiento_30).toBe(21 + 30 + 2);

    await t.clienta('quiero coser', CLIENTA2);
    await t.advance(MIN);
    const bea = t.a.sent.filter((m) => m.chatId === `${CLIENTA2.lid}@lid`);
    const ahora = bea.find((m) => label(m) === 'ahora_enviamos')!;
    expect((ahora.at.getTime() - bea[0]!.at.getTime()) / S).toBe(7 + 10 + 2);
  });
});

describe('flujo de costura: intenciones', () => {
  it('ya_pague: cancela el seguimiento, etiqueta y pide el comprobante', async () => {
    const t = await iniciar();
    t.ai.intents.rules['Ya pagué'] = 'ya_pague';
    await hastaUrgencia(t);
    await t.clienta('Ya pagué');
    await t.advance(60 * MIN);
    expect(t.labels().slice(SECUENCIA_INICIAL.length)).toEqual(['pedir_comprobante']);
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['dice que pagó']);
    expect(t.run().status).toBe('waiting_payment');
  });

  it('no_me_interesa: cierra el flujo como perdida', async () => {
    const t = await iniciar();
    t.ai.intents.rules['no me interesa'] = 'no_me_interesa';
    await hastaUrgencia(t);
    await t.clienta('no me interesa');
    await t.advance(60 * MIN);
    expect(t.labels().slice(SECUENCIA_INICIAL.length)).toEqual(['cierre_no_interesa']);
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['perdida']);
    expect(t.run()).toMatchObject({ status: 'lost', end_reason: 'no_me_interesa' });
    expect(getActiveRun(t.db, 'ventas', t.contacto().id)).toBeUndefined();
  });

  it('pago_mas_tarde: pregunta cuándo y recuerda a la hora pedida', async () => {
    const t = await iniciar();
    t.ai.intents.rules['lo hago más tarde'] = 'pago_mas_tarde';
    await hastaUrgencia(t);
    await t.clienta('lo hago más tarde');
    expect(t.run().status).toBe('asking_when');
    // "mañana a las 18" → 2-dic 18:00 en Santiago = 21:00 UTC
    t.ai.when.next.push({ at: new Date('2026-12-02T21:00:00Z'), explicitTime: true });
    await t.clienta('mañana a las 18');
    expect(t.ai.when.calls[0]).toMatchObject({ text: 'mañana a las 18', timeZone: 'America/Santiago' });
    expect(t.run().status).toBe('waiting_payment');

    await t.advance(36 * 60 * MIN);
    const extra = t.aClienta().slice(SECUENCIA_INICIAL.length);
    expect(extra.map(label)).toEqual(['preguntar_cuando', 'confirmar_recordatorio', 'recordatorio']); // sin seguimiento_30
    expect(extra[1]!.text).toBe('¡Perfecto! 🤍 Te escribo mañana a las 18:00 para recordártelo 😊');
    expect(extra[2]!.at.toISOString()).toBe('2026-12-02T21:00:02.000Z');
  });

  it('un recordatorio sin hora explícita que cae de noche se corre a las 09:00', async () => {
    const t = await iniciar();
    t.ai.intents.rules['después'] = 'pago_mas_tarde';
    await hastaUrgencia(t);
    await t.clienta('después');
    t.ai.when.next.push({ at: new Date('2026-12-02T02:00:00Z'), explicitTime: false }); // 23:00 local
    await t.clienta('esta noche');
    expect(t.aClienta().at(-1)!.text).toBe('¡Perfecto! 🤍 Te escribo mañana en la mañana para recordártelo 😊'); // corrido a las 09:00
    await t.advance(24 * 60 * MIN);
    const recordatorio = t.aClienta().find((m) => label(m) === 'recordatorio')!;
    expect(recordatorio.at.toISOString()).toBe('2026-12-02T12:00:02.000Z'); // 09:00 local
  });

  it('un recordatorio con hora explícita se respeta aunque caiga en silencio', async () => {
    const t = await iniciar();
    t.ai.intents.rules['después'] = 'pago_mas_tarde';
    await hastaUrgencia(t);
    await t.clienta('después');
    t.ai.when.next.push({ at: new Date('2026-12-02T02:00:00Z'), explicitTime: true }); // 23:00 local
    await t.clienta('a las 23');
    await t.advance(24 * 60 * MIN);
    const recordatorio = t.aClienta().find((m) => label(m) === 'recordatorio')!;
    expect(recordatorio.at.toISOString()).toBe('2026-12-02T02:00:02.000Z');
  });

  it('durante la secuencia inicial no se evalúan intenciones (se guardan)', async () => {
    const t = await iniciar();
    t.ai.intents.rules['ya pagué'] = 'ya_pague';
    await t.clienta('quiero coser');
    await t.advance(2 * S);
    await t.clienta('ya pagué');
    await t.advance(8 * S);
    await t.clienta('sí');
    await t.advance(40 * MIN);
    expect(t.labels()).toEqual([...SECUENCIA_INICIAL, 'seguimiento_30']);
    expect(t.ai.intents.calls).toHaveLength(0);
  });

  it('un «no» escrito durante los primeros mensajes corta el flujo al llegar a «¿Te lo mando?»', async () => {
    const t = await iniciar();
    await t.clienta('quiero coser');
    await t.advance(2 * S);
    await t.clienta('No me interesa, gracias');
    await t.advance(40 * MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL.slice(0, 6));
    expect(t.run()).toMatchObject({ status: 'lost', end_reason: 'dijo_que_no' });
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['dijo que no']);
    expect(t.ai.intents.calls).toHaveLength(0);
  });
});

describe('flujo de costura: comprobantes', () => {
  it('comprobante válido: "Si paga" con los 3 PDF, etiqueta pagado y sin seguimiento', async () => {
    const t = await iniciar();
    await hastaUrgencia(t);
    t.ai.receipts.next.push({ status: 'valid', amount: 10000 });
    await t.imagen();
    await t.advance(60 * MIN);
    expect(t.labels().slice(SECUENCIA_INICIAL.length)).toEqual(SI_PAGA);
    const docs = t.aClienta().slice(-3).map((m) => m.fileName);
    expect(docs).toEqual(['Hecho en Casa para los Tuyos.pdf', 'Tu Rincón de Costura.pdf', 'Navidad Hecha en Casa.pdf']);
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['pagado']);
    expect(t.run()).toMatchObject({ status: 'paid', end_reason: 'secuencia_terminada' });
  });

  it('al terminar de enviar «Si paga» el chat queda con la etiqueta «Pagado» de WhatsApp Business', async () => {
    const t = await iniciar();
    t.a.labels.push({ id: '1', name: 'Nuevo cliente', deleted: false }, { id: '4', name: 'Pagado', deleted: false });
    await hastaUrgencia(t);
    t.ai.receipts.next.push({ status: 'valid', amount: 10000 });
    await t.imagen();
    await t.advance(60 * MIN);
    expect(t.a.labelsOf(`${CLIENTA.lid}@lid`)).toEqual(['Pagado']);
    expect(t.a.labels).toHaveLength(2); // usó la que ya había, no creó otra
    const ev = listFlowEvents(t.db, 'ventas', t.run().id).find((e) => e.event === 'wa_label');
    expect(JSON.parse(ev!.detail_json!)).toEqual({ etiqueta: 'pagado', creada: false });
  });

  it('si el número no tiene la etiqueta la crea; si no es WhatsApp Business, igual termina como pagada', async () => {
    const t = await iniciar();
    await hastaUrgencia(t);
    t.ai.receipts.next.push({ status: 'valid' });
    await t.imagen();
    await t.advance(60 * MIN);
    expect(t.a.labels).toEqual([{ id: '1', name: 'Pagado', deleted: false }]);
    expect(t.a.labelsOf(`${CLIENTA.lid}@lid`)).toEqual(['Pagado']);

    const u = await iniciar();
    u.a.noBusiness = true;
    await hastaUrgencia(u);
    u.ai.receipts.next.push({ status: 'valid' });
    await u.imagen();
    await u.advance(60 * MIN);
    expect(u.run()).toMatchObject({ status: 'paid' });
    const ev = listFlowEvents(u.db, 'ventas', u.run().id).find((e) => e.event === 'wa_label_failed');
    expect(JSON.parse(ev!.detail_json!)).toMatchObject({ motivo: 'el número no es de WhatsApp Business' });
  });

  it('comprobante válido días después del seguimiento (sin límite de fecha)', async () => {
    const t = await iniciar();
    await hastaUrgencia(t);
    await t.advance(3 * 24 * 60 * MIN);
    t.ai.receipts.next.push({ status: 'valid' });
    await t.imagen();
    await t.advance(MIN);
    expect(t.labels().slice(SECUENCIA_INICIAL.length)).toEqual(['seguimiento_30', ...SI_PAGA]);
  });

  it('comprobante dudoso: etiqueta revisar, avisa al chat "Yo" y no envía el seguimiento', async () => {
    const t = await iniciar();
    await hastaUrgencia(t);
    t.ai.receipts.next.push({ status: 'doubtful', reason: 'destinatario distinto' });
    await t.imagen();
    await t.advance(60 * MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL);
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['revisar']);
    expect(t.alYo().map((m) => m.text)).toEqual(['⚠️ Comprobante por revisar: Ana (+56 9 1111 1111)\nMotivo: destinatario distinto']);
    expect(t.run().status).toBe('waiting_payment');
  });

  it('comprobante en PDF: se guarda el archivo, se registra el pago y se envía "Si paga"', async () => {
    const t = await iniciar();
    await hastaUrgencia(t);
    t.ai.receipts.next.push({ status: 'valid', amount: 7000, operationNumber: 'OP-1', recipientMatch: 'rut' });
    const pdf = await t.a.simulateMessage({
      contact: CLIENTA, type: 'document', mimetype: 'application/pdf', fileName: 'comprobante.pdf', media: Buffer.from('%PDF-1.4'),
    });
    await t.advance(MIN);
    expect(t.labels().slice(SECUENCIA_INICIAL.length)).toEqual(SI_PAGA);
    expect(t.ai.receipts.calls[0]).toMatchObject({ media: { mimetype: 'application/pdf' }, account: BANCO_PRUEBA });
    const guardado = listMessages(t.db, 'ventas', t.contacto().id).find((m) => m.wa_message_id === pdf.id)!;
    expect(guardado.media_path).toMatch(/recibidos[/\\].+\.pdf$/);
    expect(readFileSync(guardado.media_path!, 'utf8')).toBe('%PDF-1.4');
    expect(listPayments(t.db, 'ventas')).toEqual([
      expect.objectContaining({ amount: 7000, operation_number: 'OP-1', status: 'valid', recipient_match: 'rut' }),
    ]);
  });

  it('con datos de cuenta propios del flujo, el comprobante se revisa con ellos y {{banco}} los muestra', async () => {
    const t = await iniciar();
    const cuenta = 'Banco de Chile · Cuenta Vista\nN° 99887766\nTitular: Leo Soto\nRUT 11.111.111-1';
    saveFlowBank(t.setupFor('ventas').accountDir, 'costura', cuenta);
    await t.pedir();
    await t.advance(20 * S);
    expect(t.run().status).toBe('waiting_payment');
    expect(t.aClienta().map((m) => m.text ?? '').find((x) => x.includes('99887766'))).toBeDefined();
    expect(t.aClienta().some((m) => (m.text ?? '').includes(BANCO_PRUEBA))).toBe(false);
    t.ai.receipts.next.push({ status: 'valid', amount: 5000 });
    await t.imagen();
    await t.advance(MIN);
    expect(t.ai.receipts.calls[0]).toMatchObject({ account: cuenta });
    expect(t.labels().slice(SECUENCIA_INICIAL.length)).toEqual(SI_PAGA);

    // Sin datos propios vuelve a los de la cuenta (banco.txt).
    saveFlowBank(t.setupFor('ventas').accountDir, 'costura', '  ');
    await t.pedir(CLIENTA2);
    await t.advance(20 * S);
    t.ai.receipts.next.push({ status: 'valid' });
    await t.imagen(CLIENTA2);
    await t.advance(MIN);
    expect(t.ai.receipts.calls.at(-1)).toMatchObject({ account: BANCO_PRUEBA });
  });

  it('un comprobante con el número de operación de otra clienta queda dudoso', async () => {
    const t = await iniciar();
    await hastaUrgencia(t);
    t.ai.receipts.next.push({ status: 'valid', amount: 5000, operationNumber: '555' });
    await t.imagen();
    await t.advance(MIN);

    await t.pedir(CLIENTA2);
    await t.advance(20 * S);
    t.ai.receipts.next.push({ status: 'valid', amount: 5000, operationNumber: '555' });
    await t.imagen(CLIENTA2);
    await t.advance(MIN);
    const bea = findContactByPhone(t.db, 'ventas', CLIENTA2.phone)!;
    expect(listContactTags(t.db, 'ventas', bea.id)).toEqual(['revisar']);
    expect(t.alYo().at(-1)!.text).toBe(
      '⚠️ Comprobante por revisar: Bea (+56 9 2222 2222)\nMotivo: número de operación 555 ya usado por otra clienta\nMonto: $5.000',
    );
    expect(listPayments(t.db, 'ventas').map((p) => p.status)).toEqual(['valid', 'doubtful']);
  });

  it('una imagen antes de los datos de transferencia solo se guarda', async () => {
    const t = await iniciar();
    await t.clienta('quiero coser');
    await t.imagen();
    expect(t.ai.receipts.calls).toHaveLength(0);
  });
});

describe('flujo de costura: horario de silencio', () => {
  it('la secuencia inicial se envía de noche, pero el seguimiento espera hasta las 09:00', async () => {
    const t = await iniciar({ clock: new FakeClock('2026-12-02T00:50:00Z') }); // 21:50 local
    await t.pedir();
    await t.advance(12 * 60 * MIN);
    expect(t.labels()).toEqual([...SECUENCIA_INICIAL, 'seguimiento_30']);
    const seguimiento = t.aClienta().at(-1)!;
    expect(seguimiento.at.toISOString()).toBe('2026-12-02T12:00:02.000Z'); // 09:00 local
  });

  it('también responde a medianoche si la clienta escribe', async () => {
    const t = await iniciar({ clock: new FakeClock('2026-12-02T03:30:00Z') }); // 00:30 local
    await t.pedir();
    await t.advance(2 * MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL);
  });

  it('sin horario de silencio configurado, el seguimiento sale a los 30 min aunque sea de noche', async () => {
    const t = await iniciar({ clock: new FakeClock('2026-12-02T00:50:00Z'), silencio: null });
    await t.pedir();
    await t.advance(35 * MIN);
    expect(t.labels().at(-1)).toBe('seguimiento_30');
  });
});

describe('flujo de costura: reinicio del proceso', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  async function conArchivo() {
    const dir = mkdtempSync(path.join(tmpdir(), 'mensajes-db-'));
    dirs.push(dir);
    return path.join(dir, 'app.db');
  }

  it('retoma la secuencia donde iba, sin repetir pasos', async () => {
    const file = await conArchivo();
    const clock = new FakeClock('2026-12-01T15:00:00Z');
    const d = makeDataDir(['ventas'], { silencio: '22:00-09:00' });
    cleanups.push(d.cleanup);

    const s1 = setup({ db: openDatabase(file), clock, dataDir: d.dataDir });
    createConnection(s1.db, 'ventas', 'Ventas');
    await s1.manager.start('ventas');
    await s1.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'quiero coser' });
    await s1.advance(5 * S);
    const antes = s1.adapter('ventas').sent.map(label);
    expect(antes).toEqual(SECUENCIA_INICIAL.slice(0, 4));
    await s1.manager.stopAll(); // el proceso se cae
    s1.db.close();

    clock.advance(10 * MIN); // vuelve 10 minutos después (dentro de late_grace_min)
    const s2 = setup({ db: openDatabase(file), clock, dataDir: d.dataDir });
    await s2.manager.start('ventas');
    await s2.advance(10 * S); // termina la parte inicial y queda esperando la respuesta
    await s2.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'sí' });
    await s2.advance(40 * MIN);
    expect(s2.adapter('ventas').sent.map(label)).toEqual([...SECUENCIA_INICIAL.slice(4), 'seguimiento_30']);
    s2.db.close();
  });

  it('si estuvo caído más que late_grace_min, cancela y registra lo vencido', async () => {
    const file = await conArchivo();
    const clock = new FakeClock('2026-12-01T15:00:00Z');
    const d = makeDataDir(['ventas']);
    cleanups.push(d.cleanup);

    const s1 = setup({ db: openDatabase(file), clock, dataDir: d.dataDir });
    createConnection(s1.db, 'ventas', 'Ventas');
    await s1.manager.start('ventas');
    await s1.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'quiero coser' });
    await s1.advance(5 * S);
    await s1.manager.stopAll();
    s1.db.close();

    clock.advance(2 * 60 * MIN);
    const s2 = setup({ db: openDatabase(file), clock, dataDir: d.dataDir });
    await s2.manager.start('ventas');
    await s2.advance(40 * MIN);
    expect(s2.adapter('ventas').sent).toHaveLength(0);
    const contact = findContactByPhone(s2.db, 'ventas', CLIENTA.phone)!;
    expect(listRuns(s2.db, 'ventas', contact.id)[0]).toMatchObject({ status: 'cancelled', end_reason: 'atraso' });
    expect(listFlowEvents(s2.db, 'ventas').map((e) => e.event)).toContain('job_expired');
    s2.db.close();
  });

  it('un envío que falla se reintenta; si falla siempre, corta y avisa al chat "Yo"', async () => {
    const t = await iniciar();
    await t.clienta('quiero coser');
    t.a.failNextSends = 1;
    await t.advance(20 * S);
    const audio = t.aClienta()[1]!;
    expect(label(audio)).toBe('audio-apertura.ogg');
    expect(t.segundos(audio)).toBe(16); // falló al segundo 1 y salió en el reintento 15 s después
    expect(t.labels()).toEqual(SECUENCIA_INICIAL.slice(0, 4));

    const u = await iniciar({ conexiones: ['otra'] });
    await u.clienta('quiero coser', CLIENTA, 'otra');
    u.adapter('otra').failNextSends = 3;
    await u.advance(2 * MIN);
    expect(u.labels('otra')).toEqual(['bienvenida']);
    expect(u.alYo('otra').map((m) => m.text)).toEqual(['⚠️ No pude enviar "audio_apertura" a Ana (+56 9 1111 1111). Revisa la conexión.']);
  });
});

describe('comandos del chat "Yo": pausa', () => {
  it('#pausa lista los últimos chats y pausa el elegido; la clienta pausada no recibe nada', async () => {
    const t = await iniciar();
    await t.clienta('hola', CLIENTA2);
    t.clock.advance(MIN);
    await t.clienta('hola');
    await t.yo('#pausa');
    expect(t.alYo().at(-1)!.text!).toBe(
      '⏸️ ¿Qué chat pauso? Responde con su número (o varios: 1 3)\n\n1. Ana (+56 9 1111 1111)\n2. Bea (+56 9 2222 2222)',
    );
    await t.yo('1');
    expect(t.alYo().at(-1)!.text!).toBe('⏸️ Bot pausado hasta 02-12 12:01:\n• Ana (+56 9 1111 1111)');

    await t.clienta('quiero coser');
    await t.advance(5 * MIN);
    expect(t.aClienta()).toHaveLength(0);
    expect(listMessages(t.db, 'ventas', t.contacto().id).at(-1)!.body).toBe('quiero coser'); // guardado

    // La pausa expira sola (24 h por defecto).
    t.clock.advance(24 * 60 * MIN);
    await t.clienta('quiero coser');
    expect(t.labels()).toEqual(['bienvenida']);
  });

  it('#pausa 10 lista hasta 10 chats; #bot lista solo los pausados y reactiva', async () => {
    const t = await iniciar();
    for (let i = 0; i < 12; i++) {
      await t.clienta('hola', { lid: `1764000000001${String(i).padStart(2, '0')}`, phone: `569333333${String(i).padStart(2, '0')}` });
      t.clock.advance(S);
    }
    await t.yo('#pausa 10');
    expect(t.alYo().at(-1)!.text!.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(10);
    await t.yo('1, 3');
    expect(t.alYo().at(-1)!.text!.match(/•/g)).toHaveLength(2);

    await t.yo('#bot');
    const lista = t.alYo().at(-1)!.text!;
    expect(lista).toMatch(/^▶️ ¿Qué chat reactivo\?/);
    expect(lista.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(2);
    expect(lista).toContain('pausado hasta');
    await t.yo('2');
    expect(t.alYo().at(-1)!.text!).toMatch(/^▶️ Bot reactivado:\n• /);
    await t.yo('#bot');
    expect(t.alYo().at(-1)!.text!.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(1);
  });

  it('valida la respuesta y la lista vence a los 10 minutos', async () => {
    const t = await iniciar();
    await t.clienta('hola');
    await t.yo('#pausa');
    await t.yo('7');
    expect(t.alYo().at(-1)!.text!).toBe('Responde con un número del 1 al 1.');
    t.clock.advance(11 * MIN);
    const antes = t.alYo().length;
    await t.yo('1');
    expect(t.alYo()).toHaveLength(antes); // ya no hay lista pendiente: se ignora
    await t.yo('#bot');
    expect(t.alYo().at(-1)!.text!).toBe('No hay chats pausados.');
    await t.yo('#algo');
    expect(t.alYo().at(-1)!.text!).toMatch(/^Comandos:/);
  });

  it('lo que vence durante la pausa se descarta (seguimiento) y una pausa a mitad de secuencia la corta', async () => {
    const t = await iniciar();
    await hastaUrgencia(t);
    await t.yo('#pausa');
    await t.yo('1');
    await t.advance(40 * MIN);
    expect(t.labels()).toEqual(SECUENCIA_INICIAL);
    const seguimiento = listJobs(t.db, 'ventas', { runId: t.run().id }).find((j) => j.step_id === 'seguimiento_30')!;
    expect(seguimiento.status).toBe('discarded');
    expect(t.run().status).toBe('waiting_payment');

    await t.clienta('quiero coser', CLIENTA2);
    await t.advance(3 * S);
    await t.yo('#pausa');
    await t.yo('1'); // Bea es la más reciente
    await t.advance(5 * MIN);
    const bea = findContactByPhone(t.db, 'ventas', CLIENTA2.phone)!;
    expect(t.a.sent.filter((m) => m.chatId === `${CLIENTA2.lid}@lid`).map(label)).toEqual(SECUENCIA_INICIAL.slice(0, 2));
    expect(listRuns(t.db, 'ventas', bea.id)[0]).toMatchObject({ status: 'cancelled', end_reason: 'pausa' });
  });
});

describe('aislamiento entre conexiones', () => {
  it('dos conexiones con el mismo flujo y la misma clienta no se mezclan', async () => {
    const t = await iniciar({ conexiones: ['ventas', 'otra'] });
    await t.clienta('quiero coser', CLIENTA, 'ventas');
    await t.advance(30 * S);
    await t.pedir(CLIENTA, 'otra');
    await t.yo('#pausa', 'ventas');
    await t.yo('1', 'ventas');
    await t.advance(40 * MIN);

    // "ventas" quedó pausada en la espera (al vencer con el bot pausado, se cierra); "otra" siguió completa.
    expect(t.labels('ventas')).toEqual(SECUENCIA_INICIAL.slice(0, 6));
    expect(t.labels('otra')).toEqual([...SECUENCIA_INICIAL, 'seguimiento_30']);
    const enVentas = findContactByPhone(t.db, 'ventas', CLIENTA.phone)!;
    const enOtra = findContactByPhone(t.db, 'otra', CLIENTA.phone)!;
    expect(enVentas.id).not.toBe(enOtra.id);
    expect(listRuns(t.db, 'ventas').map((r) => [r.status, r.end_reason])).toEqual([['cancelled', 'pausa']]);
    expect(listRuns(t.db, 'otra').map((r) => r.status)).toEqual(['waiting_payment']);
    expect(listJobs(t.db, 'otra').every((j) => j.connection_id === 'otra')).toBe(true);
    expect(t.alYo('otra')).toHaveLength(0);
  });
});
