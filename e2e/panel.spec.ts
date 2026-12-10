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
  await expect(page.getByRole('heading', { name: 'Números', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Tus números/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Sin dueña/ })).toBeVisible();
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

test('flujos de la cuenta: dónde funciona y «Todos mis números»', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  const donde = page.locator('#donde');
  // Costura lo pide en su configuración del servidor: siempre marcado
  await expect(donde.getByLabel(/Costura \(demo\)/)).toBeChecked();
  await expect(donde.getByLabel(/Costura \(demo\)/)).toBeDisabled();
  await expect(donde.getByLabel(/Respaldo \(demo\)/)).not.toBeChecked();
  await donde.getByLabel(/Respaldo \(demo\)/).check();
  await donde.getByRole('button', { name: 'Guardar dónde funciona' }).click();
  await expect(page.getByRole('status')).toContainText('funciona en los números marcados');
  await expect(page.locator('#donde').getByLabel(/Respaldo \(demo\)/)).toBeChecked();

  await page.goto('/c/respaldo/flujos');
  await expect(page.locator('a.flujo-tarjeta[href="/c/respaldo/flujos/costura"]')).toContainText('Respaldo (demo)');

  await page.goto('/c/costura/chats');
  await page.getByRole('navigation', { name: 'Números' }).getByRole('link', { name: 'Todos mis números' }).click();
  await expect(page).toHaveURL(/numeros=todos/);
  await expect(page.locator('.ficha-numero').first()).toHaveText('Costura (demo)');
  await page.goto('/c/costura?numeros=todos');
  await expect(page.getByRole('heading', { name: 'Tus números' })).toBeVisible();
});

test('pedir una cuenta: queda pendiente, se aprueba y la administradora le asigna un número', async ({ page, browser }) => {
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
  await owner.getByRole('link', { name: /Cuentas/ }).first().click();
  const solicitud = owner.locator('article.solicitud', { hasText: 'Marta' });
  await solicitud.getByRole('button', { name: 'Aprobar' }).click();
  await expect(owner.getByRole('status')).toContainText('Cuenta aprobada');

  await login(page, 'marta', 'clave-de-marta-1');
  await expect(page.getByRole('heading', { name: 'Todavía no tienes números' })).toBeVisible();
  expect((await page.goto('/c/costura/chats'))?.status()).toBe(404);

  // La administradora le asigna el número sin dueña, le cambia el tope y después le quita el acceso
  const cuenta = () => owner.locator('li.cuenta', { hasText: 'Marta' });
  await expect(cuenta()).toContainText('0 de 5 números');
  await cuenta().getByText('Cambiar').click();
  await cuenta().getByLabel('Número para Marta').selectOption({ label: 'Tienda (demo)' });
  await cuenta().getByRole('button', { name: 'Asignar' }).click();
  await expect(owner.getByRole('status')).toContainText('Número asignado');
  await expect(cuenta()).toContainText('1 de 5 números');
  await expect(cuenta()).toContainText('Tienda (demo)');
  await expect(owner.getByRole('heading', { name: /Números sin dueña/ })).toHaveCount(0);

  await page.goto('/');
  await expect(page.locator('a.tarjeta.conexion')).toHaveCount(1);
  await expect(page.locator('a.tarjeta.conexion')).toContainText('Tienda (demo)');

  await cuenta().getByText('Cambiar').click();
  await cuenta().getByLabel('Tope de números de Marta').fill('1');
  await cuenta().getByRole('button', { name: 'Guardar tope' }).click();
  await expect(owner.getByRole('status')).toContainText('Tope de números actualizado');
  await expect(cuenta()).toContainText('1 de 1 número');

  await cuenta().getByText('Cambiar').click();
  await cuenta().getByRole('button', { name: 'Quitar acceso al panel' }).click();
  await expect(cuenta()).toContainText('sin acceso');
  await page.goto('/c/tienda');
  await expect(page).toHaveURL(/\/login/);
});

