import { afterEach, describe, expect, it } from 'vitest';
import { getActiveAiContext, listAiContextVersions } from '../../src/db/repos/ai-contexts.js';
import { getAiSettings } from '../../src/db/repos/ai-settings.js';
import { transferNumber } from '../../src/connections/ownership.js';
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

const IA = '/c/ventas/flujos/costura/ia';

describe('la IA vive en cada flujo', () => {
  it('no hay sección «IA» en el menú: /ia lleva a los flujos', async () => {
    const { b } = await admin();
    const flows = await b.get('/c/ventas/flujos');
    expect(flows.body).not.toContain('href="/c/ventas/ia"');
    const old = await b.get('/c/ventas/ia');
    expect(old.statusCode).toBe(302);
    expect(old.headers.location).toBe('/c/ventas/flujos');
  });

  it('la página avisa que falta el prompt, muestra el límite y no pide la clave si está', async () => {
    const { b } = await admin();
    const res = await b.get(IA);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Este flujo todavía no tiene prompt');
    expect(res.body).toContain('<label>Prompt');
    expect(res.body).toContain('value="20"');
    expect(res.body).toContain('Gasto de los últimos 30 días');
    expect(res.body).not.toContain('ANTHROPIC_API_KEY');
    expect(res.body).not.toContain('contexto general');
  });

  it('avisa si falta la clave de la IA', async () => {
    const { b } = await admin({ aiAvailable: false });
    expect((await b.get(IA)).body).toContain('ANTHROPIC_API_KEY');
  });

  it('guarda el límite (común a la cuenta), rechaza uno inválido y un POST sin _csrf', async () => {
    const { b } = await admin();
    await b.get(IA);
    const ok = await b.post(`${IA}/limite`, { limite: '5' });
    expect(ok.headers.location).toBe(`${IA}?aviso=ia_guardada#limite`);
    expect(getAiSettings(env.db, null)).toMatchObject({ dailyLimit: 5, saved: true });
    expect(listPanelAudit(env.db, 'ventas').at(-1)).toMatchObject({ action: 'ia_limite' });
    const bad = await b.post(`${IA}/limite`, { limite: '0' });
    expect(bad.statusCode).toBe(422);
    expect(bad.body).toContain('entre 1 y 500');
    const noCsrf = await b.post(`${IA}/limite`, { limite: '9' }, { csrf: false });
    expect(noCsrf.statusCode).toBe(403);
    expect(getAiSettings(env.db, null).dailyLimit).toBe(5);
  });

  it('una cuenta solo ve y cambia la IA de sus flujos', async () => {
    env = await panelWithBot();
    const vale = await addUser(env.db, 'vale', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('vale');
    expect((await b.get(IA)).statusCode).toBe(404);
    expect((await b.post(`${IA}/limite`, { limite: '3' })).statusCode).toBe(404);
    expect((await b.post(`${IA}/contexto/guardar`, { base: '0', texto: 'hola' })).statusCode).toBe(404);
    expect(getActiveAiContext(env.db, null, 'costura')).toBeUndefined();
    expect(getAiSettings(env.db, vale.id).saved).toBe(false);
  });

  it('revisar muestra las diferencias; guardar crea versiones; activar y descargar', async () => {
    const { b } = await admin();
    await b.get(IA);
    const review = await b.post(`${IA}/contexto/revisar`, { base: '0', texto: 'Vendemos velas.\r\nPago: {{banco}}\r\n\r\n' });
    expect(review.statusCode).toBe(200);
    expect(review.body).toContain('Guardar como versión 1');
    expect(review.body).toContain('(es la primera versión)');
    expect(review.body).toContain('class="diff-mas"');
    expect(review.body).toContain('value="Vendemos velas.\nPago: {{banco}}"');

    const saved = await b.post(`${IA}/contexto/guardar`, { base: '0', texto: 'Vendemos velas.\nPago: {{banco}}' });
    expect(saved.headers.location).toBe(`${IA}?aviso=contexto_guardado`);
    expect(getActiveAiContext(env.db, null, 'costura')).toMatchObject({ version: 1, source: 'panel', text: 'Vendemos velas.\nPago: {{banco}}' });
    expect((await b.get('/c/ventas/flujos/costura')).body).toContain('Prompt guardado (versión 1).');

    // Base vieja: otra versión se guardó mientras se editaba.
    await b.post(`${IA}/contexto/guardar`, { base: '1', texto: 'Vendemos velas y jabones.\nPago: {{banco}}' });
    const stale = await b.post(`${IA}/contexto/guardar`, { base: '1', texto: 'otra cosa {{banco}}' });
    expect(stale.statusCode).toBe(409);
    const same = await b.post(`${IA}/contexto/guardar`, { base: '2', texto: 'Vendemos velas y jabones.\nPago: {{banco}}' });
    expect(same.headers.location).toBe(`${IA}?aviso=contexto_sin_cambios`);

    const page = await b.get(IA);
    expect(page.body).toContain('Vendemos velas y jabones.');
    expect(page.body).not.toContain('todavía no tiene prompt');
    expect(page.body).toContain(`${IA}/contexto/versiones/1/activar`);
    const act = await b.post(`${IA}/contexto/versiones/1/activar`);
    expect(act.headers.location).toBe(`${IA}?aviso=contexto_activado`);
    expect(getActiveAiContext(env.db, null, 'costura')!.version).toBe(1);
    expect(listAiContextVersions(env.db, null, 'costura')).toHaveLength(2);

    const md = await b.get(`${IA}/contexto/versiones/2/md`);
    expect(md.headers['content-type']).toContain('text/markdown');
    expect(md.headers['content-disposition']).toContain('prompt-costura-v2.md');
    expect(md.body).toBe('Vendemos velas y jabones.\nPago: {{banco}}\n');
    expect((await b.get(`${IA}/contexto/versiones/9/md`)).statusCode).toBe(404);
    expect(listPanelAudit(env.db, 'ventas').map((a) => a.action)).toEqual(['ia_contexto', 'ia_contexto', 'ia_contexto_activar']);
  });

  it('no guarda un prompt vacío, con un dato que no existe o demasiado largo', async () => {
    const { b } = await admin();
    await b.get(IA);
    const empty = await b.post(`${IA}/contexto/revisar`, { base: '0', texto: '   ' });
    expect(empty.statusCode).toBe(422);
    const unknown = await b.post(`${IA}/contexto/guardar`, { base: '0', texto: 'Hola {{instagram}}' });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.body).toContain('Usa {{instagram}}, pero tu cuenta no tiene ese dato.');
    expect(unknown.body).toContain('Hola {{instagram}}'); // el borrador vuelve al cuadro
    const long = await b.post(`${IA}/contexto/guardar`, { base: '0', texto: 'x'.repeat(20_001) });
    expect(long.statusCode).toBe(422);
    expect(getActiveAiContext(env.db, null, 'costura')).toBeUndefined();
  });

  it('el bot usa al momento el prompt guardado en el flujo, con los datos de banco; sin flujo no responde', async () => {
    const { b } = await admin();
    await b.get(IA);
    await b.post(`${IA}/contexto/guardar`, { base: '0', texto: 'Vendemos velas.\nPago: {{banco}}' });
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'hola' });
    await env.advance(20_000);
    expect(env.ai.replies.calls).toHaveLength(0); // no va en un flujo

    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Quiero coser' });
    await env.advance(20_000);
    await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'sí' });
    await env.advance(120_000);
    expect(env.ai.replies.calls.at(-1)!.prompt).toBe(`Vendemos velas.\nPago: ${BANCO_PRUEBA}`);
  });

  it('la página avisa si la administradora no le dio permiso a la cuenta', async () => {
    env = await panelWithBot();
    const vale = await addUser(env.db, 'vale');
    transferNumber(env.db, env.dataDir, 'ventas', vale.id); // el flujo de costura pasa a su cuenta
    env.db.prepare('UPDATE panel_users SET ai_allowed = 0 WHERE id = ?').run(vale.id);
    const b = new Browser(env.app);
    await b.login('vale');
    const res = await b.get(IA);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('no le dio permiso');
  });
});

describe('revisión del prompt', () => {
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
