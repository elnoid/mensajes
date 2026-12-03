import { afterEach, describe, expect, it } from 'vitest';
import { FakeClaudeClient } from '../../src/ai/fakes.js';
import { listAiCalls } from '../../src/db/repos/ai-calls.js';
import { createConnection, getConnection } from '../../src/db/repos/connections.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listJobs } from '../../src/db/repos/jobs.js';
import { listMessages } from '../../src/db/repos/messages.js';
import { listRuns } from '../../src/db/repos/runs.js';
import { listContactTags } from '../../src/db/repos/tags.js';
import { selfChatJid } from '../../src/whatsapp/jid.js';
import { BANCO_PRUEBA, makeDataDir } from '../fixtures.js';
import { CLIENTA, CLIENTA2, setup, type SetupOptions } from '../helpers.js';

const S = 1000;
const MIN = 60 * S;
const RESPUESTA = { respond: true, reply: '¡Hola! Escríbenos "Quiero coser" y te mandamos todo 🧵', needsHuman: false, humanReason: null };

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

async function iniciar(
  opts: Omit<SetupOptions, 'dataDir'> & { ia?: { limite_diario?: number } | null; conexiones?: { id: string; ia: boolean }[] } = {},
) {
  const conexiones = opts.conexiones ?? [{ id: 'ventas', ia: opts.ia !== null }];
  const dirs = conexiones.map((c) => makeDataDir([c.id], { silencio: '22:00-09:00', ...(c.ia ? { ia: opts.ia ?? {} } : {}) }));
  dirs.forEach((d) => cleanups.push(d.cleanup));
  // Un solo DATA_DIR: se copian las configuraciones a la primera carpeta.
  const { cpSync } = await import('node:fs');
  for (const d of dirs.slice(1)) cpSync(d.dataDir, dirs[0]!.dataDir, { recursive: true });
  const s = setup({ ...opts, dataDir: dirs[0]!.dataDir });
  for (const c of conexiones) {
    createConnection(s.db, c.id, c.id);
    await s.manager.start(c.id);
  }
  const id = conexiones[0]!.id;
  const a = s.adapter(id);
  const clienta = (text: string, contact = CLIENTA, conn = id) =>
    s.adapter(conn).simulateMessage({ contact, text, pushName: contact === CLIENTA ? 'Ana' : 'Bea' });
  const yo = (text: string, conn = id) => s.adapter(conn).simulateMessage({ contact: s.adapter(conn).self()!, text, fromMe: true });
  const aClienta = (contact = CLIENTA, conn = id) => s.adapter(conn).sent.filter((m) => m.chatId === `${contact.lid}@lid`);
  const alYo = (conn = id) => s.adapter(conn).sent.filter((m) => m.chatId === selfChatJid(s.adapter(conn).self()!));
  const contacto = (contact = CLIENTA, conn = id) => findContactByPhone(s.db, conn, contact.phone)!;
  return { ...s, a, clienta, yo, aClienta, alYo, contacto, t0: s.clock.now().getTime() };
}

