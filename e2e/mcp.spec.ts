import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';

test('Claude pide permiso: entrar, permitir, volver al programa y quitarlo', async ({ page, request }) => {
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  // El programa del mismo computador (como Claude Code) que espera la vuelta.
  const program = createServer((_req, res) => res.end('conectado')).listen(0, '127.0.0.1');
  await new Promise((r) => program.once('listening', r));
  const callback = `http://127.0.0.1:${(program.address() as AddressInfo).port}/callback`;
  try {
    const { client_id } = (await (
      await request.post('/oauth/registrar', { data: { client_name: 'Claude Code', redirect_uris: ['http://127.0.0.1/callback'] } })
    ).json()) as { client_id: string };
    const verifier = 'v'.repeat(50);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const ask = { response_type: 'code', client_id, redirect_uri: callback, code_challenge: challenge, code_challenge_method: 'S256', state: 'a+b~c' };
    await page.goto(`/oauth/autorizar?${new URLSearchParams(ask)}`);
    await page.getByLabel('Usuario').fill('vale');
    await page.getByLabel('Clave').fill('demo-panel-2026');
    await page.getByRole('button', { name: 'Entrar' }).click();

    await expect(page.getByRole('heading', { name: '¿Conectar Claude Code con Aló?' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 800 });
    await page.screenshot({ path: 'test-results/mcp-permiso.png', fullPage: true });
    await page.getByRole('button', { name: 'Permitir' }).click();
    await expect(page.getByText('conectado')).toBeVisible();
    const back = new URL(page.url());
    expect(back.searchParams.get('state')).toBe('a+b~c');

    const token = await request.post('/oauth/token', {
      form: { grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id, redirect_uri: callback, code_verifier: verifier },
    });
    expect(token.ok()).toBe(true);

    await page.goto('/');
    await page.getByRole('link', { name: 'Conectar con Claude' }).click();
    await expect(page.getByText('consulta y hace cambios')).toBeVisible();
    await page.screenshot({ path: 'test-results/mcp-conectar.png', fullPage: true });
    const [guide] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Descargar la guía' }).click()]);
    expect(guide.suggestedFilename()).toBe('guia-alo-para-claude.md');
    page.on('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Quitar' }).click();
    await expect(page.getByText('Todavía no conectas nada.')).toBeVisible();
    expect(problems).toEqual([]);
  } finally {
    program.close();
  }
});
