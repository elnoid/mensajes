import { afterEach, describe, expect, it } from 'vitest';
import { savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { AI_FLOW_STAGES, listAiStagesOff } from '../../src/db/repos/ai-settings.js';
import { CLIENTA } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

async function admin() {
  env = await panelWithBot();
  const u = await addUser(env.db, 'ana');
  const b = new Browser(env.app);
  await b.login('ana');
  return { b, u };
}

describe('IA de un flujo en el panel', () => {
  it('el editor del flujo tiene su apartado «IA» que enlaza a su página', async () => {
    const { b, u } = await admin();
    const editor = await b.get('/c/ventas/flujos/costura');
    expect(editor.body).toContain('<h2>IA</h2>');
    expect(editor.body).toContain('Todavía sin prompt: la IA no responde preguntas en este flujo.');
    expect(editor.body).toContain('Escribir el prompt');
    expect(editor.body).toContain('href="/c/ventas/flujos/costura/ia"');

    savePanelAiContext(env.db, null, 'costura', 'Prompt de costura', u.id);
    const after = await b.get('/c/ventas/flujos/costura');
    expect(after.body).toContain('Prompt guardado (versión 1).');
    expect(after.body).toContain(`Responde en ${AI_FLOW_STAGES.length} de ${AI_FLOW_STAGES.length} momentos.`);
    const page = await b.get('/c/ventas/flujos/costura/ia');
    expect(page.body).toMatch(/<textarea name="texto"[^>]*>Prompt de costura<\/textarea>/);
    for (const s of AI_FLOW_STAGES) expect(page.body).toMatch(new RegExp(`name="momento" value="${s}" checked`));
    expect(page.body).not.toContain('usar-general');
  });

  it('guarda los momentos en que responde y el bot los respeta', async () => {
    const { b, u } = await admin();
    savePanelAiContext(env.db, null, 'costura', 'Prompt de costura', u.id);
    await b.get('/c/ventas/flujos/costura/ia');
    const keep = AI_FLOW_STAGES.filter((s) => s !== 'waiting_payment' && s !== 'paid');
    const res = await b.post('/c/ventas/flujos/costura/ia/momentos', { momento: [...keep, 'inventado'] });
    expect(res.headers.location).toBe('/c/ventas/flujos/costura/ia?aviso=momentos_guardados#momentos');
    expect(listAiStagesOff(env.db, null, 'costura')).toEqual(['waiting_payment', 'paid']);
    expect((await b.get('/c/ventas/flujos/costura')).body).toContain(`Responde en ${keep.length} de`);

    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(20_000);
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: '¿los moldes son a tamaño real?' });
    await env.advance(120_000);
    expect(env.ai.replies.calls).toHaveLength(0); // al terminar la secuencia espera el aporte: apagado
  });

  it('acceso: otra cuenta no ve la IA del flujo; un flujo que no existe da 404', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'vale', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('vale');
    expect((await b.get('/c/ventas/flujos/costura/ia')).statusCode).toBe(404);
    expect((await b.post('/c/ventas/flujos/costura/ia/momentos', { momento: [] })).statusCode).toBe(404);
    expect((await b.get('/c/otra/flujos/no_existe/ia')).statusCode).toBe(404);
    expect(listAiStagesOff(env.db, null, 'costura')).toEqual([]);
  });
});
