import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replySystem } from '../../src/ai/claude-replies.js';
import { renderText } from '../../src/flows/schema.js';
import { aiContextHash, getActiveAiContext, listAiContextVersions, savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { getAiSettings, setPanelUserAiAllowed } from '../../src/db/repos/ai-settings.js';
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
  t.ai.replies.planCalls.length = 0;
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
    for (const texto of ['lo veo más tarde', '¿me lo recuerdas el viernes?']) t.ai.intents.rules[texto] = 'pago_mas_tarde';
    const antes = await esperandoAporte(t);
    for (const texto of ['lo veo más tarde', '¿me lo recuerdas el viernes?']) {
      t.ai.replies.next.push({ ...RESPUESTA, reply: '¡Dale, tranquila! 🤍' });
      await t.clienta(texto);
      await t.advance(MIN);
    }
    await t.advance(120 * MIN);
    expect(t.aClienta().slice(antes).map((m) => m.text)).toEqual(['¡Dale, tranquila! 🤍', '¡Dale, tranquila! 🤍']);
    expect(listRuns(t.db, 'ventas')[0]).toMatchObject({ status: 'waiting_payment' });
    expect(listFlowEvents(t.db, 'ventas').map((e) => e.event)).toContain('intent:pago_mas_tarde');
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

  it('ya no hay momentos: con prompt responde también después del flujo, aunque antes estuviera apagado', async () => {
    const t = await iniciar();
    t.db.prepare("INSERT INTO ai_stages_off (owner_id, flow_name, stage) VALUES (NULL, 'costura', 'waiting_payment')").run();
    const antes = await esperandoAporte(t);
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('¿los moldes vienen en tamaño real?');
    await t.advance(MIN);
    expect(t.aClienta()).toHaveLength(antes + 1);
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

describe('mensajes en medio del flujo', () => {
  /** Hasta la presentación: ya llegó la bienvenida y el flujo sigue enviando. */
  async function enPresentacion() {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(2 * S);
    return t;
  }
  const textos = (t: Awaited<ReturnType<typeof iniciar>>) => t.aClienta().map((m) => m.text ?? m.fileName ?? m.file);
  const total = (t: Awaited<ReturnType<typeof iniciar>>) => listMessages(t.db, 'ventas').filter((m) => m.sent_by === 'flow').length;

  it('si el flujo lo va a responder (el precio), la IA no escribe', async () => {
    const t = await enPresentacion();
    t.ai.replies.nextPlans.push('flujo');
    await t.clienta('¿cuánto vale?');
    await t.advance(2 * MIN);
    const plan = t.ai.replies.planCalls[0]!;
    expect(plan.history.at(-1)).toBeDefined();
    expect(plan.history.some((l) => l.text === '¿cuánto vale?')).toBe(true);
    // Ve lo que falta: los montos y los datos de pago, ya con la cuenta; no lo que ya se envió.
    expect(plan.upcoming.some((x) => x.includes('$15.000'))).toBe(true);
    expect(plan.upcoming.some((x) => x.includes(BANCO_PRUEBA))).toBe(true);
    expect(plan.upcoming.some((x) => x.startsWith('¡Hola! 👋'))).toBe(false);
    expect(t.ai.replies.planCalls).toHaveLength(1);
    expect(t.ai.replies.calls).toHaveLength(0);
    expect(listMessages(t.db, 'ventas').some((m) => m.sent_by === 'ai')).toBe(false);
    expect(listRuns(t.db, 'ventas')[0]!.status).toBe('waiting_payment');
  });

  it('una duda normal se responde al final del flujo, citando su mensaje', async () => {
    const t = await enPresentacion();
    await t.clienta('¿sirve para máquina antigua?');
    const id = listMessages(t.db, 'ventas').at(-1)!.wa_message_id;
    t.ai.replies.next.push({ ...RESPUESTA, reply: '¡Sí, sirve! 😊', replyTo: id });
    await t.advance(2 * MIN);
    expect(t.ai.replies.planCalls).toHaveLength(1);
    expect(textos(t).at(-1)).toBe('¡Sí, sirve! 😊');
    expect(textos(t).at(-2)).toMatch(/^🎁 ¡Y eso no es todo!/);
    expect(t.aClienta().at(-1)!.quote).toEqual({ id, text: '¿sirve para máquina antigua?' });
  });

  it('en un caso especial detiene el flujo, responde y después sigue sin perder ni repetir mensajes', async () => {
    const normal = await enPresentacion();
    normal.ai.replies.nextPlans.push('flujo');
    await normal.clienta('sí');
    await normal.advance(2 * MIN);

    const t = await enPresentacion();
    t.ai.replies.nextPlans.push('ahora');
    t.ai.replies.next.push({ ...RESPUESTA, reply: 'Tranquila, somos Anto y Leo 🤍' });
    await t.clienta('¿esto es una estafa?');
    await t.advance(2 * MIN);
    const i = textos(t).indexOf('Tranquila, somos Anto y Leo 🤍');
    expect(i).toBeGreaterThan(0);
    expect(textos(t).at(-1)).toMatch(/^🎁 ¡Y eso no es todo!/);
    expect(textos(t).filter((_, k) => k !== i)).toEqual(textos(normal));
    // El flujo retoma con una pausa, no pegado a la respuesta.
    expect(t.aClienta()[i + 1]!.at.getTime() - t.aClienta()[i]!.at.getTime()).toBeGreaterThanOrEqual(4 * S);
    expect(t.ai.replies.calls).toHaveLength(1);
    expect(t.ai.replies.calls[0]!.situation).toMatch(/^Está recibiendo/);
    expect(t.ai.replies.calls[0]!.upcoming!.length).toBeGreaterThan(0);
    expect(total(t)).toBe(total(normal));
  });

  it('si escribe otra cosa después de decidir «al final», se decide otra vez', async () => {
    const t = await iniciar();
    await t.clienta('Quiero coser');
    await t.advance(20 * S);
    await t.clienta('sí, ¿sirve para máquina antigua?');
    await t.advance(4 * S);
    expect(t.ai.replies.planCalls).toHaveLength(1);
    t.ai.replies.nextPlans.push('flujo');
    await t.clienta('ah, no importa');
    await t.advance(2 * MIN);
    expect(t.ai.replies.planCalls).toHaveLength(2);
    expect(t.ai.replies.calls).toHaveLength(0);
  });

  it('si la IA falla al decidir, contesta al final como siempre', async () => {
    const t = await enPresentacion();
    t.ai.replies.nextPlans.push(null);
    t.ai.replies.next.push(RESPUESTA);
    await t.clienta('¿sirve para máquina antigua?');
    await t.advance(2 * MIN);
    expect(textos(t).at(-1)).toBe(RESPUESTA.reply);
    expect(t.alYo()).toHaveLength(0);
  });

  it('no cita si responde justo debajo del mensaje', async () => {
    const t = await iniciar();
    await esperandoAporte(t);
    await t.clienta('¿sirve para máquina antigua?');
    t.ai.replies.next.push({ ...RESPUESTA, replyTo: listMessages(t.db, 'ventas').at(-1)!.wa_message_id });
    await t.advance(MIN);
    expect(t.aClienta().at(-1)).toMatchObject({ text: RESPUESTA.reply });
    expect(t.aClienta().at(-1)!.quote).toBeUndefined();
  });
});

/** Flujo completo con los servicios de Claude reales sobre un cliente simulado (sin red). */
describe('con el cliente de Claude simulado', () => {
  it('intención, comprobante y respuesta pasan por Claude y quedan registrados con su costo', async () => {
    const claude = new FakeClaudeClient();
    const t = await iniciar({ claude });
    claude.handlers.plan = () => ({ decision: 'al_final' });
    claude.handlers.intent = (req) => ({ intent: String(req.content).includes('ya hice') ? 'ya_pague' : 'otro' });
    claude.handlers.reply = () => ({ respond: true, reply: '¡Gracias! 💖', needs_human: false, human_reason: null, answers_message: 1 });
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
    expect(calls.map((c) => c.kind)).toEqual(['plan', 'reply', 'intent', 'reply', 'intent', 'receipt']); // los dos primeros: el "sí"
    expect(calls.every((c) => c.outcome === 'ok' && c.contactId === t.contacto().id && c.costUsd > 0)).toBe(true);

    // Costura recibe exactamente las mismas instrucciones que antes de pasar el prompt a la base.
    const costura = readFileSync(path.resolve('prompts', 'costura.md'), 'utf8').replace(/\r\n?/g, '\n').trimEnd();
    const reply = claude.requests.find((r) => r.kind === 'reply')!;
    expect(reply.system).toBe(replySystem(renderText(costura, { banco: BANCO_PRUEBA })));
  });

  it('una nota de voz en medio del flujo se contesta al final, aunque Claude decida callar', async () => {
    const claude = new FakeClaudeClient();
    claude.handlers.plan = () => ({ decision: 'flujo' });
    claude.handlers.reply = () => ({ respond: true, reply: '¿Me lo escribes? 🤍', needs_human: true, human_reason: 'nota de voz', answers_message: 1 });
    const t = await iniciar({ claude });
    const ia = () => listMessages(t.db, 'ventas').filter((m) => m.sent_by === 'ai').length;
    await t.clienta('Quiero coser');
    await t.advance(2 * S);
    await t.clienta('sí');
    await t.advance(4 * S);
    expect(listAiCalls(t.db, 'ventas').map((c) => c.kind)).toEqual(['plan']);
    await t.adapter('ventas').simulateMessage({ contact: CLIENTA, type: 'audio', pushName: 'Ana' });
    await t.advance(2 * MIN);
    expect(ia()).toBe(1);
    expect(t.aClienta().at(-1)!.text).toBe('¿Me lo escribes? 🤍');
  });

  it('límite diario de respuestas: avisa una sola vez', async () => {
    const claude = new FakeClaudeClient();
    claude.handlers.plan = () => ({ decision: 'al_final' });
    claude.handlers.reply = () => ({ respond: true, reply: 'ok 😊', needs_human: false, human_reason: null, answers_message: 1 });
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
    expect(listAiCalls(t.db, 'ventas').map((c) => [c.kind, c.outcome])).toEqual([['plan', 'error'], ['reply', 'error'], ['intent', 'error']]);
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
