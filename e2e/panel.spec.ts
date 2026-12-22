import { expect, type Page, test } from '@playwright/test';

const USER = 'demo';
const PASSWORD = 'demo-panel-2026';

async function login(page: Page, user = USER, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Clave').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await listo(page);
}

/** El panel cambia de página sin recargar (hx-boost): espera a que termine el pedido en curso. */
async function listo(page: Page): Promise<void> {
  await expect(page.locator('.htmx-request')).toHaveCount(0);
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

test('resumen de ventas, página del número y QR de la conexión sin vincular', async ({ page }) => {
  await login(page);
  await page.locator('a.tarjeta', { hasText: 'Costura (demo)' }).click();
  await expect(page.getByRole('heading', { name: 'Resumen de ventas' })).toBeVisible();
  await expect(page.getByText('Ritmo de ventas por hora')).toBeVisible();
  await page.getByRole('link', { name: '7 días' }).click();
  await expect(page.getByText('Ritmo de ventas por día')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ventas por flujo' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Número' }).click();
  await expect(page.locator('#estado')).toContainText('Conectada');
  // Los avisos del bot (lo que llega al chat «Yo») también quedan en el Resumen y se marcan como leídos.
  await page.goto('/c/costura');
  const avisos = page.locator('#avisos');
  await expect(avisos).toContainText('Comprobante por revisar');
  await avisos.getByRole('button', { name: 'Marcar como leídos' }).click();
  await expect(page.locator('#avisos')).toHaveCount(0);
  await page.goto('/c/prueba/numero');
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
  await page.getByText('Filtros', { exact: true }).click();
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
  await expect(page.locator('#panel-contacto').getByText('Pausado hasta')).toBeVisible();
  await expect(page.getByText('(panel: demo)')).toBeVisible();
  await page.getByRole('button', { name: 'Reactivar el bot' }).click();
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible();

  await page.getByLabel('Agregar etiqueta').fill('llamar');
  await page.getByRole('button', { name: 'Agregar' }).click();
  await expect(page.locator('.etiquetas-editables')).toContainText('llamar');
  await page.getByRole('button', { name: 'Quitar llamar' }).click();
  await expect(page.locator('.etiquetas-editables')).not.toContainText('llamar');
});

test('exportar CSV con los filtros', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/chats?estado=pagado');
  const download = page.waitForEvent('download');
  await page.getByText('Exportar', { exact: true }).click();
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
  // El lienzo: se toca el bloque y se abre su panel lateral
  await expect(page.locator('.lz-lienzo.listo')).toBeVisible();
  await page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
  const bienvenida = page.locator('textarea[name="texto:bienvenida"]');
  await expect(bienvenida).toBeVisible();
  const original = await bienvenida.inputValue();

  await bienvenida.fill('');
  // Con el panel del bloque abierto se guarda desde su pie
  await page.locator('.lz-cajon.abierto').getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('alert')).toContainText('No se guardó');

  // Se reabre solo el bloque con el mensaje vacío
  await page.locator('textarea[name="texto:bienvenida"]').fill(`${original}\n(prueba e2e)`);
  await page.locator('.lz-cajon.abierto').getByRole('link', { name: 'Listo' }).click();
  // …o con el botón de arriba a la derecha
  await page.locator('.barra-editor').getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('status')).toContainText('Flujo guardado');
  await expect(page.locator('.version-actual')).toContainText('Versión 2');

  page.once('dialog', (d) => void d.accept());
  await page.getByRole('link', { name: 'Versiones' }).click();
  await page.getByText('Versiones anteriores (1)').click();
  await page.locator('.historial li', { hasText: 'Versión 1' }).getByRole('button', { name: 'activar' }).click();
  await expect(page.getByRole('status')).toContainText('Versión activada');
  await expect(page.locator('textarea[name="texto:bienvenida"]')).toHaveValue(original);
});

