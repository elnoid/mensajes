import { expect, type Page, test } from '@playwright/test';

/** Ningún botón «recarga» la página: quedan el scroll, lo abierto y lo escrito (pedido del 2026-12-22). */
async function entrar(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Usuario').fill('demo');
  await page.getByLabel('Clave').fill('demo-panel-2026');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Números', exact: true })).toBeVisible();
}
const marcar = (page: Page) => page.locator('main').evaluate((m) => { (m as unknown as { marca: number }).marca = 1; });
const misma = async (page: Page) => expect(await page.locator('main').evaluate((m) => (m as unknown as { marca?: number }).marca)).toBe(1);
const altura = (page: Page) => page.evaluate('window.scrollY') as Promise<number>;


let errores: string[] = [];
test.beforeEach(async ({ page }) => {
  errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  await entrar(page);
});
test.afterEach(() => expect(errores).toEqual([]));

test('chat: pausar, reactivar y etiquetar no borran lo escrito, el adjunto ni la nota', async ({ page }) => {
  await page.goto('/c/costura/chats');
  await page.locator('a.ficha').first().click();
  await expect(page.locator('#responder textarea[name=texto]').last()).toBeVisible();
  const texto = page.locator('.escribir textarea');
  await texto.fill('Hola, te cuento');
  await page.locator('.escribir input[type=file]').setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await page.locator('textarea[name=nota]').fill('nota a medias');
  await marcar(page);
  const url = page.url();
  const intacto = async () => {
    await misma(page);
    await expect(texto).toHaveValue('Hola, te cuento');
    await expect(page.locator('[data-adjunto]')).toContainText('a.pdf');
    await expect(page.locator('textarea[name=nota]')).toHaveValue('nota a medias');
    expect(page.url()).toBe(url);
  };
  const acciones = page.locator('#chat-acciones');
  for (const nombre of ['Atender yo', 'Reactivar el bot', 'Atender yo', 'Reactivar el bot']) {
    if (!(await acciones.getByRole('button', { name: nombre }).isVisible())) continue;
    await acciones.getByRole('button', { name: nombre }).click();
    await expect(page.getByRole('status')).toBeVisible();
    await expect(acciones.getByRole('button', { name: nombre })).toHaveCount(0);
    await intacto();
  }
  await page.getByLabel('Agregar etiqueta').fill('vip e2e');
  await page.getByRole('button', { name: 'Agregar', exact: true }).click();
  await expect(page.locator('.etiquetas-editables')).toContainText('vip e2e');
  await expect(page.getByLabel('Agregar etiqueta')).toHaveValue('');
  await intacto();
  // Una etiqueta inválida avisa ahí mismo
  await page.getByLabel('Agregar etiqueta').fill('a|b');
  await page.getByRole('button', { name: 'Agregar', exact: true }).click();
  await expect(page.locator('#panel-contacto .aviso-form')).toContainText('Escribe una etiqueta');
  await intacto();
  await page.locator('textarea[name=nota]').fill('nota lista');
  await page.getByRole('button', { name: 'Guardar nota' }).click();
  await expect(page.getByRole('status')).toContainText('Nota guardada');
  await expect(page.locator('textarea[name=nota]')).toHaveValue('nota lista');
  await expect(texto).toHaveValue('Hola, te cuento');
  // Enviar vacía el cuadro y el adjunto, y deja el foco
  await page.locator('[data-quitar-adjunto]').click();
  await texto.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#hilo')).toContainText('Hola, te cuento');
  await expect(texto).toHaveValue('');
  await expect(texto).toBeFocused();
  // Enviar vacío avisa sin mover la dirección
  await page.keyboard.press('Enter');
  await expect(page.locator('.aviso-form')).toContainText('Escribe un mensaje');
  await misma(page);
  expect(page.url()).toBe(url);
});

test('chat: lo tecleado mientras se envía queda, y el borrador vuelve al cambiar de chat', async ({ page }) => {
  await page.goto('/c/costura/chats');
  await page.locator('a.ficha').first().click();
  const texto = page.locator('.escribir textarea');
  await page.route('**/responder', async (r) => { await new Promise((f) => setTimeout(f, 500)); await r.continue(); });
  await texto.fill('uno');
  await texto.press('Enter');
  await page.keyboard.type(' y dos');
  await expect(page.getByRole('status')).toContainText('Mensaje enviado');
  await expect(texto).toHaveValue('y dos');
  await page.locator('a.ficha').nth(1).click();
  await expect(page.locator('a.ficha').nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(texto).toHaveValue('');
  await page.locator('a.ficha').first().click();
  await expect(texto).toHaveValue('y dos');
});

test('chats: buscar con Enter no recarga y «Exportar» usa el filtro', async ({ page }) => {
  await page.goto('/c/costura/chats');
  await marcar(page);
  await page.getByPlaceholder('Buscar nombre, teléfono o mensaje').fill('josefina');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/q=josefina/);
  await misma(page);
  await expect(page.locator('a[href*="formato=csv"]')).toHaveAttribute('href', /q=josefina/);
});

