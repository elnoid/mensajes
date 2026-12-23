import { expect, test } from '@playwright/test';

test('clave de la IA: conectar, rechazo sin perder lo escrito y quitar', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Usuario').fill('vale');
  await page.getByLabel('Clave').fill('demo-panel-2026');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByRole('link', { name: 'Clave de la IA' }).click();
  await expect(page.getByRole('heading', { name: 'Sin conectar' })).toBeVisible();

  const campo = page.getByLabel('Clave de la API de Anthropic');
  await campo.fill('sk-ant-api03-demo-mala');
  await page.getByRole('button', { name: 'Conectar clave' }).click();
  await expect(page.getByText('Anthropic no aceptó esa clave').first()).toBeVisible();
  await expect(campo).toHaveValue('sk-ant-api03-demo-mala');

  await campo.fill('sk-ant-api03-demo-wxyz');
  await page.getByRole('button', { name: 'Conectar clave' }).click();
  await expect(page.getByRole('heading', { name: 'Conectada' })).toBeVisible();
  await expect(page.getByText('…wxyz')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.screenshot({ path: 'test-results/clave-ia.png', fullPage: true });

  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Quitar clave' }).click();
  await expect(page.getByRole('heading', { name: 'Sin conectar' })).toBeVisible();
});