test('flujos: la salida es un bloque fijo que no se mueve con el lienzo', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  await expect(page.locator('.lz-lienzo.listo')).toBeVisible();
  const salida = page.locator('#lz-salir');
  await expect(salida).toContainText('Sin palabra de salida');
  const antes = await salida.boundingBox();
  const lienzo = (await page.locator('.lz-lienzo').boundingBox())!;
  await page.mouse.move(lienzo.x + 400, lienzo.y + lienzo.height - 30);
  await page.mouse.down();
  await page.mouse.move(lienzo.x + 250, lienzo.y + lienzo.height - 90, { steps: 4 });
  await page.mouse.up();
  expect(await salida.boundingBox()).toEqual(antes);
  await salida.locator('.lz-abrir').click();
  const cajon = page.locator('#cajon-salida');
  await expect(cajon.getByRole('button', { name: /Quitar|Borrar/ })).toHaveCount(0);
  await cajon.locator('textarea[name="salida"]').fill('salir');
  await cajon.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('status')).toContainText('Flujo guardado');
  await expect(page.locator('#lz-salir')).toContainText('«salir»');
});

test('flujos: agregar un mensaje y crear un flujo nuevo', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  // En la ventana del primer bloque, la barra fija de arriba agrega al final del bloque
  await page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
  await page.locator('.lz-cajon.abierto .lz-agregar-barra').getByRole('button', { name: 'Mensaje', exact: true }).click();
  await expect(page.locator('textarea[name="texto:mensaje_1"]')).toBeVisible();
  await expect(page.locator('.lz-cajon.abierto .paso-editor').last()).toHaveAttribute('id', 'p-mensaje_1');
  await expect(page.locator('textarea[name="texto:mensaje_1"]')).toHaveValue('Escribe aquí tu mensaje ✍️');

  await page.locator('.lz-cajon.abierto').getByRole('link', { name: 'Listo' }).click();
  await page.locator('.lz-nodo', { hasText: 'Bolsos, Carteras' }).first().locator('.lz-abrir').click();
  const pdf = page.locator('#p-pdf_bolsos');
  const ordenBloque = () => page.locator('.lz-cajon.abierto .paso-editor').evaluateAll((els) => els.map((e) => e.id));
  const ordenAntes = await ordenBloque();
  await page.evaluate(() => ((globalThis as unknown as { marca: number }).marca = 1));
  // Un archivo que no es PDF: el error sale en el mismo mensaje, sin recargar
  await pdf.locator('input[type=file]').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from('png') });
  await pdf.getByRole('button', { name: 'Subir archivo' }).click();
  await expect(page.locator('#p-pdf_bolsos .aviso-subida')).toBeVisible();
  await pdf.locator('input[type=file]').setInputFiles({ name: 'Bolsos Nuevos.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
  await pdf.getByRole('button', { name: 'Subir archivo' }).click();
  await expect(page.locator('select[name="archivo:pdf_bolsos"]')).toHaveValue('bolsos-nuevos.pdf');
  await expect(page.locator('input[name="nombre:pdf_bolsos"]')).toHaveValue('Bolsos Nuevos.pdf');
  await expect(page.locator('#p-pdf_bolsos .aviso-subida')).toHaveCount(0);
  // Sin recargar: la ventana del bloque sigue abierta y el orden no cambió
  expect(await page.evaluate(() => (globalThis as unknown as { marca?: number }).marca)).toBe(1);
  await expect(page.locator('.lz-cajon.abierto')).toHaveCount(1);
  expect(await ordenBloque()).toEqual(ordenAntes);
  // El borrador sigue: el mensaje agregado antes no se perdió
  await expect(page.locator('textarea[name="texto:mensaje_1"]')).toHaveCount(1);
  // La ventana del bloque se cierra con Esc; la lista de antes sigue disponible
  await page.keyboard.press('Escape');
  await expect(page.locator('.lz-cajon.abierto')).toHaveCount(0);
  // Hay cambios sin guardar: pregunta antes de salir
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('link', { name: 'Lista', exact: true }).click();
  await expect(page.locator('#secuencia-inicio')).toBeVisible();

  await page.goto('/c/costura/flujos');
  await page.getByLabel('Nombre').fill('Clases de tejido');
  await page.getByLabel('Frase que lo inicia').fill('quiero tejer');
  await page.getByRole('button', { name: 'Crear flujo' }).click();
  await expect(page.getByRole('status')).toContainText('Flujo creado');
  await expect(page.getByRole('heading', { name: 'Clases de tejido' })).toBeVisible();
  await expect(page.locator('.encabezado').getByRole('switch')).toHaveAttribute('aria-checked', 'false');
});