test('una cuenta normal ve solo su número y no administra cuentas', async ({ page }) => {
  await login(page, 'vale');
  await expect(page.getByRole('heading', { name: 'Mis números' })).toBeVisible();
  await expect(page.locator('a.tarjeta.conexion')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /Cuentas/ })).toHaveCount(0);
  await page.locator('a.tarjeta.conexion', { hasText: 'Prueba (demo)' }).click();
  await page.locator('summary[aria-label="Cambiar de conexión"]').click();
  await expect(page.locator('.selector-lista')).not.toContainText('Costura');
  expect((await page.goto('/c/costura'))?.status()).toBe(404);
  expect((await page.goto('/cuentas'))?.status()).toBe(404);
});

test('agregar un número: QR, escaneo simulado, desvincular y eliminar', async ({ page }) => {
  await login(page, 'vale');
  await page.getByRole('link', { name: /Agregar número/ }).click();
  await expect(page.getByText('Tienes 1 de 5 números')).toBeVisible();
  await page.getByLabel('Nombre del número').fill('Clases de tejido');
  await page.getByRole('button', { name: /Agregar y mostrar el QR/ }).click();
  await expect(page).toHaveURL(/\/c\/clases-de-tejido/);
  await expect(page.getByRole('status')).toContainText('Número agregado');
  await expect(page.locator('#estado')).toContainText('Esperando QR');
  await expect(page.locator('#estado svg')).toBeVisible();

  await page.getByRole('button', { name: 'Simular escaneo' }).click();
  await expect(page.locator('#estado')).toContainText('Conectada');

  await page.getByRole('link', { name: 'Desvincular WhatsApp' }).click();
  await page.getByRole('button', { name: 'Sí, desvincular' }).click();
  await expect(page.getByRole('status')).toContainText('WhatsApp desvinculado');
  await expect(page.locator('#estado')).toContainText('Detenida');
  await page.getByRole('button', { name: 'Conectar' }).click();
  await expect(page.locator('#estado')).toContainText('Esperando QR');

  await page.getByRole('link', { name: 'Eliminar número' }).click();
  await page.getByRole('button', { name: 'Sí, eliminar número' }).click();
  await expect(page.getByRole('status')).toContainText('Número eliminado');
  await expect(page.locator('a.tarjeta.conexion')).toHaveCount(1);
  expect((await page.goto('/c/clases-de-tejido'))?.status()).toBe(404);
});

test('IA de la cuenta: encendido, números, contexto general y versiones', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura');
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'IA' }).click();
  await expect(page.getByRole('heading', { name: 'IA', exact: true })).toBeVisible();
  const ajustes = page.locator('#ajustes');
  await expect(ajustes.getByLabel('IA encendida en mi cuenta')).toBeChecked();
  await expect(ajustes.getByLabel(/Respaldo \(demo\)/)).toBeChecked();
  await ajustes.getByLabel(/Respaldo \(demo\)/).uncheck();
  await ajustes.getByLabel(/Respuestas máximas/).fill('15');
  await ajustes.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('status')).toContainText('la IA usa estos ajustes');
  await expect(page.locator('#ajustes').getByLabel(/Respaldo \(demo\)/)).not.toBeChecked();
  await expect(page.locator('#ajustes').getByLabel(/Respuestas máximas/)).toHaveValue('15');

  const contexto = page.locator('#contexto');
  await expect(contexto.getByLabel('Contexto')).toHaveValue(/18 Proyectos de Costura/);
  await contexto.getByLabel('Contexto').fill('Vendemos guías de costura.\nPago: {{banco}}');
  await contexto.getByRole('button', { name: 'Revisar cambios' }).click();
  await expect(page.getByRole('heading', { name: 'Revisar cambios' })).toBeVisible();
  await expect(page.locator('.diff-mas').first()).toContainText('Vendemos guías de costura.');
  await page.getByRole('button', { name: 'Guardar como versión 2' }).click();
  await expect(page.getByRole('status')).toContainText('Contexto guardado');
  await expect(page.locator('#contexto').getByLabel('Contexto')).toHaveValue('Vendemos guías de costura.\nPago: {{banco}}');

  page.once('dialog', (d) => void d.accept());
  await page.locator('.versiones').getByRole('button', { name: 'activar' }).click();
  await expect(page.getByRole('status')).toContainText('Versión activada');
  await expect(page.locator('#contexto').getByLabel('Contexto')).toHaveValue(/18 Proyectos de Costura/);
});

