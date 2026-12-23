import { afterEach, describe, expect, it } from 'vitest';
import { insertAiCall } from '../../src/db/repos/ai-calls.js';
import { savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { setPanelUserAiAllowed } from '../../src/db/repos/ai-settings.js';
import { listMessages } from '../../src/db/repos/messages.js';
import { MAX_TEST_CALLS_PER_DAY } from '../../src/panel/routes/ai-test.js';
import { BANCO_PRUEBA } from '../fixtures.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const RESPUESTA = { respond: true, reply: 'Sí, el material es digital 🤍', needsHuman: false, humanReason: null };

async function admin() {
  env = await panelWithBot();
  const u = await addUser(env.db, 'ana');
  savePanelAiContext(env.db, null, 'costura', 'Vendemos guías. Pago: {{banco}}', u.id);
  const b = new Browser(env.app);
  await b.login('ana');
  return { b, u };
}

/** Los campos ocultos de la conversación (para el siguiente envío), como los manda el navegador. */
function hiddenState(body: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of body.matchAll(/<input type="hidden" name="(flujo|momento|donde|etiqueta|linea)" value="([^"]*)">/g)) {
    const v = m[2]!.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    (out[m[1]!] ??= []).push(v);
  }
  return out;
}

describe('«Probar la IA»', () => {
  it('sin flujo no responde; en el flujo responde con su prompt y la situación real, sin enviar nada por WhatsApp', async () => {
    const { b } = await admin();
    const start = await b.get('/c/ventas/ia/probar');
    expect(start.statusCode).toBe(200);
    expect(start.body).toContain('Sin flujo la IA no responde');
    const none = await b.post('/c/ventas/ia/probar', { ...hiddenState(start.body), mensaje: '¿Es impreso?' });
    expect(none.body).toContain('La clienta no va en ningún flujo: la IA no contesta');
    expect(env.tester.replies.calls).toHaveLength(0);

    const where = encodeURIComponent('costura|waiting_payment');
    expect((await b.get('/c/ventas/flujos/costura/ia')).body).toContain(`href="/c/ventas/ia/probar?donde=${where}"`);
    const page = await b.get(`/c/ventas/ia/probar?donde=${where}`);
    expect(page.body).toContain('De «costura», versión 1');
    expect(page.body).toContain('href="/c/ventas/flujos/costura/ia"');

    env.tester.replies.next.push(RESPUESTA);
    const res = await b.post('/c/ventas/ia/probar', { ...hiddenState(page.body), mensaje: '¿Es impreso?' });
    expect(res.statusCode).toBe(200);
    const call = env.tester.replies.calls[0]!;
    expect(call.contactId).toBeNull();
    expect(call.prompt).toBe(`Vendemos guías. Pago: ${BANCO_PRUEBA}`);
    expect(call.history.at(-1)).toMatchObject({ from: 'clienta', text: '¿Es impreso?' });
    expect(res.body).toContain('Sí, el material es digital 🤍');
    expect(listMessages(env.db, 'ventas')).toHaveLength(0);
    expect(env.adapter('ventas').sent).toHaveLength(0);

    // Sigue la conversación: la IA ve su respuesta anterior.
    env.tester.replies.next.push({ respond: false, reply: '', needsHuman: true, humanReason: 'quiere hablar con alguien' });
    const second = await b.post('/c/ventas/ia/probar', { ...hiddenState(res.body), mensaje: 'quiero hablar con una persona' });
    expect(env.tester.replies.calls[1]!.history.slice(-3).map((l) => l.text)).toEqual([
      '¿Es impreso?',
      'Sí, el material es digital 🤍',
      'quiero hablar con una persona',
    ]);
    expect(second.body).toContain('La IA decidió no responder a este mensaje.');
    expect(second.body).toContain('Te avisaría en tu chat «Yo» para que respondas tú: quiere hablar con alguien.');
  });

  it('esperando respuesta: parte con los mensajes del flujo, cita su pregunta y al contestar sigue la secuencia', async () => {
    const { b } = await admin();
    const page = await b.get(`/c/ventas/ia/probar?donde=${encodeURIComponent('costura|waiting_reply')}`);
    expect(page.body).toContain('¿Te lo mando? 👇');
    expect(page.body).toContain('Se le preguntó &quot;¿Te lo mando? 👇&quot; y se espera su respuesta.');
    expect(page.body).not.toContain('Ahora te enviamos todo');

    env.tester.replies.next.push(RESPUESTA);
    const res = await b.post('/c/ventas/ia/probar', { ...hiddenState(page.body), mensaje: '¿y es impreso?' });
    expect(res.body).toContain('Ahora te enviamos todo');
    expect(res.body).toContain('Contestó la pregunta');
    const call = env.tester.replies.calls[0]!;
    expect(call.situation).toMatch(/^Ya recibió todo el material/);
    expect(call.history.filter((l) => l.auto).length).toBeGreaterThan(5);
  });

  it('esperando el pago: «ya pagué» sigue el flujo sin la IA; una pregunta sí la usa', async () => {
    const { b } = await admin();
    env.tester.intents.rules['ya pague'] = 'ya_pague';
    const page = await b.get(`/c/ventas/ia/probar?donde=${encodeURIComponent('costura|waiting_payment')}`);
    const paid = await b.post('/c/ventas/ia/probar', { ...hiddenState(page.body), mensaje: 'ya pagué' });
    expect(paid.body).toContain('¿Me envías el comprobante para confirmarlo?');
    expect(paid.body).toContain('El bot entendió que dice que ya pagó');
    expect(env.tester.replies.calls).toHaveLength(0);

    env.tester.replies.next.push(RESPUESTA);
    await b.post('/c/ventas/ia/probar', { ...hiddenState(paid.body), mensaje: '¿a qué cuenta era?' });
    expect(env.tester.replies.calls[0]!.situation).toContain('Dijo que ya pagó; se le pidió el comprobante.');
  });

  it('usa la versión activa del prompt', async () => {
    const { b, u } = await admin();
    const page = await b.get(`/c/ventas/ia/probar?donde=${encodeURIComponent('costura|waiting_payment')}`);
    savePanelAiContext(env.db, null, 'costura', 'Solo costura', u.id);
    env.tester.replies.next.push(RESPUESTA);
    const own = await b.post('/c/ventas/ia/probar', { ...hiddenState(page.body), mensaje: '¿es impreso?' });
    expect(env.tester.replies.calls[0]!.prompt).toBe('Solo costura');
    expect(own.body).toContain('De «costura», versión 2');
  });

  it('en medio del flujo muestra lo que decide la IA: callar, o detener el flujo y seguir', async () => {
    const { b } = await admin();
    const page = await b.get(`/c/ventas/ia/probar?donde=${encodeURIComponent('costura|waiting_reply')}`);
    env.tester.replies.nextPlans.push('flujo');
    const calla = await b.post('/c/ventas/ia/probar', { ...hiddenState(page.body), mensaje: '¿cuánto vale?' });
    expect(calla.body).toContain('La IA no escribe');
    expect(calla.body).toContain('Ahora te enviamos todo');
    expect(env.tester.replies.planCalls[0]!.upcoming.some((x) => x.includes('$15.000'))).toBe(true);
    expect(env.tester.replies.calls).toHaveLength(0);

    env.tester.replies.nextPlans.push('ahora');
    env.tester.replies.next.push({ ...RESPUESTA, reply: 'Tranquila 🤍' });
    const ahora = await b.post('/c/ventas/ia/probar', { ...hiddenState(page.body), mensaje: '¿es una estafa?' });
    expect(ahora.body).toContain('La IA detiene el flujo');
    expect(ahora.body.indexOf('Tranquila 🤍')).toBeLessThan(ahora.body.indexOf('Ahora te enviamos todo'));
    expect(env.tester.replies.calls[0]!.situation).toMatch(/^Está recibiendo/);
  });

  it('acceso, _csrf, permiso del administrador y tope de pruebas del día', async () => {
    const { b } = await admin();
    const vale = await addUser(env.db, 'vale', { conns: ['otra'] });
    const vb = new Browser(env.app);
    await vb.login('vale');
    expect((await vb.get('/c/ventas/ia/probar')).statusCode).toBe(404);

    await b.get('/c/ventas/ia/probar');
    expect((await b.post('/c/ventas/ia/probar', { mensaje: 'hola' }, { csrf: false })).statusCode).toBe(403);

    setPanelUserAiAllowed(env.db, vale.id, false);
    await vb.get('/c/otra/ia/probar');
    const noAllowed = await vb.post('/c/otra/ia/probar', { mensaje: 'hola' });
    expect(noAllowed.statusCode).toBe(403);
    expect(noAllowed.body).toContain('no le dio permiso');

    for (let i = 0; i < MAX_TEST_CALLS_PER_DAY; i++) {
      insertAiCall(env.db, {
        connectionId: 'ventas', contactId: null, kind: 'reply', model: 'x', inputTokens: 1, outputTokens: 1,
        cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, outcome: 'ok', at: env.clock.now(),
      });
    }
    const capped = await b.post('/c/ventas/ia/probar', { mensaje: 'hola' });
    expect(capped.statusCode).toBe(403);
    expect(capped.body).toContain('Vuelve a probar mañana');
    expect(env.tester.replies.calls).toHaveLength(0);
  });
});