test('flujos de la cuenta: dónde funciona y «Todos mis números»', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  await page.getByRole('link', { name: 'Dónde funciona' }).click();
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
  await expect(page.locator('.flujo-tarjeta', { has: page.locator('a[href="/c/respaldo/flujos/costura"]') })).toContainText('Respaldo (demo)');

  await page.goto('/c/costura/chats');
  await page.getByRole('navigation', { name: 'Números' }).getByRole('link', { name: 'Todos mis números' }).click();
  await expect(page).toHaveURL(/numeros=todos/);
  await expect(page.locator('.ficha-numero').first()).toHaveText('Costura (demo)');
  await page.goto('/c/costura?numeros=todos');
  await expect(page.getByRole('link', { name: 'Todos mis números' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Resumen de ventas' })).toBeVisible();
});

test('pedir una cuenta: queda pendiente, se aprueba y el administrador le asigna un número', async ({ page, browser }) => {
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

  // El administrador le asigna el número sin dueña, le cambia el tope y después le quita el acceso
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

  // «Cambiar» sigue abierto después de cada botón
  await cuenta().getByLabel('Tope de números de Marta').fill('1');
  await cuenta().getByRole('button', { name: 'Guardar tope' }).click();
  await expect(owner.getByRole('status')).toContainText('Tope de números actualizado');
  await expect(cuenta()).toContainText('1 de 1 número');

  owner.once('dialog', (d) => void d.accept());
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
  await page.getByRole('button', { name: 'Agregar número' }).click();
  await expect(page).toHaveURL(/\/c\/clases-de-tejido\/numero/);
  await expect(page.getByRole('status')).toContainText('Número agregado');
  await expect(page.locator('#estado')).toContainText('Esperando QR');
  await expect(page.locator('#estado svg')).toBeVisible();

  await page.getByRole('link', { name: 'Vincular con un código' }).click();
  await page.getByLabel(/Teléfono de WhatsApp/).fill('9 1234 5678');
  await page.getByRole('button', { name: 'Pedir código' }).click();
  await expect(page.locator('#estado')).toContainText('DEMO-0001');
  await expect(page.locator('#estado')).toContainText('+56 9 1234 5678');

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

test('IA dentro de cada flujo: prompt, versiones, momentos y límite', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura');
  await expect(page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'IA' })).toHaveCount(0);
  await page.goto('/c/costura/flujos/costura');
  await page.getByRole('link', { name: 'IA del flujo' }).click();
  const card = page.locator('#ia');
  await expect(card).toContainText('Prompt guardado (versión 2).');
  await expect(card).toContainText('Responde en 6 de 7 momentos.');
  await card.getByRole('link', { name: /Abrir la IA de este flujo/ }).click();
  await expect(page.getByRole('heading', { name: 'IA de este flujo' })).toBeVisible();

  const prompt = page.locator('#contexto');
  await expect(prompt.getByLabel('Prompt')).toHaveValue(/Taller de costura online/);
  await prompt.getByLabel('Prompt').fill('Prompt completo del flujo de costura.\nPago: {{banco}}');
  await prompt.getByRole('button', { name: 'Revisar cambios' }).click();
  await expect(page.getByRole('heading', { name: 'Revisar cambios' })).toBeVisible();
  await expect(page.locator('.diff-mas').first()).toContainText('Prompt completo del flujo de costura.');
  await page.getByRole('button', { name: 'Guardar como versión 3' }).click();
  await expect(page.getByRole('status')).toContainText('Prompt guardado');
  await expect(page.locator('#contexto').getByLabel('Prompt')).toHaveValue('Prompt completo del flujo de costura.\nPago: {{banco}}');

  page.once('dialog', (d) => void d.accept());
  await page.locator('.versiones li', { hasText: 'Versión 1' }).getByRole('button', { name: 'activar' }).click();
  await expect(page.getByRole('status')).toContainText('Versión activada');
  await expect(page.locator('#contexto').getByLabel('Prompt')).toHaveValue(/18 Proyectos de Costura/);

  const momentos = page.locator('#momentos');
  await expect(momentos.getByRole('checkbox', { name: /^Terminado/ })).not.toBeChecked();
  await momentos.getByRole('checkbox', { name: /^Pagado/ }).uncheck();
  await momentos.getByRole('button', { name: 'Guardar momentos' }).click();
  await expect(page.getByRole('status')).toContainText('responde en los momentos marcados');
  await expect(page.locator('#momentos').getByRole('checkbox', { name: /^Pagado/ })).not.toBeChecked();

  const limite = page.locator('#limite');
  await limite.getByLabel(/Respuestas máximas/).fill('15');
  await limite.getByRole('button', { name: 'Guardar límite' }).click();
  await expect(page.getByRole('status')).toContainText('la IA usa este límite');
  await expect(page.locator('#limite').getByLabel(/Respuestas máximas/)).toHaveValue('15');

  await page.goto('/c/costura/flujos/costura');
  await expect(page.locator('#ia')).toContainText('Prompt guardado (versión 1).');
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
  // «Cambiar» sigue abierto después de guardar
  await vale2.getByLabel('Puede usar IA').check();
  await vale2.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('puede usar la IA');
});

test('Probar la IA: conversación de prueba sin enviar nada por WhatsApp', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura/ia');
  await page.locator('#probar').getByRole('link', { name: /Probar en este flujo/ }).click();
  await expect(page.getByRole('heading', { name: 'Probar la IA' })).toBeVisible();
  await page.locator('#donde').getByLabel('Empieza la prueba').selectOption('costura|waiting_payment');
  await page.locator('#donde').getByRole('button', { name: 'Empezar' }).click();
  await listo(page);
  await expect(page.locator('#conversacion')).toContainText('Ahora te enviamos todo');

  await page.getByLabel('Mensaje de la clienta').fill('¿Hacen envíos del libro impreso?');
  await page.getByRole('button', { name: 'Enviar como clienta' }).click();
  await listo(page);
  await expect(page.locator('#conversacion .por-ai').last()).toContainText('Déjame revisarlo');
  await expect(page.locator('#conversacion')).toContainText('Te avisaría en tu chat «Yo»');

  await page.getByLabel('Mensaje de la clienta').fill('ya pagué');
  await page.getByRole('button', { name: 'Enviar como clienta' }).click();
  await listo(page);
  await expect(page.locator('#conversacion')).toContainText('El bot entendió que dice que ya pagó');
});

