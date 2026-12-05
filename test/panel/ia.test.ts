import { afterEach, describe, expect, it } from 'vitest';
import { getActiveAiContext, listAiContextVersions, savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { aiStageOn, aiStatusFor, getAiSettings } from '../../src/db/repos/ai-settings.js';
import { getConnection } from '../../src/db/repos/connections.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { checkContext, estimateReplyCost, lineDiff } from '../../src/panel/ai-context.js';
import { BANCO_PRUEBA } from '../fixtures.js';
import { CLIENTA } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

async function admin(opts: { aiAvailable?: boolean } = {}) {
  env = await panelWithBot(['ventas', 'otra'], opts);
  const u = await addUser(env.db, 'ana');
  const b = new Browser(env.app);
  await b.login('ana');
  return { b, u };
}

const AJUSTES = { encendida: '1', numero: ['ventas', 'otra'], sin_flujo: '1', limite: '20' };

describe('página «IA»', () => {
  it('muestra el encendido (activo por defecto), avisa que falta el contexto y está en el menú', async () => {
    const { b } = await admin();
    const res = await b.get('/c/ventas/ia');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('href="/c/ventas/ia" class="activa"');
    expect(res.body).toContain('Falta el contexto general');
    expect(res.body).toMatch(/name="encendida" value="1" checked/);
    expect(res.body).toMatch(/name="numero" value="ventas" checked/);
    expect(res.body).toMatch(/name="sin_flujo" value="1" checked/);
    expect(res.body).toContain('value="20"');
    expect(res.body).not.toContain('ANTHROPIC_API_KEY');
  });

  it('avisa si falta la clave de la IA', async () => {
    const { b } = await admin({ aiAvailable: false });
    expect((await b.get('/c/ventas/ia')).body).toContain('ANTHROPIC_API_KEY');
  });

  it('guarda encendido, números, límite y el momento «sin flujo», y queda en la auditoría', async () => {
    const { b } = await admin();
    await b.get('/c/ventas/ia');
    const res = await b.post('/c/ventas/ia/ajustes', { numero: ['ventas', 'numero-ajeno'], limite: '5' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/c/ventas/ia?aviso=ia_guardada');
    expect(getAiSettings(env.db, null)).toEqual({ enabled: false, dailyLimit: 5, saved: true });
    expect(getConnection(env.db, 'ventas')!.ai_enabled).toBe(1);
    expect(getConnection(env.db, 'otra')!.ai_enabled).toBe(0);
    expect(aiStageOn(env.db, null, null, 'sin_flujo')).toBe(false);
    expect(aiStatusFor(env.db, 'ventas')).toMatchObject({ active: false, reason: 'apagada' });
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'ia_ajustes' });

    await b.post('/c/ventas/ia/ajustes', AJUSTES);
    expect(aiStatusFor(env.db, 'otra')).toEqual({ active: true, owner: null, dailyLimit: 20 });
    expect(aiStageOn(env.db, null, null, 'sin_flujo')).toBe(true);
  });

  it('rechaza un límite inválido y un POST sin _csrf', async () => {
    const { b } = await admin();
    await b.get('/c/ventas/ia');
    const bad = await b.post('/c/ventas/ia/ajustes', { ...AJUSTES, limite: '0' });
    expect(bad.statusCode).toBe(422);
    expect(bad.body).toContain('entre 1 y 500');
    const noCsrf = await b.post('/c/ventas/ia/ajustes', { ...AJUSTES, encendida: '' }, { csrf: false });
    expect(noCsrf.statusCode).toBe(403);
    expect(getAiSettings(env.db, null).saved).toBe(false);
  });

  it('una cuenta solo ve y cambia la IA de sus números', async () => {
    env = await panelWithBot();
    const vale = await addUser(env.db, 'vale', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('vale');
    expect((await b.get('/c/ventas/ia')).statusCode).toBe(404);
    const page = await b.get('/c/otra/ia');
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toMatch(/name="numero" value="ventas"/);
    expect((await b.post('/c/ventas/ia/ajustes', AJUSTES)).statusCode).toBe(404);
    expect((await b.post('/c/ventas/ia/contexto/guardar', { base: '0', texto: 'hola' })).statusCode).toBe(404);
    // Sus ajustes son de su cuenta: apagarla no toca los números sin dueña.
    await b.post('/c/otra/ia/ajustes', { limite: '3', numero: 'ventas' });
    expect(getAiSettings(env.db, vale.id)).toMatchObject({ enabled: false, dailyLimit: 3 });
    expect(getAiSettings(env.db, null)).toMatchObject({ enabled: true, saved: false });
    expect(getConnection(env.db, 'ventas')!.ai_enabled).toBe(1);
  });

  it('revisar muestra las diferencias; guardar crea versiones; activar y descargar', async () => {
    const { b } = await admin();
    await b.get('/c/ventas/ia');
    const review = await b.post('/c/ventas/ia/contexto/revisar', { base: '0', texto: 'Vendemos velas.\r\nPago: {{banco}}\r\n\r\n' });
    expect(review.statusCode).toBe(200);
    expect(review.body).toContain('Guardar como versión 1');
    expect(review.body).toContain('class="diff-mas"');
    expect(review.body).toContain('value="Vendemos velas.\nPago: {{banco}}"');

    const saved = await b.post('/c/ventas/ia/contexto/guardar', { base: '0', texto: 'Vendemos velas.\nPago: {{banco}}' });
    expect(saved.headers.location).toBe('/c/ventas/ia?aviso=contexto_guardado');
    expect(getActiveAiContext(env.db, null, null)).toMatchObject({ version: 1, source: 'panel', text: 'Vendemos velas.\nPago: {{banco}}' });

    // Base vieja: otra versión se guardó mientras se editaba.
    await b.post('/c/ventas/ia/contexto/guardar', { base: '1', texto: 'Vendemos velas y jabones.\nPago: {{banco}}' });
    const stale = await b.post('/c/ventas/ia/contexto/guardar', { base: '1', texto: 'otra cosa {{banco}}' });
    expect(stale.statusCode).toBe(409);
    const same = await b.post('/c/ventas/ia/contexto/guardar', { base: '2', texto: 'Vendemos velas y jabones.\nPago: {{banco}}' });
    expect(same.headers.location).toBe('/c/ventas/ia?aviso=contexto_sin_cambios');

    const page = await b.get('/c/ventas/ia');
    expect(page.body).toContain('Vendemos velas y jabones.');
    expect(page.body).toContain('/c/ventas/ia/contexto/versiones/1/activar');
    const act = await b.post('/c/ventas/ia/contexto/versiones/1/activar');
    expect(act.headers.location).toBe('/c/ventas/ia?aviso=contexto_activado');
    expect(getActiveAiContext(env.db, null, null)!.version).toBe(1);
    expect(listAiContextVersions(env.db, null, null)).toHaveLength(2);

    const md = await b.get('/c/ventas/ia/contexto/versiones/2/md');
    expect(md.headers['content-type']).toContain('text/markdown');
    expect(md.headers['content-disposition']).toContain('contexto-general-v2.md');
    expect(md.body).toBe('Vendemos velas y jabones.\nPago: {{banco}}\n');
    expect((await b.get('/c/ventas/ia/contexto/versiones/9/md')).statusCode).toBe(404);
    expect(listPanelAudit(env.db, 'ventas').map((a) => a.action)).toEqual(['ia_contexto', 'ia_contexto', 'ia_contexto_activar']);
  });

  it('no guarda un contexto vacío, con un dato que no existe o demasiado largo', async () => {
    const { b } = await admin();
    await b.get('/c/ventas/ia');
    const empty = await b.post('/c/ventas/ia/contexto/revisar', { base: '0', texto: '   ' });
    expect(empty.statusCode).toBe(422);
    const unknown = await b.post('/c/ventas/ia/contexto/guardar', { base: '0', texto: 'Hola {{instagram}}' });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.body).toContain('Usa {{instagram}}, pero tu cuenta no tiene ese dato.');
    expect(unknown.body).toContain('Hola {{instagram}}'); // el borrador vuelve al cuadro
    const long = await b.post('/c/ventas/ia/contexto/guardar', { base: '0', texto: 'x'.repeat(20_001) });
    expect(long.statusCode).toBe(422);
    expect(getActiveAiContext(env.db, null, null)).toBeUndefined();
  });

  it('el bot usa al momento el contexto guardado en el panel, con los datos de banco', async () => {
    const { b } = await admin();
    await b.get('/c/ventas/ia');
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'hola' });
    await env.advance(20_000);
    expect(env.ai.replies.calls).toHaveLength(0); // sin contexto no responde

    await b.post('/c/ventas/ia/contexto/guardar', { base: '0', texto: 'Vendemos velas.\nPago: {{banco}}' });
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: '¿qué venden?' });
    await env.advance(20_000);
    expect(env.ai.replies.calls.at(-1)!.prompt).toBe(`Vendemos velas.\nPago: ${BANCO_PRUEBA}`);

    // Apagar «sin flujo» desde el panel: deja de responder a quien no va en un flujo.
    await b.post('/c/ventas/ia/ajustes', { ...AJUSTES, sin_flujo: '' });
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: '¿y jabones?' });
    await env.advance(20_000);
    expect(env.ai.replies.calls).toHaveLength(1);
  });

  it('la página avisa si la administradora no le dio permiso a la cuenta', async () => {
    env = await panelWithBot();
    const vale = await addUser(env.db, 'vale', { conns: ['otra'] });
    env.db.prepare('UPDATE panel_users SET ai_allowed = 0 WHERE id = ?').run(vale.id);
    savePanelAiContext(env.db, vale.id, null, 'Contexto de Vale', vale.id);
    const b = new Browser(env.app);
    await b.login('vale');
    const res = await b.get('/c/otra/ia');
    expect(res.body).toContain('no le dio permiso');
    expect(res.body).not.toContain('Falta el contexto general');
  });
});

