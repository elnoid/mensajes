import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createConnection } from '../../src/db/repos/connections.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listFlowEvents } from '../../src/db/repos/events.js';
import { listRuns } from '../../src/db/repos/runs.js';
import { listContactTags } from '../../src/db/repos/tags.js';
import { findWaLabel, listWaLabels, upsertWaLabel } from '../../src/db/repos/wa-labels.js';
import { parseFlowDefinition } from '../../src/flows/loader.js';
import { waLabelProblems } from '../../src/panel/queries.js';
import { FLOWS_DIR, makeDataDir } from '../fixtures.js';
import { CLIENTA, setup } from '../helpers.js';

const S = 1000;
const MIN = 60 * S;
const CHAT = `${CLIENTA.lid}@lid`;

/** costura.json con etiquetas de WhatsApp en cada caso (los textos no cambian). */
function costuraConEtiquetas(): Record<string, unknown> {
  const flow = JSON.parse(readFileSync(path.join(FLOWS_DIR, 'costura.json'), 'utf8')) as {
    receipt: { valid: Record<string, unknown>; doubtful: Record<string, unknown> };
    intents: Record<string, Record<string, unknown>>;
    sequences: Record<string, { steps: Record<string, unknown>[] }>;
  };
  flow.receipt.valid.wa_label = 'Pagado';
  flow.receipt.doubtful.wa_label = 'Revisar pago';
  flow.intents.no_me_interesa!.wa_label = 'Perdida';
  const espera = flow.sequences.inicio!.steps.find((s) => s.id === 'espera_respuesta')!;
  espera.timeout_wa_label = 'Sin respuesta';
  return flow;
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

async function iniciar(opts: { timeoutMs?: number } = {}) {
  const d = makeDataDir(['ventas'], { silencio: null });
  const flowsDir = mkdtempSync(path.join(tmpdir(), 'mensajes-flows-'));
  writeFileSync(path.join(flowsDir, 'costura.json'), JSON.stringify(costuraConEtiquetas()));
  cleanups.push(d.cleanup, () => rmSync(flowsDir, { recursive: true, force: true }));
  const s = setup({ dataDir: d.dataDir, flowsDir, ...(opts.timeoutMs ? { waLabels: { retryDelayMs: 0, timeoutMs: opts.timeoutMs } } : {}) });
  createConnection(s.db, 'ventas', 'ventas');
  await s.manager.start('ventas');
  const a = () => s.adapter('ventas');
  const contacto = () => findContactByPhone(s.db, 'ventas', CLIENTA.phone)!;
  const run = () => listRuns(s.db, 'ventas', contacto().id).at(-1)!;
  const clienta = (text: string) => a().simulateMessage({ contact: CLIENTA, text, pushName: 'Ana' });
  const settle = () => s.manager.engine('ventas')!.waLabels.settle();
  const eventos = () =>
    listFlowEvents(s.db, 'ventas')
      .filter((e) => e.event === 'wa_label')
      .map((e) => JSON.parse(e.detail_json!) as { etiqueta: string; resultado: string; error?: string });
  /** Disparador, "sí" a los 8 s y la secuencia completa: queda esperando el aporte. */
  const hastaUrgencia = async () => {
    await clienta('Hola! Quiero coser 😊');
    await s.advance(8 * S);
    await clienta('sí');
    await s.advance(20 * S);
    expect(run().status).toBe('waiting_payment');
  };
  const pagar = async () => {
    s.ai.receipts.next.push({ status: 'valid', amount: 5000 });
    await a().simulateMessage({ contact: CLIENTA, type: 'image' });
    await s.advance(MIN);
    await settle();
  };
  return { ...s, a, contacto, run, clienta, settle, eventos, hastaUrgencia, pagar };
}

describe('etiquetas de WhatsApp Business', () => {
  it('comprobante válido: pone "Pagado" en el chat además de la etiqueta interna', async () => {
    const t = await iniciar();
    await t.a().simulateLabel({ id: '7', name: 'Pagado' });
    await t.hastaUrgencia();
    await t.pagar();

    expect(t.a().chatLabels.get(CHAT)).toEqual(new Set(['7']));
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['pagado']);
    expect(t.eventos()).toEqual([{ etiqueta: 'Pagado', resultado: 'ok', id: '7' }]);
    expect(t.run()).toMatchObject({ status: 'paid', end_reason: 'secuencia_terminada' });
  });

  it('reconoce la etiqueta predefinida "Pagado" aunque llegue sin nombre o en inglés', async () => {
    const t = await iniciar();
    await t.a().simulateLabel({ id: '4', name: '', predefinedId: '4' });
    await t.hastaUrgencia();
    await t.pagar();
    expect(t.a().chatLabels.get(CHAT)).toEqual(new Set(['4']));
  });

  it('si la etiqueta no existe en el teléfono no la crea, lo anota y el flujo sigue', async () => {
    const t = await iniciar();
    await t.a().simulateLabel({ id: '9', name: 'Pagado', deleted: true }); // existía pero la borraron
    await t.hastaUrgencia();
    await t.pagar();

    expect(t.a().labelCalls).toEqual([]);
    expect(t.eventos()).toEqual([{ etiqueta: 'Pagado', resultado: 'no_existe' }]);
    expect(t.run().status).toBe('paid');
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['pagado']);
    expect(waLabelProblems(t.db, 'ventas', new Date(0))).toEqual([{ etiqueta: 'Pagado', resultado: 'no_existe', veces: 1 }]);
  });

  it('si el número no es WhatsApp Business no hace ninguna llamada', async () => {
    const t = await iniciar();
    t.a().business = false;
    await t.a().simulateLabel({ id: '7', name: 'Pagado' });
    await t.hastaUrgencia();
    await t.pagar();
    expect(t.a().labelCalls).toEqual([]);
    expect(t.eventos()).toEqual([{ etiqueta: 'Pagado', resultado: 'no_business' }]);
    expect(t.run().status).toBe('paid');
  });

  it('un fallo pasajero se reintenta una vez', async () => {
    const t = await iniciar();
    await t.a().simulateLabel({ id: '7', name: 'Pagado' });
    t.a().failNextLabels = 1;
    await t.hastaUrgencia();
    await t.pagar();
    expect(t.a().labelCalls.map((c) => c.ok)).toEqual([false, true]);
    expect(t.eventos().map((e) => e.resultado)).toEqual(['ok']);
    expect(waLabelProblems(t.db, 'ventas', new Date(0))).toEqual([]);
  });

  it('si falla dos veces (sin clave de sincronización) lo anota y el flujo termina igual', async () => {
    const t = await iniciar();
    await t.a().simulateLabel({ id: '7', name: 'Pagado' });
    t.a().failNextLabels = 2;
    await t.hastaUrgencia();
    await t.pagar();
    expect(t.a().labelCalls.map((c) => c.ok)).toEqual([false, false]);
    expect(t.eventos()).toEqual([{ etiqueta: 'Pagado', resultado: 'error', error: 'App state key not present!' }]);
    expect(t.run()).toMatchObject({ status: 'paid', end_reason: 'secuencia_terminada' });
    expect(t.a().sent.filter((m) => m.chatId === CHAT && m.kind === 'document')).toHaveLength(6); // 3 + 3 PDF
  });

  it('una llamada que no responde se corta por tiempo y no bloquea el flujo', async () => {
    const t = await iniciar({ timeoutMs: 20 });
    await t.a().simulateLabel({ id: '7', name: 'Pagado' });
    t.a().setChatLabel = () => new Promise(() => {});
    await t.hastaUrgencia();
    await t.pagar();
    expect(t.eventos()).toEqual([{ etiqueta: 'Pagado', resultado: 'error', error: 'sin respuesta en 0 s' }]);
    expect(t.run().status).toBe('paid');
  });

  it('las etiquetas se guardan y sirven después de reiniciar la conexión', async () => {
    const t = await iniciar();
    await t.a().simulateLabel({ id: '7', name: 'Pagado' });
    await t.a().simulateLabel({ id: '8', name: 'Perdida' });
    await t.a().simulateLabel({ id: '8', name: '', deleted: false }); // un aviso sin nombre no borra el nombre
    await t.manager.stop('ventas');
    await t.manager.start('ventas'); // adaptador nuevo: no recuerda nada en memoria
    expect(listWaLabels(t.db, 'ventas').map((l) => [l.label_id, l.name])).toEqual([['7', 'Pagado'], ['8', 'Perdida']]);

    t.ai.intents.rules['no me interesa'] = 'no_me_interesa';
    await t.hastaUrgencia();
    await t.clienta('no me interesa');
    await t.advance(MIN);
    await t.settle();
    expect(t.a().chatLabels.get(CHAT)).toEqual(new Set(['8']));
    expect(t.run()).toMatchObject({ status: 'lost' });
  });

  it('sin respuesta en 7 días: etiqueta "Sin respuesta" en WhatsApp', async () => {
    const t = await iniciar();
    await t.a().simulateLabel({ id: '3', name: 'sin  respuesta ' }); // mayúsculas y espacios no importan
    await t.clienta('Quiero coser');
    await t.advance(8 * 24 * 60 * MIN);
    await t.settle();
    expect(t.run()).toMatchObject({ status: 'cancelled', end_reason: 'sin_respuesta' });
    expect(t.a().chatLabels.get(CHAT)).toEqual(new Set(['3']));
  });
});