test('resumen: la meta se guarda sin perder el período, el lugar ni lo escrito', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/c/costura?periodo=7&numeros=todos');
  await marcar(page);
  await page.locator('.meta-editar > summary').click();
  await page.locator('[name=valor]').fill('abc');
  const antes = await altura(page);
  expect(antes).toBeGreaterThan(100);
  await page.getByRole('button', { name: 'Guardar meta' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Escribe la meta' })).toBeVisible();
  await expect(page.locator('[name=valor]')).toHaveValue('abc');
  await page.locator('[name=valor]').fill('150000');
  await page.getByRole('button', { name: 'Guardar meta' }).click();
  await expect(page.locator('#meta')).toContainText('$150.000 vendidos');
  await expect(page.locator('.meta-editar')).not.toHaveAttribute('open');
  await misma(page);
  expect(page.url()).toMatch(/\/c\/costura\?periodo=7&numeros=todos$/);
  expect(Math.abs((await altura(page)) - antes)).toBeLessThan(250);
  // Cambiar de período tampoco sube
  await page.evaluate('window.scrollTo(0, 60)');
  await page.getByRole('navigation', { name: 'Período' }).getByRole('link', { name: '30 días' }).evaluate((a) => (a as unknown as { click(): void }).click());
  await expect(page).toHaveURL(/periodo=30/);
  expect(await altura(page)).toBe(60);
  await misma(page);
});

// Con el flujo de costura a la vista: otras pruebas crean flujos sin datos y esa página es muy corta para bajar.
test('embudo: elegir una versión no salta, y «Atrás» vuelve a la misma altura', async ({ page }) => {
  await page.goto('/c/costura/embudo?flujo=costura');
  await marcar(page);
  await page.evaluate('window.scrollTo(0, 60)');
  await page.getByLabel('Versión').selectOption('1');
  await expect(page).toHaveURL(/version=\d/);
  expect(await altura(page)).toBe(60);
  await misma(page);
  await page.evaluate('window.scrollTo(0, 300)');
  const y = await altura(page);
  await page.waitForTimeout(250);
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Flujos' }).evaluate((a) => (a as unknown as { click(): void }).click());
  await expect(page).toHaveURL(/\/flujos$/);
  await page.goBack();
  await expect(page).toHaveURL(/version=\d/);
  await expect.poll(() => altura(page)).toBe(y);
});

test('«Atrás» antes de que la página nueva termine de asentarse también vuelve a la misma altura', async ({ page }) => {
  await page.goto('/c/costura/embudo?flujo=costura');
  await page.evaluate('window.scrollTo(0, 300)');
  await expect.poll(() => page.evaluate("sessionStorage.getItem('altura:/c/costura/embudo?flujo=costura')")).toBe('300');
  // Alarga el asentado de htmx (20 ms) para que siempre termine después de volver
  await page.evaluate(`htmx.config.defaultSettleDelay = 1000;
    document.addEventListener('htmx:afterSettle', (e) => { if (e.detail.pathInfo) window.asentada = true; });`);
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Flujos' }).evaluate((a) => (a as unknown as { click(): void }).click());
  await expect(page).toHaveURL(/\/flujos$/);
  await expect.poll(() => altura(page)).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/embudo\?flujo=costura$/);
  await expect.poll(() => page.evaluate('window.asentada')).toBe(true);
  await expect.poll(() => altura(page)).toBe(300);
});

test('cuentas: guardar en una deja abiertas las demás y lo escrito', async ({ page }) => {
  await page.goto('/cuentas');
  await marcar(page);
  const tarjetas = page.locator('details.cuenta-cambiar');
  await tarjetas.nth(0).locator('summary').click();
  await tarjetas.nth(1).locator('summary').click();
  await tarjetas.nth(0).locator('[name=tope]').fill('9');
  await tarjetas.nth(1).locator('[name=tope]').fill('7');
  await tarjetas.nth(1).getByRole('button', { name: 'Guardar tope' }).click();
  await expect(page.getByRole('status')).toContainText('Tope');
  await expect(tarjetas.nth(0)).toHaveAttribute('open');
  await expect(tarjetas.nth(1)).toHaveAttribute('open');
  await expect(tarjetas.nth(0).locator('[name=tope]')).toHaveValue('9');
  await expect(tarjetas.nth(1).locator('[name=tope]')).toHaveValue('7');
  await misma(page);
  expect(page.url()).toMatch(/\/cuentas$/);
  // La sesión terminó: avisa sin salir ni borrar nada
  await page.context().clearCookies();
  await tarjetas.nth(0).getByRole('button', { name: 'Guardar tope' }).click();
  await expect(page.locator('.aviso-form')).toContainText('Tu sesión terminó');
  await expect(tarjetas.nth(0).locator('[name=tope]')).toHaveValue('9');
});

