import { expect, type Page, test } from '@playwright/test';

const USER = 'demo';
const PASSWORD = 'demo-panel-2026';

async function login(page: Page, user = USER, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Clave').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

test.describe.configure({ mode: 'serial' });

test('login: clave incorrecta y luego correcta', async ({ page }) => {
  await login(page, USER, 'clave-equivocada');
  await expect(page.getByRole('alert')).toContainText('Usuario o clave incorrectos');
  await login(page);
  await expect(page.getByRole('heading', { name: 'Conexiones' })).toBeVisible();
  await expect(page.getByText('Datos de demostración')).toBeVisible();
});

test('resumen de la conexión, estado y QR de la conexión sin vincular', async ({ page }) => {
  await login(page);
  await page.locator('a.tarjeta', { hasText: 'Costura (demo)' }).click();
  await expect(page.locator('#estado')).toContainText('Conectada');
  await expect(page.getByText('comprobante por revisar')).toBeVisible();
  await page.goto('/c/prueba');
  await expect(page.locator('#estado')).toContainText('Esperando QR');
  await expect(page.locator('#estado svg')).toBeVisible();
});

test('chats: buscar, filtrar, abrir, pausar y reactivar, etiquetar', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/chats');
  await expect(page.locator('ul.chats > li')).toHaveCount(12);

  await page.getByLabel('Buscar').fill('josefina');
  await expect(page.locator('ul.chats > li')).toHaveCount(1); // htmx actualiza la lista sin recargar
  await expect(page).toHaveURL(/q=josefina/);
  await page.getByLabel('Buscar').fill('');
  await page.getByLabel('Etiqueta').selectOption('revisar');
  await expect(page.locator('ul.chats > li')).toHaveCount(1);
  await expect(page.locator('ul.chats')).toContainText('Francisca');
  await page.getByLabel('Etiqueta').selectOption('');
  await page.getByLabel('Estado').selectOption('pagado');
  await expect(page.locator('ul.chats > li')).toHaveCount(2);

  await page.locator('ul.chats a', { hasText: 'Hilda' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Hilda');
  await page.getByLabel('Duración de la pausa').selectOption({ label: '1 h' });
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByText('Pausado hasta')).toBeVisible();
  await expect(page.getByText('(panel: demo)')).toBeVisible();
  await page.getByRole('button', { name: 'Reactivar el bot' }).click();
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible();

  await page.getByLabel('Etiqueta', { exact: true }).fill('llamar');
  await page.getByRole('button', { name: 'Agregar' }).click();
  await expect(page.locator('.etiquetas-editables')).toContainText('llamar');
  await page.getByRole('button', { name: 'Quitar llamar' }).click();
  await expect(page.locator('.etiquetas-editables')).not.toContainText('llamar');
});

test('exportar CSV con los filtros', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/chats?estado=pagado');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'CSV (Excel)' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^chats-costura-\d{8}\.csv$/);
  const text = (await (await file.createReadStream()).toArray()).join('');
  expect(text.startsWith('﻿fecha;nombre;telefono')).toBe(true);
  expect(text).toContain('Hilda');
  expect(text).not.toContain('Josefina');
});