test('flujos: el interruptor de la lista apaga y enciende con un clic', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos');
  const sw = page.getByRole('switch', { name: /^Costura: encendido/ });
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  await expect(page.getByRole('status')).toContainText('Flujo apagado');
  await expect(page.getByRole('switch', { name: /^Costura: apagado/ })).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('switch', { name: /^Costura: apagado/ }).click();
  await expect(page.getByRole('status')).toContainText('Flujo encendido');
  await expect(page.getByRole('switch', { name: /^Costura: encendido/ })).toBeVisible();
});

test('flujos: subir y bajar mensajes no recarga la página y el orden se guarda', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  await page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
  const cajon = page.locator('.lz-cajon.abierto');
  const ids = () => cajon.locator('.paso-editor').evaluateAll((els) => els.map((e) => e.id));
  const antes = await ids();
  await page.evaluate(() => ((globalThis as unknown as { marca: number }).marca = 1));
  await cajon.locator('.paso-editor').first().hover();
  await cajon.locator('.paso-editor').first().getByRole('button', { name: 'Bajar el mensaje' }).click();
  expect(await ids()).toEqual([antes[1], antes[0], ...antes.slice(2)]);
  expect(await page.evaluate(() => (globalThis as unknown as { marca?: number }).marca)).toBe(1); // no se recargó
  await expect(cajon.locator('.paso-editor').first().getByRole('button', { name: 'Subir el mensaje' })).toBeDisabled();
  await cajon.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('status')).toContainText('Flujo guardado');
  // Al volver, la ventana del bloque se reabre sola, con el orden guardado
  await expect(page.locator('.lz-cajon.abierto')).toHaveId('cajon-inicio-0');
  expect(await page.locator('.lz-cajon.abierto .paso-editor').evaluateAll((els) => els.map((e) => e.id))).toEqual([antes[1], antes[0], ...antes.slice(2)]);
});

