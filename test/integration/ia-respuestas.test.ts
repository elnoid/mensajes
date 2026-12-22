import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replySystem } from '../../src/ai/claude-replies.js';
import { renderText } from '../../src/flows/schema.js';
import { aiContextHash, getActiveAiContext, listAiContextVersions, savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { getAiSettings, setAiStage, setPanelUserAiAllowed } from '../../src/db/repos/ai-settings.js';
import { listFlowEvents } from '../../src/db/repos/events.js';
import { createPanelUser, setConnectionOwner } from '../../src/db/repos/panel-users.js';
import type { DB } from '../../src/db/database.js';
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
import { CLIENTA, setup, type SetupOptions } from '../helpers.js';

const S = 1000;
const MIN = 60 * S;
const RESPUESTA = { respond: true, reply: '¡Hola! Escríbenos "Quiero coser" y te mandamos todo 🧵', needsHuman: false, humanReason: null };

const cleanups: (() => void)[] = [];

/** Cuenta del panel que guarda un contexto (para created_by). */
const usuaria = (db: DB) => createPanelUser(db, { username: 'ana', name: 'Ana', passwordHash: 'x', status: 'active', at: new Date() }).id;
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

/**
 * Lleva a la clienta hasta «Esperando aporte» (la IA ve el "sí" y, con el simulado, no responde) y deja
 * en cero las llamadas a la IA. Devuelve cuántos mensajes le mandó el flujo.
 */
async function esperandoAporte(t: Awaited<ReturnType<typeof iniciar>>): Promise<number> {
  await t.clienta('Quiero coser');
  await t.advance(20 * S);
  await t.clienta('sí');
  await t.advance(2 * MIN);
  t.ai.replies.calls.length = 0;
  return t.aClienta().length;
}

describe('respuestas de la IA', () => {
  it('sin flujo no responde; en el flujo responde con su prompt y la conversación', async () => {
    const t = await iniciar();
    expect(getConnection(t.db, 'ventas')).toMatchObject({ ai_prompt: 'costura' });
    expect(getActiveAiContext(t.db, null, 'costura')).toMatchObject({ flow_name: 'costura', version: 1, source: 'archivo' });
    expect(getActiveAiContext(t.db, null, null)).toBeUndefined();
    await t.clienta('hola, ¿de qué se trata?');
    await t.advance(MIN);
    expect(t.ai.replies.calls).toHaveLength(0);
    expect(listFlowEvents(t.db, 'ventas').map((e) => e.event)).toContain('ai_reply_no_context');

    const antes = await esperandoAporte(t);
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('¿los moldes vienen en tamaño real?');
    await t.advance(7 * S);
    expect(t.ai.replies.calls).toHaveLength(0); // espera 8 s por si escribe más
    await t.advance(10 * S);

    const call = t.ai.replies.calls[0]!;
    expect(call.prompt).toContain('18 Proyectos de Costura para tu Hogar');
    expect(call.prompt).toContain(BANCO_PRUEBA); // {{banco}} resuelto
    expect(call).toMatchObject({ contactName: 'Ana', timeZone: 'America/Santiago' });
    expect(call.history.at(-1)).toMatchObject({ from: 'clienta', text: '¿los moldes vienen en tamaño real?' });

    expect(t.aClienta().slice(antes).map((m) => m.text)).toEqual([RESPUESTA.reply]);
    expect(t.a.presences.at(-1)).toMatchObject({ presence: 'composing' });
    expect(listMessages(t.db, 'ventas').at(-1)).toMatchObject({ direction: 'out', sent_by: 'ai', body: RESPUESTA.reply });
    const ev = listFlowEvents(t.db, 'ventas').filter((e) => e.event === 'ai_reply').at(-1)!;
    expect(JSON.parse(ev.detail_json!)).toMatchObject({ contexto: { de: 'flujo', flujo: 'costura', version: 1 } });
  });

  it('agrupa mensajes seguidos y responde una sola vez', async () => {
    const t = await iniciar();
    const antes = await esperandoAporte(t);
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('oye');
    await t.advance(3 * S);
    await t.clienta('vi el anuncio');
    await t.advance(5 * S);
    await t.clienta('¿cuánto cuesta?');
    await t.advance(20 * S);
    expect(t.ai.replies.calls).toHaveLength(1);
    expect(t.ai.replies.calls[0]!.history.slice(-3).map((l) => l.text)).toEqual(['oye', 'vi el anuncio', '¿cuánto cuesta?']);
    expect(t.aClienta()).toHaveLength(antes + 1);
  });

  it('«más tarde»: responde la IA con el prompt, sin preguntar cuándo ni seguimientos', async () => {
    const t = await iniciar();
    t.ai.intents.rules['lo veo más tarde'] = 'pago_mas_tarde';
    const antes = await esperandoAporte(t);
    for (let i = 0; i < 2; i++) {
      t.ai.replies.next.push({ ...RESPUESTA, reply: '¡Dale, tranquila! 🤍' });
      await t.clienta('lo veo más tarde');
      await t.advance(MIN);
    }
    await t.advance(120 * MIN);
    expect(t.aClienta().slice(antes).map((m) => m.text)).toEqual(['¡Dale, tranquila! 🤍', '¡Dale, tranquila! 🤍']);
    expect(listRuns(t.db, 'ventas')[0]).toMatchObject({ status: 'waiting_payment' });
    expect(listFlowEvents(t.db, 'ventas').map((e) => e.event)).toContain('intent:pago_mas_tarde');
  });

  it('«más tarde» pidiendo que se lo recuerden: pregunta cuándo; si no dice fecha, contesta la IA', async () => {
    const t = await iniciar();
    t.ai.intents.rules['después, ¿me lo recuerdas?'] = 'pago_mas_tarde';
    const antes = await esperandoAporte(t);
    await t.clienta('después, ¿me lo recuerdas?');
    await t.advance(MIN);
    expect(t.aClienta().slice(antes).map((m) => m.text)).toEqual(['¡Claro, tranquila! 🤍 ¿Cuándo te acomoda que te lo recuerde?']);
    t.ai.when.next.push(null);
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('¿los moldes son a tamaño real?');
    await t.advance(MIN);
    expect(t.aClienta().at(-1)!.text).toBe(RESPUESTA.reply);
    expect(listRuns(t.db, 'ventas')[0]).toMatchObject({ status: 'asking_when' });
    t.ai.when.next.push({ at: new Date(t.clock.now().getTime() + 60 * MIN), explicitTime: true });
    await t.clienta('en una hora');
    expect(t.aClienta().at(-1)!.text).toContain('para recordártelo');
  });

  it('con el momento apagado, «más tarde» sigue preguntando cuándo', async () => {
    const t = await iniciar();
    t.ai.intents.rules['más tarde'] = 'pago_mas_tarde';
    const antes = await esperandoAporte(t);
    setAiStage(t.db, null, 'costura', 'waiting_payment', false);
    await t.clienta('más tarde');
    expect(t.aClienta().slice(antes).map((m) => m.text)).toEqual(['¡Claro, tranquila! 🤍 ¿Cuándo te acomoda que te lo recuerde?']);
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
    const antes = await esperandoAporte(t);
    t.ai.replies.next.push({ respond: true, reply: 'Déjame revisarlo y te cuento 🤍', needsHuman: true, humanReason: 'pregunta por envío a domicilio' });
    await t.clienta('¿hacen envíos del libro impreso a Temuco?');
    await t.advance(10 * S);
    expect(t.aClienta().slice(antes).map((m) => m.text)).toEqual(['Déjame revisarlo y te cuento 🤍']);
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
    const antes = await esperandoAporte(t);
    t.ai.replies.next.push(null, null, null);
    await t.clienta('hola');
    await t.advance(20 * S);
    await t.clienta('¿hola?');
    await t.advance(20 * S);
    expect(t.aClienta()).toHaveLength(antes);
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

  it('sin "ia" en config.json el flujo no tiene prompt y la IA no responde hasta que se escribe uno', async () => {
    const t = await iniciar({ ia: null });
    await esperandoAporte(t);
    await t.clienta('¿qué venden?');
    await t.advance(MIN);
    expect(t.ai.replies.calls).toHaveLength(0);
    expect(listFlowEvents(t.db, 'ventas').map((e) => e.event)).toContain('ai_reply_no_context');

    // Con un prompt guardado en el flujo (desde el panel), responde con ese texto.
    savePanelAiContext(t.db, null, 'costura', 'Vendemos velas. Cuenta: {{banco}}', usuaria(t.db));
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('¿y qué más?');
    await t.advance(MIN);
    expect(t.ai.replies.calls[0]!.prompt).toBe(`Vendemos velas. Cuenta: ${BANCO_PRUEBA}`);
  });

  it('tras la migración 10, el archivo ya importado como contexto general no pisa lo editado en el panel', async () => {
    const t = await iniciar();
    const file = getActiveAiContext(t.db, null, 'costura')!.text;
    // Como quedó una base que venía con contexto general del archivo y una edición en el panel,
    // copiada al flujo por la migración: el flujo no tiene versiones de archivo propias.
    t.db.prepare('DELETE FROM ai_contexts').run();
    t.db
      .prepare(`INSERT INTO ai_contexts (owner_id, flow_name, version, text, hash, active, source) VALUES (NULL, NULL, 1, ?, ?, 0, 'archivo')`)
      .run(file, aiContextHash(file));
    const ana = usuaria(t.db);
    savePanelAiContext(t.db, null, null, 'Editado en el panel', ana);
    savePanelAiContext(t.db, null, 'costura', 'Editado en el panel', ana);
    await t.manager.stop('ventas');
    await t.manager.start('ventas');
    expect(getActiveAiContext(t.db, null, 'costura')).toMatchObject({ text: 'Editado en el panel', version: 1 });
  });

  it('importa el "ia" de config.json como prompt del flujo: después manda lo guardado en el panel', async () => {
    const t = await iniciar({ ia: { limite_diario: 7 } });
    const prompt = getActiveAiContext(t.db, null, 'costura')!;
    expect(prompt).toMatchObject({ version: 1, source: 'archivo', flow_name: 'costura' });
    expect(prompt.text).toBe(readFileSync(path.resolve('prompts', 'costura.md'), 'utf8').replace(/\r\n?/g, '\n').trimEnd());
    expect(getAiSettings(t.db, null)).toEqual({ enabled: true, dailyLimit: 7, saved: true });

    // Se edita en el panel y se reinicia el número: el archivo no cambió, así que sigue lo del panel.
    savePanelAiContext(t.db, null, 'costura', 'Prompt editado en el panel', usuaria(t.db));
    await t.manager.stop('ventas');
    await t.manager.start('ventas');
    expect(listAiContextVersions(t.db, null, 'costura')).toHaveLength(2);
    expect(getActiveAiContext(t.db, null, 'costura')).toMatchObject({ version: 2, source: 'panel' });
    expect(getActiveAiContext(t.db, null, null)).toBeUndefined();
  });

  it('no responde en los momentos que la cuenta apagó', async () => {
    const t = await iniciar();
    setAiStage(t.db, null, 'costura', 'waiting_payment', false);
    t.ai.intents.rules['ya pagué'] = 'ya_pague';
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    await t.clienta('sí'); // se revisa al terminar la secuencia: ya está esperando el aporte (apagado)
    await t.advance(2 * MIN);
    await t.clienta('me encantó');
    await t.advance(MIN);
    expect(t.ai.replies.calls).toHaveLength(0);
    expect(listFlowEvents(t.db, 'ventas').filter((e) => e.event === 'ai_reply_stage_off').map((e) => JSON.parse(e.detail_json!))).toEqual([
      { flujo: 'costura', momento: 'waiting_payment' },
      { flujo: 'costura', momento: 'waiting_payment' },
    ]);
    setAiStage(t.db, null, 'costura', 'waiting_payment', true);
    await t.clienta('¿los moldes vienen en tamaño real?');
    await t.advance(MIN);
    expect(t.ai.replies.calls).toHaveLength(1);
    // Las intenciones y comprobantes siguen con IA: "ya pagué" lo maneja el flujo.
    await t.clienta('ya pagué');
    await t.advance(20 * S);
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toContain('dice que pagó');
  });

  it('sin permiso del administrador usa el respaldo sin IA (comprobantes dudosos)', async () => {
    const t = await iniciar();
    const duena = usuaria(t.db);
    setConnectionOwner(t.db, 'ventas', duena);
    setPanelUserAiAllowed(t.db, duena, false);
    t.ai.receipts.next.push({ status: 'valid', amount: 10000 });
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    await t.clienta('sí');
    await t.advance(2 * MIN);
    await t.a.simulateMessage({ contact: CLIENTA, type: 'image', mimetype: 'image/jpeg', media: Buffer.from('jpg') });
    await t.advance(MIN);
    expect(t.ai.receipts.calls).toHaveLength(0);
    expect(t.ai.replies.calls).toHaveLength(0);
    expect(listContactTags(t.db, 'ventas', t.contacto().id)).toContain('revisar');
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

    // Costura recibe exactamente las mismas instrucciones que antes de pasar el prompt a la base.
    const costura = readFileSync(path.resolve('prompts', 'costura.md'), 'utf8').replace(/\r\n?/g, '\n').trimEnd();
    const reply = claude.requests.find((r) => r.kind === 'reply')!;
    expect(reply.system).toBe(replySystem(renderText(costura, { banco: BANCO_PRUEBA })));
  });

  it('límite diario de respuestas: avisa una sola vez', async () => {
    const claude = new FakeClaudeClient();
    claude.handlers.reply = () => ({ respond: true, reply: 'ok 😊', needs_human: false, human_reason: null });
    const t = await iniciar({ claude, ia: { limite_diario: 3 } });
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    await t.clienta('sí'); // la IA le responde: 1 de 3
    await t.advance(2 * MIN);
    const antes = t.aClienta().length;
    for (const texto of ['a', 'b', 'c', 'd']) {
      await t.clienta(texto);
      await t.advance(20 * S);
    }
    expect(t.aClienta()).toHaveLength(antes + 2);
    expect(t.alYo().map((m) => m.text)).toEqual([
      '🔇 Ana (+56 9 1111 1111) superó 3 respuestas automáticas en 24 h. La IA no le responde hasta mañana; revisa el chat.',
    ]);
    t.clock.advance(24 * 60 * MIN);
    await t.clienta('e');
    await t.advance(20 * S);
    expect(t.aClienta()).toHaveLength(antes + 3);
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

describe('clave de la API de la dueña', () => {
  it('sin clave no se llama a la IA y el flujo sigue; al conectarla responde sin reiniciar', async () => {
    let conClave = false;
    const claude = new FakeClaudeClient();
    claude.handlers.intent = () => ({ intent: 'otro' });
    claude.handlers.reply = () => RESPUESTA;
    const s = await iniciar({ claude, aiReady: () => conClave });
    await s.clienta('quiero coser');
    await s.advance(2 * MIN);
    await s.clienta('¿hacen envíos?');
    await s.advance(5 * MIN);
    expect(s.aClienta().length).toBeGreaterThan(0);
    expect(claude.requests).toHaveLength(0);
    conClave = true;
    await s.clienta('¿es impreso?');
    await s.advance(5 * MIN);
    expect(claude.requests.length).toBeGreaterThan(0);
  });
});
