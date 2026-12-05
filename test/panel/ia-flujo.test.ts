import { afterEach, describe, expect, it } from 'vitest';
import { effectiveAiContext, getActiveAiContext, savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { AI_FLOW_STAGES, aiStageOn, listAiStagesOff } from '../../src/db/repos/ai-settings.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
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
  it('el editor del flujo resume la IA y enlaza a su página', async () => {
    const { b } = await admin();
    const editor = await b.get('/c/ventas/flujos/costura');
    expect(editor.body).toContain('IA en este flujo');
    expect(editor.body).toContain('Usa el contexto general de la cuenta.');
    expect(editor.body).toContain(`Responde en ${AI_FLOW_STAGES.length} de ${AI_FLOW_STAGES.length} momentos.`);
    expect(editor.body).toContain('href="/c/ventas/flujos/costura/ia"');
  });

  it('sin contexto propio el cuadro parte con el general; guardar crea el propio y el bot lo usa', async () => {
    const { b, u } = await admin();
    savePanelAiContext(env.db, null, null, 'Contexto general de la cuenta', u.id);
    const page = await b.get('/c/ventas/flujos/costura/ia');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('usa <strong>el contexto general</strong>');
    expect(page.body).toMatch(/<textarea name="texto"[^>]*>Contexto general de la cuenta<\/textarea>/);
    for (const s of AI_FLOW_STAGES) expect(page.body).toMatch(new RegExp(`name="momento" value="${s}" checked`));

    const review = await b.post('/c/ventas/flujos/costura/ia/contexto/revisar', { base: '0', texto: 'Solo costura. Pago: {{banco}}' });
    expect(review.body).toContain('respecto al contexto general que usa hoy');
    expect(review.body).toContain('Guardar como versión 1');
    const saved = await b.post('/c/ventas/flujos/costura/ia/contexto/guardar', { base: '0', texto: 'Solo costura. Pago: {{banco}}' });
    expect(saved.headers.location).toBe('/c/ventas/flujos/costura/ia?aviso=contexto_guardado');
    expect(effectiveAiContext(env.db, null, 'costura')).toMatchObject({ from: 'flujo', row: { version: 1 } });
    expect(getActiveAiContext(env.db, null, null)!.text).toBe('Contexto general de la cuenta'); // el general no cambia
    expect((await b.get('/c/ventas/flujos/costura')).body).toContain('Usa su propio contexto (versión 1).');

    // La clienta entra al flujo: la IA responde con el contexto del flujo.
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(20_000);
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'sí' });
    await env.advance(120_000);
    expect(env.ai.replies.calls.at(-1)!.prompt).toMatch(/^Solo costura\. Pago: /);

    const md = await b.get('/c/ventas/flujos/costura/ia/contexto/versiones/1/md');
    expect(md.headers['content-disposition']).toContain('contexto-costura-v1.md');
  });

  it('«Usar el contexto general» y volver a activar el propio', async () => {
    const { b, u } = await admin();
    savePanelAiContext(env.db, null, 'costura', 'Propio', u.id);
    await b.get('/c/ventas/flujos/costura/ia');
    const res = await b.post('/c/ventas/flujos/costura/ia/usar-general');
    expect(res.headers.location).toBe('/c/ventas/flujos/costura/ia?aviso=usa_general');
    expect(effectiveAiContext(env.db, null, 'costura')).toBeNull(); // no hay general en esta cuenta
    const page = await b.get('/c/ventas/flujos/costura/ia');
    expect(page.body).toContain('que todavía no está escrito');
    expect(page.body).toContain('/c/ventas/flujos/costura/ia/contexto/versiones/1/activar');
    await b.post('/c/ventas/flujos/costura/ia/contexto/versiones/1/activar');
    expect(effectiveAiContext(env.db, null, 'costura')).toMatchObject({ from: 'flujo' });
    expect(listPanelAudit(env.db, 'ventas').map((a) => a.action)).toEqual(['ia_usar_general', 'ia_contexto_activar']);
  });

  it('guarda los momentos en que responde y el bot los respeta', async () => {
    const { b, u } = await admin();
    savePanelAiContext(env.db, null, null, 'General', u.id);
    await b.get('/c/ventas/flujos/costura/ia');
    const keep = AI_FLOW_STAGES.filter((s) => s !== 'waiting_payment' && s !== 'paid');
    const res = await b.post('/c/ventas/flujos/costura/ia/momentos', { momento: [...keep, 'inventado'] });
    expect(res.headers.location).toBe('/c/ventas/flujos/costura/ia?aviso=momentos_guardados#momentos');
    expect(listAiStagesOff(env.db, null, 'costura')).toEqual(['waiting_payment', 'paid']);
    expect(aiStageOn(env.db, null, null, 'sin_flujo')).toBe(true);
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