describe('respuestas de la IA', () => {
  it('responde a alguien sin flujo, con el prompt de la conexión y la conversación', async () => {
    const t = await iniciar();
    expect(getConnection(t.db, 'ventas')).toMatchObject({ ai_enabled: 1, ai_prompt: 'costura' });
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('hola, ¿de qué se trata?');
    await t.advance(7 * S);
    expect(t.ai.replies.calls).toHaveLength(0); // espera 8 s por si escribe más
    await t.advance(10 * S);

    const call = t.ai.replies.calls[0]!;
    expect(call.prompt).toContain('18 Proyectos de Costura para tu Hogar');
    expect(call.prompt).toContain(BANCO_PRUEBA); // {{banco}} resuelto
    expect(call.situation).toMatch(/^Todavía no inicia el flujo/);
    expect(call).toMatchObject({ contactName: 'Ana', timeZone: 'America/Santiago' });
    expect(call.history.map((l) => [l.from, l.text])).toEqual([['clienta', 'hola, ¿de qué se trata?']]);

    expect(t.aClienta().map((m) => m.text)).toEqual([RESPUESTA.reply]);
    expect(t.a.presences.at(-1)).toMatchObject({ presence: 'composing' });
    expect(listMessages(t.db, 'ventas').at(-1)).toMatchObject({ direction: 'out', sent_by: 'ai', body: RESPUESTA.reply });
  });

  it('agrupa mensajes seguidos y responde una sola vez', async () => {
    const t = await iniciar();
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('hola');
    await t.advance(3 * S);
    await t.clienta('vi el anuncio');
    await t.advance(5 * S);
    await t.clienta('¿cuánto cuesta?');
    await t.advance(20 * S);
    expect(t.ai.replies.calls).toHaveLength(1);
    expect(t.ai.replies.calls[0]!.history.map((l) => l.text)).toEqual(['hola', 'vi el anuncio', '¿cuánto cuesta?']);
    expect(t.aClienta()).toHaveLength(1);
  });

  it('durante la secuencia no interrumpe: responde después del paso 15', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(2 * S);
    await t.clienta('¿los moldes vienen en tamaño real?');
    t.ai.replies.next.push({ ...RESPUESTA, reply: '¡Sí! Todos los moldes vienen a tamaño real 😊' });
    await t.advance(2 * MIN);

    const textos = t.aClienta().map((m) => m.text ?? m.file);
    const urgencia = textos.findIndex((x) => x?.startsWith('🎁 ¡Y eso no es todo!'));
    expect(textos[urgencia + 1]).toBe('¡Sí! Todos los moldes vienen a tamaño real 😊');
    const respuesta = t.aClienta()[urgencia + 1]!;
    expect((respuesta.at.getTime() - t.t0) / S).toBeGreaterThan(20); // después de la urgencia (paso 15)
    expect(t.ai.replies.calls).toHaveLength(1);
    expect(t.ai.replies.calls[0]!.situation).toMatch(/^Ya recibió todo el material/);
    const hist = t.ai.replies.calls[0]!.history;
    expect(hist.find((l) => l.text === '¿los moldes vienen en tamaño real?')).toMatchObject({ from: 'clienta' });
    expect(hist.filter((l) => l.from === 'negocio').every((l) => l.auto)).toBe(true);
  });

  it('la respuesta "sí" a "¿Te lo mando?" sigue la secuencia y la IA decide no responder', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    await t.clienta('sí!');
    await t.advance(2 * MIN);
    expect(t.ai.replies.calls).toHaveLength(1); // la IA lo ve, y por defecto (falso) no responde
    expect(listMessages(t.db, 'ventas').filter((m) => m.sent_by === 'ai')).toHaveLength(0);
  });

  it('si necesita una persona, responde y avisa al chat "Yo"', async () => {
    const t = await iniciar();
    t.ai.replies.next.push({ respond: true, reply: 'Déjame revisarlo y te cuento 🤍', needsHuman: true, humanReason: 'pregunta por envío a domicilio' });
    await t.clienta('¿hacen envíos del libro impreso a Temuco?');
    await t.advance(10 * S);
    expect(t.aClienta().map((m) => m.text)).toEqual(['Déjame revisarlo y te cuento 🤍']);
    expect(t.alYo().map((m) => m.text)).toEqual([
      '🙋 Ana (+56 9 1111 1111) necesita respuesta tuya.\nÚltimo mensaje: «¿hacen envíos del libro impreso a Temuco?»\nMotivo: pregunta por envío a domicilio',
    ]);
  });

  it('una intención la maneja el flujo; un mensaje "otro" lo responde la IA', async () => {
    const t = await iniciar();
    t.ai.intents.rules['ya pagué'] = 'ya_pague';
    await t.clienta('Quiero coser');
    await t.advance(8 * S);
    await t.clienta('sí');
    await t.advance(80 * S);
    const antes = t.ai.replies.calls.length; // la IA vio el "sí" (y decidió no responder)
    await t.clienta('ya pagué');
    await t.advance(20 * S);
    expect(t.ai.replies.calls).toHaveLength(antes);
    t.ai.replies.next.push({ ...RESPUESTA, reply: '¡Qué bueno que te gustó! 💖' });
    await t.clienta('me encantó el de los cojines');
    await t.advance(20 * S);
    expect(t.aClienta().at(-1)!.text).toBe('¡Qué bueno que te gustó! 💖');
    expect(t.ai.replies.calls.at(-1)!.situation).toContain('Dijo que ya pagó; se le pidió el comprobante.');
  });

  it('si la IA no está disponible, no responde y avisa como máximo una vez por hora', async () => {
    const t = await iniciar();
    t.ai.replies.next.push(null, null, null);
    await t.clienta('hola');
    await t.advance(20 * S);
    await t.clienta('¿hola?');
    await t.advance(20 * S);
    expect(t.aClienta()).toHaveLength(0);
    expect(t.alYo().map((m) => m.text)).toEqual([
      '⚠️ La IA no pudo responder a Ana (+56 9 1111 1111). Revisa el chat (y la clave o el saldo de la API).',
    ]);
    t.clock.advance(61 * MIN);
    await t.clienta('¿?');
    await t.advance(20 * S);
    expect(t.alYo()).toHaveLength(2);
  });

  it('si se pausa el chat antes de responder, la respuesta se descarta', async () => {
    const t = await iniciar();
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('hola');
    await t.yo('#pausa');
    await t.yo('1');
    await t.advance(20 * S);
    expect(t.aClienta()).toHaveLength(0);
    expect(t.ai.replies.calls).toHaveLength(0);
    expect(listJobs(t.db, 'ventas').find((j) => j.kind === 'ai_reply')?.status).toBe('discarded');
  });

  it('sin "ia" en config.json no responde nada', async () => {
    const t = await iniciar({ ia: null });
    await t.clienta('hola');
    await t.advance(MIN);
    expect(t.ai.replies.calls).toHaveLength(0);
    expect(getConnection(t.db, 'ventas')).toMatchObject({ ai_enabled: 0 });
  });

  it('aislamiento: la IA de una conexión no responde en otra', async () => {
    const t = await iniciar({ conexiones: [{ id: 'ventas', ia: true }, { id: 'otra', ia: false }] });
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('hola', CLIENTA2, 'otra');
    await t.clienta('hola', CLIENTA2, 'ventas');
    await t.advance(MIN);
    expect(t.ai.replies.calls.map((c) => c.connectionId)).toEqual(['ventas']);
    expect(t.adapter('otra').sent).toHaveLength(0);
    expect(t.aClienta(CLIENTA2, 'ventas')).toHaveLength(1);
  });
});