test('flujos: agregar y borrar bloques no recarga ni cierra la ventana', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/flujos/costura');
  await page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
  const cajon = page.locator('.lz-cajon.abierto');
  const ids = () => cajon.locator('.paso-editor').evaluateAll((els) => els.map((e) => e.id));
  const antes = await ids();
  const vista = () => page.locator('.lz-mundo').evaluate((e) => (e as unknown as { style: { transform: string } }).style.transform);
  const vistaAntes = await vista();
  // La marca va en <main>: se pierde si se cambia la página, aunque sea con htmx
  await page.locator('main').evaluate((m) => m.setAttribute('data-marca', '1'));
  const mismaPagina = () => expect(page.locator('main[data-marca]')).toHaveCount(1);

  await cajon.locator('textarea').first().fill('Texto sin guardar');
  for (const nombre of ['Mensaje', 'Nota de voz']) {
    const n = (await ids()).length;
    await cajon.locator('.lz-agregar-barra').getByRole('button', { name: nombre, exact: true }).click();
    await expect(cajon.locator('.paso-editor')).toHaveCount(n + 1);
    await expect(cajon.locator('.paso-editor').last()).toBeInViewport();
  }
  await mismaPagina();
  await expect(cajon.locator('textarea').first()).toHaveValue('Texto sin guardar');

  for (let n = antes.length + 1; n >= antes.length; n--) {
    await cajon.locator('.paso-editor').last().hover();
    await cajon.locator('.paso-editor').last().getByRole('button', { name: 'Borrar el mensaje' }).click();
    await expect(cajon.locator('.paso-editor')).toHaveCount(n);
  }
  expect(await ids()).toEqual(antes);
  await mismaPagina();
  expect(await vista()).toBe(vistaAntes);
  await cajon.getByRole('link', { name: 'Listo' }).click();
  await expect(cajon).toHaveCount(0);

  // Quitar una espera junta dos bloques y no abre otra ventana
  const esperas = await page.locator('.lz-nodo.lz-espera').count();
  await page.locator('.lz-nodo.lz-espera').first().locator('.lz-abrir').click();
  await cajon.locator('.paso-espera').hover();
  await cajon.getByRole('button', { name: 'Borrar la espera' }).click();
  await expect(page.locator('.lz-nodo.lz-espera')).toHaveCount(esperas - 1);
  await expect(cajon).toHaveCount(0);
  // El lienzo sigue vivo: se abre otro bloque, y se agrega con el «+ Bloque»
  await page.locator('.lz-nodo', { hasText: 'Texto sin guardar' }).first().locator('.lz-abrir').click();
  await expect(cajon).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.locator('.lz-agregar > summary').click();
  await page.locator('.lz-agregar').getByRole('button', { name: 'Esperar respuesta' }).click();
  await expect(page.locator('.lz-nodo.lz-espera')).toHaveCount(esperas);
  await expect(page.locator('.lz-lienzo.listo')).toBeVisible();
  await mismaPagina();

  // En la lista, igual
  await page.goto('/c/costura/flujos/costura?modo=lista');
  await page.locator('main').evaluate((m) => m.setAttribute('data-marca', '1'));
  const pasos = page.locator('#secuencia-inicio > .hilo > .paso-editor');
  const total = await pasos.count();
  await pasos.first().hover();
  await pasos.first().getByRole('button', { name: 'Duplicar el mensaje' }).click();
  await expect(pasos).toHaveCount(total + 1);
  await mismaPagina();
  // El único mensaje de una secuencia no se puede borrar: se avisa sin recargar
  const paga = page.locator('#secuencia-si_paga > .hilo > .paso-editor');
  for (let n = (await paga.count()) - 1; n >= 1; n--) {
    await paga.last().hover();
    await paga.last().getByRole('button', { name: /^Borrar/ }).first().click();
    await expect(paga).toHaveCount(n);
  }
  await paga.first().hover();
  await paga.first().getByRole('button', { name: /^Borrar/ }).first().click();
  await expect(page.locator('.aviso-accion')).toContainText('al menos un mensaje');
  await mismaPagina();
});