describe('etiquetas de WhatsApp: nombres y esquema', () => {
  it('busca por nombre sin importar mayúsculas ni tildes, e ignora las borradas', async () => {
    const { db } = setup();
    createConnection(db, 'ventas', 'ventas');
    const at = new Date();
    upsertWaLabel(db, 'ventas', { id: '1', name: 'Revisión', deleted: false }, at);
    upsertWaLabel(db, 'ventas', { id: '2', name: 'Vieja', deleted: true }, at);
    expect(findWaLabel(db, 'ventas', 'revision')?.label_id).toBe('1');
    expect(findWaLabel(db, 'ventas', 'Vieja')).toBeNull();
    expect(findWaLabel(db, 'otra', 'Revisión')).toBeNull();
  });

  it('el flujo rechaza una etiqueta de WhatsApp vacía', () => {
    const flow = costuraConEtiquetas() as { receipt: { valid: Record<string, unknown> } };
    flow.receipt.valid.wa_label = '   ';
    const { issues } = parseFlowDefinition(flow);
    expect(issues).toEqual([{ path: 'receipt.valid.wa_label', message: 'escribe el nombre de la etiqueta de WhatsApp' }]);
    expect(parseFlowDefinition(costuraConEtiquetas()).issues).toEqual([]);
  });
});
