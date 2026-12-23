import { afterEach, describe, expect, it } from 'vitest';
import { savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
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
    expect(after.body).toContain('Siempre atenta');
    const page = await b.get('/c/ventas/flujos/costura/ia');
    expect(page.body).toMatch(/<textarea name="texto"[^>]*>Prompt de costura<\/textarea>/);
    expect(page.body).toContain('Cómo decide');
    expect(page.body).not.toContain('name="momento"');
    expect(page.body).not.toContain('usar-general');
  });

  it('acceso: otra cuenta no ve la IA del flujo; un flujo que no existe da 404', async () => {
    env = await panelWithBot();
    await addUser(env.db, 'vale', { conns: ['otra'] });
    const b = new Browser(env.app);
    await b.login('vale');
    expect((await b.get('/c/ventas/flujos/costura/ia')).statusCode).toBe(404);
    expect((await b.post('/c/ventas/flujos/costura/ia/limite', { limite: '5' })).statusCode).toBe(404);
    expect((await b.get('/c/otra/flujos/no_existe/ia')).statusCode).toBe(404);
  });
});
