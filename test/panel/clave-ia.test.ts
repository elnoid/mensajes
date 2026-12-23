import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyAnthropicKey } from '../../src/ai/claude.js';
import { FakeClaudeClient } from '../../src/ai/fakes.js';
import { clientForNumber } from '../../src/ai/keys.js';
import { savePanelAiContext } from '../../src/db/repos/ai-contexts.js';
import { listFlowNames } from '../../src/db/repos/flows.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { setPanelUserAdmin } from '../../src/db/repos/panel-users.js';
import { transferNumber } from '../../src/connections/ownership.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

const CLAVE = 'sk-ant-api03-clave-de-prueba-a1b2';
let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

async function vale(opts: { serverKey?: boolean } = {}) {
  env = await panelWithBot(['ventas', 'otra'], opts);
  const u = await addUser(env.db, 'vale', {});
  transferNumber(env.db, env.dataDir, 'otra', u.id); // con sus flujos
  env.live.ownerChanged('otra');
  const b = new Browser(env.app);
  await b.login('vale');
  await b.get('/clave-ia');
  return { u, b, file: path.join(env.dataDir, 'cuentas', String(u.id), 'anthropic.json') };
}

describe('clave de Anthropic de cada cuenta', () => {
  it('una cuenta normal no usa la clave del servidor hasta conectar la suya; al quitarla vuelve a quedar sin IA', async () => {
    const { u, b, file } = await vale();
    expect(env.aiKeys.source(u.id)).toBeNull();
    expect(env.aiKeys.readyFor('otra')).toBe(false);
    expect(env.aiKeys.readyFor('ventas')).toBe(true); // sin dueña: la del servidor
    const flujo = listFlowNames(env.db, u.id)[0]!;
    expect((await b.get(`/c/otra/flujos/${flujo}/ia`)).body).toContain('Falta tu clave de Anthropic');

    const ok = await b.post('/clave-ia', { clave: ` ${CLAVE} ` });
    expect(ok.headers.location).toBe('/clave-ia?aviso=clave_ia_conectada');
    expect(env.checkedKeys).toEqual([CLAVE]);
    expect(env.aiKeys.source(u.id)).toBe('propia');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8')).clave).toBe(CLAVE);
    const page = await b.get('/clave-ia');
    expect(page.body).toContain('…a1b2');
    expect(page.body).not.toContain(CLAVE);
    expect(JSON.stringify(listPanelAudit(env.db))).not.toContain(CLAVE);
    expect((await b.get(`/c/otra/flujos/${flujo}/ia`)).body).not.toContain('Falta tu clave');

    await b.post('/clave-ia/quitar');
    expect(existsSync(file)).toBe(false);
    expect(env.aiKeys.source(u.id)).toBeNull();
  });

  it('no guarda una clave con mal formato, rechazada o que no se pudo revisar, ni la repite en la página', async () => {
    const { b, file } = await vale();
    for (const mala of ['hola', 'sk-ant-admin01-abcdefghijkl']) {
      const r = await b.post('/clave-ia', { clave: mala });
      expect(r.statusCode).toBe(422);
      expect(r.body).toContain('data-error');
    }
    expect(env.checkedKeys).toEqual([]);
    for (const [check, code] of [['invalida', 422], ['sin_modelo', 422], ['error', 502]] as const) {
      env.keyCheck.next.push(check);
      const r = await b.post('/clave-ia', { clave: CLAVE });
      expect(r.statusCode).toBe(code);
      expect(r.body).not.toContain(CLAVE);
    }
    expect(existsSync(file)).toBe(false);
    expect((await b.post('/clave-ia', { clave: CLAVE }, { csrf: false })).statusCode).toBe(403);
  });

  it('«Probar la IA» no gasta sin la clave de la dueña, tampoco si prueba el administrador', async () => {
    const { b } = await vale();
    await b.get('/c/otra/ia/probar');
    const r = await b.post('/c/otra/ia/probar', { mensaje: 'hola' });
    expect(r.statusCode).toBe(403);
    expect(r.body).toContain('Falta tu clave de Anthropic');
    await addUser(env.db, 'ana');
    const a = new Browser(env.app);
    await a.login('ana');
    await a.get('/c/otra/ia/probar');
    const admin = await a.post('/c/otra/ia/probar', { mensaje: 'hola' });
    expect(admin.statusCode).toBe(403);
    expect(admin.body).toContain('Esta cuenta no ha conectado su clave');
    expect((await a.get('/cuentas')).body).toContain('falta su clave');
  });

  it('avisa en «Mis números» solo si la cuenta ya tiene prompts', async () => {
    const { u, b } = await vale();
    expect((await b.get('/')).body).not.toContain('Falta tu clave');
    savePanelAiContext(env.db, u.id, listFlowNames(env.db, u.id)[0]!, 'Prompt de prueba', u.id);
    expect((await b.get('/')).body).toContain('Falta tu clave de Anthropic');
  });

  it('el administrador usa la del servidor salvo que conecte una propia', async () => {
    const { u } = await vale();
    setPanelUserAdmin(env.db, u.id, true);
    expect(env.aiKeys.source(u.id)).toBe('servidor');
    env.aiKeys.save(u.id, CLAVE, new Date());
    expect(env.aiKeys.source(u.id)).toBe('propia');
  });

  it('sin clave en el servidor, la cuenta con la suya igual tiene IA', async () => {
    const { u } = await vale({ serverKey: false });
    env.aiKeys.save(u.id, CLAVE, new Date());
    expect(env.aiKeys.readyFor('otra')).toBe(true);
    expect(env.aiKeys.readyFor('ventas')).toBe(false);
  });

  it('cada número llama con la clave de su dueña; cambiarla se nota al tiro y no viaja con el número', async () => {
    const { u } = await vale();
    const made: (string | null)[] = [];
    const clientFor = clientForNumber(env.db, env.aiKeys, (k) => (made.push(k), new FakeClaudeClient()));
    expect(clientFor('otra')).toBeNull();
    env.aiKeys.save(u.id, CLAVE, new Date());
    expect(clientFor('otra')).toBe(clientFor('otra'));
    clientFor('ventas');
    env.aiKeys.save(u.id, `${CLAVE}-2`, new Date());
    clientFor('otra');
    expect(made).toEqual([CLAVE, null, `${CLAVE}-2`]);
    const bea = await addUser(env.db, 'bea', { conns: [] });
    expect(transferNumber(env.db, env.dataDir, 'otra', bea.id).ok).toBe(true);
    expect(clientFor('otra')).toBeNull();
  });
});

describe('verifyAnthropicKey (SDK con fetch simulado)', () => {
  const con = (status: number) =>
    verifyAnthropicKey(CLAVE, {
      fetch: (async (url: unknown, init?: RequestInit) => {
        expect(String(url)).toContain('/v1/models/claude-haiku-5-5');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${CLAVE}`);
        const body = status === 200 ? { id: 'claude-haiku-5-5', type: 'model' } : { type: 'error', error: { type: 'x', message: 'x' } };
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
      }) as typeof fetch,
    });
  it('distingue clave válida, rechazada, sin modelo y falla', async () => {
    expect(await Promise.all([200, 401, 403, 404, 500].map(con))).toEqual(['ok', 'invalida', 'sin_modelo', 'sin_modelo', 'error']);
  });
});