test('en el celular, «Atrás» reemplaza al botón de cuentas y vuelve a la página anterior', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto('/c/costura/chats?vista=todos');
  const atras = page.getByRole('link', { name: 'Atrás', exact: true });
  const cuentas = page.locator('.usuario a.cuentas');
  await expect(atras).toHaveCount(0);
  await cuentas.click();
  await expect(page).toHaveURL(/\/cuentas$/);
  await expect(cuentas).toBeHidden();
  // De una a otra y guardando algo entremedio, sigue volviendo a donde se estaba
  await page.getByRole('link', { name: 'Notificaciones' }).click();
  await expect(page).toHaveURL(/\/notificaciones$/);
  await expect(cuentas).toBeHidden();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Guardado.')).toBeVisible();
  await atras.click();
  await expect(page).toHaveURL(/\/c\/costura\/chats\?vista=todos$/);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await expect(cuentas).toBeVisible();

  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto('/cuentas');
  await expect(cuentas).toBeVisible();
  await expect(atras).toBeHidden();
});

test('en el celular, «Resumen» va al medio, más grande y sin texto', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto('/c/costura/chats');
  const secciones = page.getByRole('navigation', { name: 'Secciones' });
  const caja = async (name: string) => (await secciones.getByRole('link', { name }).locator('.icono').boundingBox())!;
  const orden = ['Embudo', 'Flujos', 'Resumen', 'Chats', 'Número'];
  const cajas = [];
  for (const n of orden) cajas.push(await caja(n));
  const centros = cajas.map((c) => c.x + c.width / 2);
  expect(centros).toEqual([...centros].sort((a, b) => a - b));
  expect(Math.abs(centros[2]! - 195)).toBeLessThan(1);
  expect(cajas[2]!.width).toBeGreaterThan(cajas[0]!.width * 1.5);
  expect((await secciones.getByText('Resumen').boundingBox())!.width).toBeLessThanOrEqual(1);
  await secciones.getByRole('link', { name: 'Resumen' }).click();
  await expect(page).toHaveURL(/\/c\/costura$/);
});

test('cambiar de sección no recarga la página', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura');
  const marca = () => page.evaluate(() => (globalThis as unknown as { marca?: number }).marca);
  await page.evaluate(() => ((globalThis as unknown as { marca: number }).marca = 1));
  const secciones = page.getByRole('navigation', { name: 'Secciones' });
  await secciones.getByRole('link', { name: 'Embudo' }).click();
  await expect(page).toHaveURL(/\/c\/costura\/embudo$/);
  await expect(secciones.getByRole('link', { name: 'Embudo' })).toHaveAttribute('aria-current', 'page');
  await secciones.getByRole('link', { name: 'Flujos' }).click();
  await expect(page).toHaveURL(/\/c\/costura\/flujos$/);
  await expect(page).toHaveTitle(/Flujos/);
  // El lienzo del editor también se arma al llegar sin recargar
  await page.locator('a.flujo-enlace[href$="/flujos/costura"]').click();
  await expect(page.locator('.lz-lienzo.listo')).toBeVisible();
  await page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
  await expect(page.locator('.lz-cajon.abierto')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await secciones.getByRole('link', { name: 'Chats' }).click();
  await expect(page.locator('ul.chats > li').first()).toBeVisible();
  // Atrás también funciona sin recargar
  await page.goBack();
  await listo(page);
  await expect(page.locator('.lz-lienzo.listo')).toBeVisible();
  expect(await marca()).toBe(1);
});