describe('revisión del contexto', () => {
  it('diferencias por línea', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([
      { kind: 'igual', text: 'a' },
      { kind: 'menos', text: 'b' },
      { kind: 'mas', text: 'x' },
      { kind: 'igual', text: 'c' },
    ]);
    expect(lineDiff('', 'a')).toEqual([{ kind: 'mas', text: 'a' }]);
  });

  it('avisa si deja de usar {{banco}} o si el banco dice COMPLETAR', () => {
    expect(checkContext('Hola', 'Pago: {{banco}}', { banco: 'x' }).warnings).toEqual([
      'Dejó de usar {{banco}}: la IA ya no tendrá los datos para transferir.',
    ]);
    expect(checkContext('Pago: {{banco}}', null, { banco: 'COMPLETAR: banco' }).problems[0]).toContain('COMPLETAR');
    expect(checkContext('Pago: {{banco}}', null, null).warnings[0]).toContain('no está corriendo');
  });

  it('costo aproximado por respuesta: cerca de medio milésimo de dólar con el contexto de costura', () => {
    const c = estimateReplyCost(2185);
    expect(c).toBeGreaterThan(0.0003);
    expect(c).toBeLessThan(0.001);
    expect(estimateReplyCost(20_000)).toBeGreaterThan(c);
  });
});