test('sin conexión o con el servidor caído, avisa y no borra la página', async ({ page }) => {
  await page.goto('/cuentas');
  const una = page.locator('details.cuenta-cambiar').first();
  await una.locator('summary').click();
  await page.route('**/tope', (r) => r.fulfill({ status: 502, body: '' }));
  await una.getByRole('button', { name: 'Guardar tope' }).click();
  await expect(page.locator('.aviso-form')).toContainText('No se pudo completar');
  await page.unroute('**/tope');
  await page.route('**/tope', (r) => r.abort());
  await una.getByRole('button', { name: 'Guardar tope' }).click();
  await expect(page.locator('.aviso-form')).toContainText('Sin conexión');
  await expect(una).toHaveAttribute('open');
});

test('editor: el interruptor y «Dónde funciona» no tocan el borrador; Enter no guarda; se puede deshacer', async ({ page }) => {
  await page.goto('/c/costura/flujos/costura?modo=lista');
  await marcar(page);
  const texto = page.locator('textarea[name="texto:bienvenida"]');
  await texto.fill('Borrador sin guardar');
  await page.locator('.encabezado').getByRole('switch').click();
  await expect(page.locator('.encabezado').getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  await expect(texto).toHaveValue('Borrador sin guardar');
  await expect(page.locator('select[name=estado]')).toHaveValue('apagado');
  await page.locator('.encabezado').getByRole('switch').click();
  await expect(page.locator('.encabezado').getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Guardar dónde funciona' }).click();
  await expect(page.getByRole('status')).toContainText('el flujo funciona en los números marcados');
  await expect(texto).toHaveValue('Borrador sin guardar');
  await misma(page);
  expect(page.url()).toMatch(/modo=lista$/);

  const version = await page.locator('.version-actual').textContent();
  await page.locator('#editor-flujo input[name^="pausa"]').first().press('Enter');
  await page.waitForTimeout(400);
  expect(await page.locator('.version-actual').textContent()).toBe(version);

  // Borrar se puede deshacer
  const pasos = page.locator('#secuencia-inicio > .hilo > .paso-editor');
  const total = await pasos.count();
  await pasos.nth(1).hover();
  await pasos.nth(1).getByRole('button', { name: /^Borrar/ }).first().click();
  await expect(pasos).toHaveCount(total - 1);
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(pasos).toHaveCount(total);
  await expect(texto).toHaveValue('Borrador sin guardar');

  // Salir con cambios pregunta antes
  page.once('dialog', (d) => void d.dismiss());
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Embudo' }).click();
  await page.waitForTimeout(300);
  await expect(texto).toHaveValue('Borrador sin guardar');
  await page.locator('.descartar').click();
  await expect(texto).not.toHaveValue('Borrador sin guardar');
});

test('lienzo: guardar desde la ventana la deja abierta, con lo guardado', async ({ page }) => {
  await page.goto('/c/costura/flujos/costura');
  await marcar(page);
  await page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
  const cajon = page.locator('.lz-cajon.abierto');
  const texto = cajon.locator('textarea').first();
  const original = await texto.inputValue();
  for (const t of [`${original} (sin recargar)`, original]) {
    await texto.fill(t);
    await cajon.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByRole('status')).toContainText('Flujo guardado');
    await expect(page.locator('#editor-flujo')).not.toHaveAttribute('data-sucio');
    await expect(cajon).toHaveCount(1);
    await expect(texto).toHaveValue(t);
  }
  await misma(page);
  await page.keyboard.press('Escape');
  await page.locator('[data-zoom=mas]').click();
  const s1 = await page.locator('.lz-mundo').evaluate((e) => (e as unknown as { style: { transform: string } }).style.transform);
  await page.locator('.encabezado').getByRole('switch').click();
  await expect(page.locator('.encabezado').getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  await page.locator('.encabezado').getByRole('switch').click();
  await expect(page.locator('.encabezado').getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  expect(await page.locator('.lz-mundo').evaluate((e) => (e as unknown as { style: { transform: string } }).style.transform)).toBe(s1);
});

test('IA: guardar momentos no borra el prompt a medias; en celular se ven todas las tarjetas', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/c/costura/flujos/costura/ia');
  await marcar(page);
  await expect(page.locator('#momentos')).toBeVisible();
  const prompt = page.locator('#contexto textarea');
  await prompt.fill('Prompt a medias');
  await page.getByRole('button', { name: 'Guardar momentos' }).click();
  await expect(page.getByRole('status')).toContainText('momentos marcados');
  await expect(prompt).toHaveValue('Prompt a medias');
  await misma(page);
  expect(await altura(page)).toBeGreaterThan(100);
});

test('probar la IA: tras enviar se ve la respuesta y se puede seguir escribiendo', async ({ page }) => {
  await page.goto('/c/costura/ia/probar?donde=costura%7Cwaiting_payment');
  await marcar(page);
  const t = page.locator('.chat-prueba textarea');
  await t.fill('¿hacen envíos?');
  await page.getByRole('button', { name: 'Enviar como clienta' }).click();
  await expect(page.locator('#conversacion .mensaje').last()).toBeInViewport();
  await expect(t).toHaveValue('');
  await expect(t).toBeFocused();
  await misma(page);
});

test('lienzo: «Atrás» solo cierra la ventana; tocar fuera no abre otro bloque; los toques no atraviesan', async ({ page }) => {
  await page.goto('/c/costura/flujos');
  await page.locator('a.flujo-enlace[href$="/flujos/costura"]').click();
  await expect(page.locator('.lz-lienzo.listo')).toBeVisible();
  await marcar(page);
  const cajon = page.locator('.lz-cajon.abierto');
  const abrir = () => page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
  await abrir();
  await cajon.locator('textarea').first().fill('A medias');
  await page.goBack();
  await expect(cajon).toHaveCount(0);
  await misma(page);
  await expect(page.locator('textarea[name="texto:bienvenida"]')).toHaveValue('A medias');
  await abrir();
  await page.mouse.click(5, 400);
  await expect(cajon).toHaveCount(0);
  await abrir();
  await page.route('**/revisar', async (r) => { await new Promise((f) => setTimeout(f, 500)); await r.continue(); });
  const n = await cajon.locator('.paso-editor').count();
  await cajon.locator('.lz-agregar-barra').getByRole('button', { name: 'Mensaje', exact: true }).click();
  const caja = (await cajon.getByRole('link', { name: 'Listo' }).boundingBox())!;
  await page.mouse.click(caja.x + 5, caja.y + 5);
  await page.mouse.click(5, 400);
  await expect(cajon.locator('.paso-editor')).toHaveCount(n + 1);
  await expect(page.locator('.lz-capa')).toHaveCount(0);
  await misma(page);
  // Salir con «Atrás» y cambios pregunta antes
  await page.keyboard.press('Escape');
  let preguntas = 0;
  page.on('dialog', (d) => { preguntas++; void d.dismiss(); });
  await page.evaluate('history.go(-3)');
  await expect.poll(() => preguntas).toBe(1);
  await expect(page).toHaveURL(/\/flujos\/costura$/);
  await misma(page);
});

test('lienzo: al cerrar la ventana del bloque se detiene el audio', async ({ page }) => {
  await page.goto('/c/costura/flujos/costura');
  const cajon = page.locator('.lz-cajon.abierto');
  type Audio = { paused: boolean; play(): Promise<void> };
  const cierres: (() => Promise<unknown>)[] = [
    () => cajon.getByRole('link', { name: 'Listo' }).click(),
    () => page.keyboard.press('Escape'),
    () => page.mouse.click(5, 400),
    () => page.goBack(),
  ];
  for (const cerrar of cierres) {
    await page.locator('.lz-nodo', { hasText: 'Somos Anto y Leo' }).first().locator('.lz-abrir').click();
    const audio = page.locator('.lz-cajon audio').first();
    await expect(audio).toBeVisible();
    await audio.evaluate((a) => void (a as unknown as Audio).play().catch(() => undefined));
    expect(await audio.evaluate((a) => (a as unknown as Audio).paused)).toBe(false);
    await cerrar();
    await expect(cajon).toHaveCount(0);
    expect(await audio.evaluate((a) => (a as unknown as Audio).paused)).toBe(true);
  }
});

test('chat: iniciar un flujo a mano con quien escribió sin la frase de inicio', async ({ page }) => {
  await page.goto('/c/costura/chats?q=Gabi');
  await page.locator('a.ficha').first().click();
  const caja = page.locator('#chat-flujo');
  await expect(caja).toContainText('No va en ningún flujo');
  await page.locator('.escribir textarea').fill('a medias');
  await marcar(page);
  page.once('dialog', (d) => void d.accept());
  await caja.getByRole('button', { name: 'Iniciar «Costura»' }).click();
  await expect(page.getByRole('status')).toContainText('Flujo iniciado');
  await expect(caja.getByRole('button')).toHaveCount(0);
  await expect(page.locator('#lado-flujo')).not.toContainText('No ha iniciado');
  await expect(page.locator('.escribir textarea')).toHaveValue('a medias');
  await misma(page);
});