/** Flujo completo con los servicios de Claude reales sobre un cliente simulado (sin red). */
describe('con el cliente de Claude simulado', () => {
  it('intención, comprobante y respuesta pasan por Claude y quedan registrados con su costo', async () => {
    const claude = new FakeClaudeClient();
    const t = await iniciar({ claude });
    claude.handlers.intent = (req) => ({ intent: String(req.content).includes('ya hice') ? 'ya_pague' : 'otro' });
    claude.handlers.reply = () => ({ respond: true, reply: '¡Gracias! 💖', needs_human: false, human_reason: null });
    claude.handlers.receipt = () => ({
      is_receipt: true, successful: true, recipient_name: 'Titular Prueba', recipient_rut: '11.111.111-1',
      recipient_bank: 'Banco Prueba', recipient_account: null, amount: 10000, date: '01/12/2026', operation_number: 'A1',
    });

    await t.clienta('Quiero coser');
    await t.advance(8 * S);
    await t.clienta('sí');
    await t.advance(80 * S);
    await t.clienta('qué lindo todo');
    await t.advance(20 * S);
    await t.clienta('listo, ya hice la transferencia');
    await t.advance(20 * S);
    await t.a.simulateMessage({ contact: CLIENTA, type: 'image', mimetype: 'image/jpeg', media: Buffer.from('jpg') });
    await t.advance(MIN);

    const textos = t.aClienta().map((m) => m.text ?? m.fileName);
    expect(textos).toContain('¡Gracias! 💖');
    expect(textos).toContain('¡Gracias! 🤍 ¿Me envías el comprobante para confirmarlo?');
    expect(textos.slice(-3)).toEqual(['Hecho en Casa para los Tuyos.pdf', 'Tu Rincón de Costura.pdf', 'Navidad Hecha en Casa.pdf']);
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toEqual(['dice que pagó', 'pagado']);
    expect(listRuns(t.db, 'ventas')[0]!.status).toBe('paid');

    const calls = listAiCalls(t.db, 'ventas');
    expect(calls.map((c) => c.kind)).toEqual(['reply', 'intent', 'reply', 'intent', 'receipt']); // el primero: el "sí"
    expect(calls.every((c) => c.outcome === 'ok' && c.contactId === t.contacto().id && c.costUsd > 0)).toBe(true);
  });

  it('límite diario de respuestas: avisa una sola vez', async () => {
    const claude = new FakeClaudeClient();
    claude.handlers.reply = () => ({ respond: true, reply: 'ok 😊', needs_human: false, human_reason: null });
    const t = await iniciar({ claude, ia: { limite_diario: 2 } });
    for (const texto of ['a', 'b', 'c', 'd']) {
      await t.clienta(texto);
      await t.advance(20 * S);
    }
    expect(t.aClienta()).toHaveLength(2);
    expect(t.alYo().map((m) => m.text)).toEqual([
      '🔇 Ana (+56 9 1111 1111) superó 2 respuestas automáticas en 24 h. La IA no le responde hasta mañana; revisa el chat.',
    ]);
    t.clock.advance(24 * 60 * MIN);
    await t.clienta('e');
    await t.advance(20 * S);
    expect(t.aClienta()).toHaveLength(3);
  });

  it('si Claude falla, la intención usa palabras clave y el flujo sigue', async () => {
    const claude = new FakeClaudeClient();
    claude.handlers.intent = () => new Error('overloaded');
    claude.handlers.reply = () => new Error('overloaded');
    const t = await iniciar({ claude });
    await t.clienta('Quiero coser');
    await t.advance(8 * S);
    await t.clienta('sí');
    await t.advance(80 * S);
    await t.clienta('No me interesa');
    await t.advance(20 * S);
    expect(t.aClienta().at(-1)!.text).toMatch(/^¡Gracias por contarnos!/);
    expect(listRuns(t.db, 'ventas')[0]!.status).toBe('lost');
    expect(listAiCalls(t.db, 'ventas').map((c) => [c.kind, c.outcome])).toEqual([['reply', 'error'], ['intent', 'error']]);
  });
});