test('embudo por paso', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/embudo');
  await page.getByRole('navigation', { name: 'Período' }).getByRole('link', { name: 'Todo' }).click();
  await expect(page.getByRole('heading', { name: /clientas iniciaron el flujo/ })).toBeVisible();
  await expect(page.locator('ol.etapas')).toContainText('Enviaron un comprobante válido');
  await expect(page.getByRole('heading', { name: 'Secuencia principal' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Si paga' })).toBeVisible();
});

test('flujos: un error no se guarda; un cambio válido crea una versión nueva y se puede volver atrás', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  const bienvenida = page.locator('textarea[name="texto:bienvenida"]');
  const original = await bienvenida.inputValue();

  await bienvenida.fill('');
  await page.getByRole('button', { name: 'Revisar cambios' }).click();
  await expect(page.getByRole('alert')).toContainText('No se guardó');

  await page.locator('textarea[name="texto:bienvenida"]').fill(`${original}\n(prueba e2e)`);
  await page.getByRole('button', { name: 'Revisar cambios' }).click();
  await expect(page.getByText('1 cambio respecto a la versión 1')).toBeVisible();
  await expect(page.locator('table.diferencias')).toContainText('(prueba e2e)');
  await page.getByRole('button', { name: 'Guardar como versión 2' }).click();
  await expect(page.getByRole('status')).toContainText('Flujo guardado');
  await expect(page.locator('.version-actual')).toContainText('Versión 2');

  page.once('dialog', (d) => void d.accept());
  await page.getByText('Versiones anteriores (1)').click();
  await page.locator('.historial li', { hasText: 'Versión 1' }).getByRole('button', { name: 'activar' }).click();
  await expect(page.getByRole('status')).toContainText('Versión activada');
  await expect(page.locator('textarea[name="texto:bienvenida"]')).toHaveValue(original);
});

test('flujos: agregar un mensaje y crear un flujo nuevo', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  const principal = page.locator('#secuencia-inicio');
  await principal.getByText('Agregar', { exact: true }).click();
  await principal.getByRole('button', { name: 'Mensaje', exact: true }).click();
  await expect(page.locator('textarea[name="texto:mensaje_1"]')).toBeVisible();
  await expect(page.locator('textarea[name="texto:mensaje_1"]')).toHaveValue('Escribe aquí tu mensaje ✍️');

  const pdf = page.locator('#p-pdf_bolsos');
  await pdf.locator('input[type=file]').setInputFiles({ name: 'Bolsos Nuevos.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
  await pdf.getByRole('button', { name: 'Subir archivo' }).click();
  await expect(page.locator('select[name="archivo:pdf_bolsos"]')).toHaveValue('bolsos-nuevos.pdf');
  await expect(page.locator('input[name="nombre:pdf_bolsos"]')).toHaveValue('Bolsos Nuevos.pdf');
  // El borrador sigue: el mensaje agregado antes no se perdió
  await expect(page.locator('textarea[name="texto:mensaje_1"]')).toBeVisible();

  await page.goto('/c/costura/flujos');
  await page.getByLabel('Nombre').fill('Clases de tejido');
  await page.getByLabel('Frase que lo inicia').fill('quiero tejer');
  await page.getByRole('button', { name: 'Crear flujo' }).click();
  await expect(page.getByRole('status')).toContainText('Flujo creado');
  await expect(page.getByRole('heading', { name: 'Clases de tejido' })).toBeVisible();
  await expect(page.locator('.encabezado')).toContainText('Apagado');
});

test('pedir una cuenta: queda pendiente hasta que la dueña la aprueba', async ({ page, browser }) => {
  await page.goto('/registro');
  await page.getByLabel('Tu nombre').fill('Marta');
  await page.getByLabel('Usuario').fill('marta');
  await page.locator('input[name=clave]').fill('clave-de-marta-1');
  await page.getByLabel('Repite la clave').fill('clave-de-marta-1');
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByRole('status')).toContainText('Solicitud enviada');
  await login(page, 'marta', 'clave-de-marta-1');
  await expect(page.getByRole('alert')).toContainText('espera aprobación');

  const owner = await browser.newPage();
  await login(owner);
  await owner.getByRole('link', { name: /Cuentas/ }).click();
  const solicitud = owner.locator('article.solicitud', { hasText: 'Marta' });
  await solicitud.getByLabel('Prueba (demo)').check();
  await solicitud.getByRole('button', { name: 'Aprobar' }).click();
  await expect(owner.getByRole('status')).toContainText('Cuenta aprobada');

  await login(page, 'marta', 'clave-de-marta-1');
  await expect(page).toHaveURL(/\/c\/prueba$/);
  const blocked = await page.goto('/c/costura/chats');
  expect(blocked?.status()).toBe(404);

  // La dueña le cambia el acceso y después se lo quita
  const cuenta = owner.locator('li.cuenta', { hasText: 'Marta' });
  await expect(cuenta).toContainText('Prueba (demo)');
  await cuenta.getByText('Cambiar').click();
  await cuenta.getByLabel('Costura (demo)').check();
  await cuenta.getByRole('button', { name: 'Guardar acceso' }).click();
  await expect(owner.getByRole('status')).toContainText('Acceso actualizado');
  await expect(owner.locator('li.cuenta', { hasText: 'Marta' })).toContainText('Costura (demo)');
  await owner.locator('li.cuenta', { hasText: 'Marta' }).getByText('Cambiar').click();
  await owner.getByRole('button', { name: 'Quitar acceso al panel' }).click();
  await expect(owner.locator('li.cuenta', { hasText: 'Marta' })).toContainText('sin acceso');
  await page.goto('/c/prueba');
  await expect(page).toHaveURL(/\/login/);
});
