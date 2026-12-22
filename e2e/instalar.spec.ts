import { devices, expect, test } from '@playwright/test';

const boton = { name: /Instalar Aló en este teléfono/ };
const celular = (nombre: string) => ({ userAgent: devices[nombre]!.userAgent, viewport: devices[nombre]!.viewport, hasTouch: true });

test('instalar: en un computador no aparece', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(page.getByRole('button', boton)).toBeHidden();
});

test.describe('en iPhone', () => {
  test.use(celular('iPhone 13'));

  test('instalar: muestra los pasos de Safari', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByText('Agregar a inicio')).toBeHidden();
    await page.getByRole('button', boton).click();
    await expect(page.getByText('Agregar a inicio')).toBeVisible();
    await expect(page.getByText('Instalar app', { exact: true })).toBeHidden();
  });

  test('instalar: dentro de la app ya instalada no aparece', async ({ page }) => {
    await page.addInitScript('Object.defineProperty(navigator, "standalone", { get: () => true })');
    await page.goto('/login');
    await expect(page.getByRole('button', boton)).toBeHidden();
  });
});

test.describe('en Android', () => {
  test.use(celular('Pixel 7'));

  test('instalar: abre la instalación del teléfono; sin ella, muestra los pasos', async ({ page }) => {
    await page.goto('/login');
    await page.evaluate(`{
      const e = new Event('beforeinstallprompt', { cancelable: true });
      e.prompt = () => { window.pedida = (window.pedida || 0) + 1; };
      window.dispatchEvent(e);
    }`);
    await page.getByRole('button', boton).click();
    expect(await page.evaluate('window.pedida')).toBe(1);
    await expect(page.getByText('Instalar app', { exact: true })).toBeHidden();
    await page.getByRole('button', boton).click();
    await expect(page.getByText('Instalar app', { exact: true })).toBeVisible();
    await page.evaluate("window.dispatchEvent(new Event('appinstalled'))");
    await expect(page.getByText('Instalada: ábrela desde su ícono.')).toBeVisible();
    await expect(page.getByRole('button', boton)).toBeHidden();
  });
});
