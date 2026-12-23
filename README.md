# Aló

Plataforma personal de WhatsApp (conexión por QR, flujos automáticos y chatbot). Ver `SPEC.md`.

## Requisitos
- Node 22 LTS
- Un número de **prueba** (nunca el de ventas durante el desarrollo)

## Inicio
```bash
npm install
cp .env.example .env
npm run check
npm run dev -- --connection prueba
```

## Configurar una conexión (Windows: usar `npm.cmd`)
1. `npm run conexion:preparar -- --connection prueba` crea `data/conexiones/prueba/` (su `config.json`) y la carpeta de su cuenta `data/cuentas/<cuenta>/` (`sin-duena` si el número no tiene dueña).
2. Escribe los datos de transferencia en `data/cuentas/<cuenta>/banco.txt` (3 líneas; el comando muestra la ruta exacta). Son los mismos para todos los números de la cuenta y también se editan desde el panel.
3. Copia en `data/cuentas/<cuenta>/media/` los archivos que lista el comando (nombres exactos de `docs/flujo-costura.md`).
4. Repite el paso 1 hasta que diga "✅ La conexión está lista".

## Verificación de la iteración 3
1. `npm run check` en verde.
2. Con `DEV_ESCALA_TIEMPO=60` en `.env`: `npm run dev -- --connection prueba`.
3. Desde otro teléfono escribir "Quiero coser": llega la secuencia completa (texto, nota de voz, imagen, 3 PDF, aporte, datos, urgencia) y el seguimiento ~30 s después.
4. En el chat "Yo": `#pausa`, responder con el número; escribir "Quiero coser" desde el otro teléfono: no responde. `#bot` y el número: vuelve a responder.
5. `npm run db:resumen`: se ven el flujo, sus pasos y etiquetas.

## Verificación de la iteración 4 (IA)
Sin teléfono: `npm run simular` recorre los casos a–i con la IA real sobre un WhatsApp simulado.

1. `npm run check` en verde.
2. Clave de la API en `.env` (`ANTHROPIC_API_KEY=...`) y `npm run ai:eval`: todas las secciones sobre 90 %.
3. `npm run conexion:preparar -- --connection prueba --ia` y `npm run dev -- --connection prueba`.
4. Desde otro teléfono: una pregunta sin flujo, "Quiero coser" con una pregunta en medio de la secuencia, "lo hago a fin de mes", un comprobante (imagen o PDF).
5. `npm run db:resumen`: se ven el costo de la IA y los comprobantes.

## Panel web (iteración 5)
Sin teléfono: `npm run panel:demo` abre el panel en http://127.0.0.1:3000 con datos inventados (`demo` = administrador, `vale` = cuenta normal; clave `demo-panel-2026`).

Con el bot real:
1. Crear tu cuenta (una vez): `npm run panel:usuario -- --usuario anto --nombre "Anto" --admin` (administrador: ve todas las cuentas y números).
2. `npm run dev` y abrir http://127.0.0.1:3000.
3. En el inicio, «Agregar número» crea un número y muestra su código QR para escanearlo con el teléfono, o un código para escribirlo si estás en el mismo teléfono (hasta 5 por cuenta).
4. Otras personas piden su cuenta en http://127.0.0.1:3000/registro; tú la apruebas en «Cuentas» y cada una agrega sus propios números.

Tests: `npm run check` (incluye las rutas del panel) y `npm run e2e` (Playwright; en Windows, la primera vez: `npx playwright install chromium`).

Las credenciales de sesión quedan en `data/auth_state/<connection_id>/` y la base en `data/app.db` (fuera de git).

## Conectar con Claude (MCP)

Cada cuenta puede usar Aló desde Claude: `/mcp` (tus números) y `/mcp/admin` (administradores). Guía en `docs/mcp.md`.
