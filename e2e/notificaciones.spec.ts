import { expect, test } from '@playwright/test';

/** Chromium de pruebas deniega el permiso y no tiene servicio de notificaciones: se simulan ambos. */
const NAVEGADOR = `(() => {
  let permiso = 'default';
  Object.defineProperty(Notification, 'permission', { get: () => permiso });
  Notification.requestPermission = async () => (permiso = 'granted');
  let sub = null;
  const clave = (o) => Uint8Array.from(o).buffer;
  PushManager.prototype.getSubscription = async () => sub;
  PushManager.prototype.subscribe = async (o) => (sub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/prueba',
    options: { applicationServerKey: clave(o.applicationServerKey) },
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/prueba', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }),
    unsubscribe: async () => { sub = null; return true; },
  });
})();`;

test('notificaciones: activar, probar, elegir qué recibir y desactivar', async ({ page }) => {
  await page.addInitScript(NAVEGADOR);
  await page.goto('/login');
  await page.getByLabel('Usuario').fill('vale');
  await page.getByLabel('Clave').fill('demo-panel-2026');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByRole('link', { name: 'Notificaciones' }).click();

  await page.getByRole('button', { name: 'Activar', exact: true }).click();
  await expect(page.getByText('Están activadas.')).toBeVisible();
  await page.getByRole('button', { name: 'Enviar una de prueba' }).click();
  await expect(page.locator('[data-push-mensaje]')).toContainText('Enviada');

  await page.getByLabel(/Por vencer/).uncheck();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Guardado.')).toBeVisible();
  await expect(page.getByText('Están activadas.')).toBeVisible();
  await page.getByRole('button', { name: 'Desactivar' }).click();
  await expect(page.getByText('Están apagadas.')).toBeVisible();

  await page.reload();
  await expect(page.getByLabel(/Por vencer/)).not.toBeChecked();
});