test('bandeja: «Te esperan», respuesta rápida, adjunto y aprobar un comprobante', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/chats');
  await page.getByRole('navigation', { name: 'Qué chats ver' }).getByRole('link', { name: /Te esperan/ }).click();
  await expect(page).toHaveURL(/vista=esperan/);
  await page.locator('ul.chats a', { hasText: 'Francisca' }).click();
  await listo(page);
  await expect(page).toHaveURL(/chats\/\d+\?vista=esperan/);
  await expect(page.getByRole('img', { name: 'Imagen que envió la clienta' })).toBeVisible();

  // Lo escrito no se pierde al guardar una nota; la respuesta rápida llena el cuadro.
  const cuadro = page.getByLabel('Mensaje para la clienta');
  await cuadro.fill('a medio escribir');
  await page.getByLabel('Nota privada').fill('Llamar el lunes');
  await page.getByRole('button', { name: 'Guardar nota' }).click();
  await expect(page.getByLabel('Nota privada')).toHaveValue('Llamar el lunes');
  await expect(cuadro).toHaveValue('a medio escribir');
  await page.locator('.rapidas').getByRole('link', { name: 'Pedir comprobante' }).click();
  await expect(cuadro).toHaveValue(/comprobante/);
  await cuadro.fill('');

  await page.getByRole('button', { name: 'Es válido' }).click();
  await expect(page.getByRole('status')).toContainText('Comprobante aprobado');
  await expect(page.locator('p.comprobante.valido')).toContainText('$2.000');

  await page.goto('/c/costura/chats?q=gabi');
  await page.locator('ul.chats a', { hasText: 'Gabi' }).click();
  await listo(page);
  await page.getByLabel('Adjuntar imagen o PDF').setInputFiles({ name: 'catalogo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
  await expect(page.locator('[data-adjunto]')).toContainText('catalogo.pdf');
  await page.locator('#responder').getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Mensaje enviado');
  await expect(page.locator('.mensaje.por-human').last()).toContainText('catalogo.pdf');
});

test('responder a una clienta desde el chat, sin recargar la página', async ({ page }) => {
  await login(page);
  await page.goto('/c/costura/chats');
  await page.locator('ul.chats > li a').first().click();
  await listo(page);
  await page.evaluate(() => ((globalThis as unknown as { marca: number }).marca = 1));
  await page.getByLabel('Mensaje para la clienta').fill('Hola, te escribo desde el panel 😊');
  await page.locator('#responder').getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Mensaje enviado');
  await expect(page.locator('.mensaje.por-human').last()).toContainText('Hola, te escribo desde el panel 😊');
  await expect(page.locator('.mensaje.por-human').last()).toContainText('Escrito por ti');
  await expect(page.getByLabel('Mensaje para la clienta')).toHaveValue('');
  expect(await page.evaluate(() => (globalThis as unknown as { marca?: number }).marca)).toBe(1);
});

test('app instalable: sin internet muestra «Sin conexión» y al volver sigue donde estaba', async ({ page, context }) => {
  await login(page);
  await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
  await context.setOffline(true);
  await page.goto('/c/costura/chats');
  await expect(page.getByRole('heading', { name: 'Sin conexión' })).toBeVisible();
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Reintentar' }).click();
  await expect(page).toHaveURL(/\/c\/costura\/chats$/);
  await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
});