test('IA de un flujo: contexto propio y momentos en que responde', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  const card = page.locator('#ia');
  await expect(card).toContainText('Usa su propio contexto (versión 1).');
  await expect(card).toContainText('Responde en 6 de 7 momentos.');
  await card.getByRole('link', { name: /Contexto y momentos de la IA/ }).click();
  await expect(page.getByRole('heading', { name: 'IA de este flujo' })).toBeVisible();
  await expect(page.locator('#usa')).toContainText('su propio contexto');

  const momentos = page.locator('#momentos');
  await expect(momentos.getByRole('checkbox', { name: /^Terminado/ })).not.toBeChecked();
  await momentos.getByRole('checkbox', { name: /^Pagado/ }).uncheck();
  await momentos.getByRole('button', { name: 'Guardar momentos' }).click();
  await expect(page.getByRole('status')).toContainText('responde en los momentos marcados');
  await expect(page.locator('#momentos').getByRole('checkbox', { name: /^Pagado/ })).not.toBeChecked();
  await expect(page.locator('#momentos').getByRole('checkbox', { name: /^Esperando aporte/ })).toBeChecked();

  const contexto = page.locator('#contexto');
  await expect(contexto.getByLabel('Contexto')).toHaveValue(/Taller de costura online/);
  await contexto.getByLabel('Contexto').fill('Contexto solo para el flujo de costura.\nPago: {{banco}}');
  await contexto.getByRole('button', { name: 'Revisar cambios' }).click();
  await expect(page.locator('.diff-mas').first()).toContainText('Contexto solo para el flujo de costura.');
  await page.getByRole('button', { name: 'Guardar como versión 2' }).click();
  await expect(page.getByRole('status')).toContainText('Contexto guardado');
  await expect(page.locator('#usa')).toContainText('versión 2');

  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Usar el contexto general' }).click();
  await expect(page.getByRole('status')).toContainText('usa ahora el contexto general');
  await page.goto('/c/costura/flujos/costura');
  await expect(page.locator('#ia')).toContainText('Usa el contexto general de la cuenta.');
  await expect(page.locator('#ia')).toContainText('Responde en 5 de 7 momentos.');
});

test('Cuentas: gasto de IA y permiso para usarla', async ({ page }) => {
  await login(page);
  await page.goto('/cuentas');
  const demo = page.locator('li.cuenta', { hasText: '@demo' });
  await expect(demo.locator('.cuenta-ia')).toContainText(/IA: US\$ 0,\d\d en 30 días/);
  await expect(page.locator('.solicitud').getByLabel('Puede usar IA')).toBeChecked();

  const vale = page.locator('li.cuenta', { hasText: '@vale' });
  await vale.locator('summary', { hasText: 'Cambiar' }).click();
  await vale.getByLabel('Puede usar IA').uncheck();
  await vale.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('la IA ya no responde');
  await expect(page.locator('li.cuenta', { hasText: '@vale' }).locator('.cuenta-ia')).toHaveText(/Sin IA/);

  const vale2 = page.locator('li.cuenta', { hasText: '@vale' });
  await vale2.locator('summary', { hasText: 'Cambiar' }).click();
  await vale2.getByLabel('Puede usar IA').check();
  await vale2.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('puede usar la IA');
});

test('Probar la IA: conversación de prueba sin enviar nada por WhatsApp', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/ia');
  await page.locator('#probar').getByRole('link', { name: /Probar la IA/ }).click();
  await expect(page.getByRole('heading', { name: 'Probar la IA' })).toBeVisible();
  await page.locator('#donde').getByLabel('Empieza la prueba').selectOption('costura|waiting_payment');
  await page.locator('#donde').getByRole('button', { name: 'Empezar' }).click();
  await expect(page.locator('#conversacion')).toContainText('Ahora te enviamos todo');

  await page.getByLabel('Mensaje de la clienta').fill('¿Hacen envíos del libro impreso?');
  await page.getByRole('button', { name: 'Enviar como clienta' }).click();
  await expect(page.locator('#conversacion .por-ai').last()).toContainText('Déjame revisarlo');
  await expect(page.locator('#conversacion')).toContainText('Te avisaría en tu chat «Yo»');

  await page.getByLabel('Mensaje de la clienta').fill('ya pagué');
  await page.getByRole('button', { name: 'Enviar como clienta' }).click();
  await expect(page.locator('#conversacion')).toContainText('El bot entendió que dice que ya pagó');
});
