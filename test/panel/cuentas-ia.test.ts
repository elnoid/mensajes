import { afterEach, describe, expect, it } from 'vitest';
import { aiCostForOwnerSince, insertAiCall } from '../../src/db/repos/ai-calls.js';
import { aiStatusFor } from '../../src/db/repos/ai-settings.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { getPanelUser } from '../../src/db/repos/panel-users.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const gasto = (connectionId: string, costUsd: number, at: Date) =>
  insertAiCall(env.db, {
    connectionId,
    contactId: null,
    kind: 'reply',
    model: 'claude-haiku-5-5',
    inputTokens: 1000,
    outputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd,
    outcome: 'ok',
    at,
  });

async function setup() {
  env = await panelWithBot();
  await addUser(env.db, 'anto');
  const vale = await addUser(env.db, 'vale', { conns: ['otra'] });
  const b = new Browser(env.app);
  await b.login('anto');
  return { b, vale };
}

describe('«Cuentas»: permiso y gasto de IA', () => {
  it('muestra el gasto de IA de los últimos 30 días de cada cuenta', async () => {
    const { b, vale } = await setup();
    const now = env.clock.now().getTime();
    gasto('otra', 0.5, new Date(now - 2 * 24 * 3600 * 1000));
    gasto('otra', 0.25, new Date(now - 10 * 24 * 3600 * 1000));
    gasto('otra', 9, new Date(now - 40 * 24 * 3600 * 1000));
    gasto('ventas', 3, new Date(now - 1000));
    expect(aiCostForOwnerSince(env.db, vale.id, new Date(now - 30 * 24 * 3600 * 1000))).toMatchObject({ calls: 2, costUsd: 0.75 });
    const page = await b.get('/cuentas');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('IA: US$ 0,75 en 30 días');
    expect(page.body).toContain('2 usos de IA en los últimos 30 días: US$ 0,7500.');
    expect(page.body).toMatch(new RegExp(`action="/cuentas/${vale.id}/ia">[\\s\\S]*?name="permitir" value="1" checked`));
  });

  it('quitar el permiso apaga la IA en sus números, queda en la auditoría y se puede devolver', async () => {
    const { b, vale } = await setup();
    expect(aiStatusFor(env.db, 'otra').active).toBe(true);
    const off = await b.post(`/cuentas/${vale.id}/ia`, {});
    expect(off.statusCode).toBe(303);
    expect(off.headers.location).toBe(`/cuentas?aviso=ia_sin_permiso#cuenta-${vale.id}`);
    expect(getPanelUser(env.db, vale.id)!.ai_allowed).toBe(0);
    expect(aiStatusFor(env.db, 'otra')).toMatchObject({ active: false, reason: 'sin_permiso' });
    expect(listPanelAudit(env.db).at(-1)).toMatchObject({ action: 'ia_permiso' });
    const page = await b.get('/cuentas');
    expect(page.body).toContain('Sin IA');
    expect(page.body).not.toMatch(new RegExp(`action="/cuentas/${vale.id}/ia">[\\s\\S]*?name="permitir" value="1" checked`));

    await b.post(`/cuentas/${vale.id}/ia`, { permitir: '1' });
    expect(aiStatusFor(env.db, 'otra').active).toBe(true);
  });

  it('al aprobar se elige si puede usar IA (marcado por defecto)', async () => {
    const { b } = await setup();
    const leo = await addUser(env.db, 'leo', {}, 'pending');
    const lia = await addUser(env.db, 'lia', {}, 'pending');
    const page = await b.get('/cuentas');
    expect(page.body).toMatch(new RegExp(`action="/cuentas/${leo.id}/aprobar">[\\s\\S]*?name="ia" value="1" checked`));
    await b.post(`/cuentas/${leo.id}/aprobar`, { ia: '1' });
    await b.post(`/cuentas/${lia.id}/aprobar`, {});
    expect(getPanelUser(env.db, leo.id)).toMatchObject({ status: 'active', ai_allowed: 1 });
    expect(getPanelUser(env.db, lia.id)).toMatchObject({ status: 'active', ai_allowed: 0 });
  });

  it('solo la administradora cambia el permiso y pide _csrf', async () => {
    const { b, vale } = await setup();
    const noCsrf = await b.post(`/cuentas/${vale.id}/ia`, {}, { csrf: false });
    expect(noCsrf.statusCode).toBe(403);
    const vb = new Browser(env.app);
    await vb.login('vale');
    await vb.get('/');
    expect((await vb.post(`/cuentas/${vale.id}/ia`, {})).statusCode).toBe(404);
    expect(getPanelUser(env.db, vale.id)!.ai_allowed).toBe(1);
  });
});
