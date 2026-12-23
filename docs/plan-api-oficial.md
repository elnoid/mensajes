# Plan: conexión por la API oficial de WhatsApp (Cloud API de Meta)

Pedido del 2026-12-21: «han bloqueado muchos números por QR y prefiero evitar eso». Hoy cada número se
conecta como un dispositivo vinculado (Baileys, QR), que WhatsApp no autoriza para bots y puede bloquear.
La alternativa es la **Cloud API** de Meta: oficial, sin QR, con webhooks.

Todo lo de abajo que viene de fuentes externas está marcado «(verificar)»: varias son blogs de proveedores
y se deben confirmar con la documentación de Meta al implementar.

## Qué cambia para quien usa el bot

| Tema | Hoy (QR) | Con la API oficial |
|---|---|---|
| Riesgo de bloqueo por «cliente no oficial» | Sí | No. Meta sí puede bajar la calidad o limitar un número si muchas clientas lo bloquean o denuncian. |
| Responder a clientas que escriben primero | Gratis | Gratis dentro de la ventana de 24 h desde su último mensaje (desde oct-2026 podría cobrarse sobre 1.000 al mes por número — verificar). |
| Escribir pasadas 24 h del último mensaje de la clienta (p. ej. un seguimiento a los 3 días) | Gratis | Solo con una **plantilla aprobada por Meta**, pagada (Chile aprox. USD 0,02 utilidad / USD 0,09 marketing — verificar). |
| Usar el número desde el teléfono | Sí | Solo con **coexistencia** (WhatsApp Business app ≥ 2.24.17 + API en el mismo número). Sin coexistencia, el número sale de la app y se atiende solo desde el panel. |
| Etiqueta «Pagado» en WhatsApp Business | A mano, con aviso al celular (desde el 2026-12-23) | No (la API no maneja etiquetas): queda solo la etiqueta del panel. |
| Avisos al chat «Yo» y comandos desde él | Sí | No existe chat «Yo» en la API: los avisos pasan al panel (y opcionalmente a otro número tuyo, dentro de la ventana o con plantilla). |
| Rechazar llamadas | Sí | No (con coexistencia las llamadas siguen en el teléfono). |
| «Escribiendo…», notas de voz, imágenes, PDF | Sí | Sí (nota de voz = OGG Opus con marca de voz — verificar). |
| Pausar el bot cuando la dueña escribe desde el teléfono | Sí | Con coexistencia sí (Meta avisa los mensajes enviados desde la app — verificar). |

En el flujo de costura casi nada cambia: el seguimiento es a los 30 minutos (dentro de las 24 h). Solo
saldría de la ventana un seguimiento que se configure a más de 24 h (el recordatorio de pago se quitó el 2026-12-22).

## Qué necesita la dueña en Meta (una vez)

1. Portafolio comercial en business.facebook.com (idealmente **verificado**: sube los límites y lo pide la coexistencia).
2. Cuenta de desarrolladora en developers.facebook.com, una app de tipo «Empresa» con el producto WhatsApp.
3. Un usuario del sistema con **token permanente** (permisos `whatsapp_business_messaging` y `whatsapp_business_management`).
4. Método de pago en la cuenta de WhatsApp Business (para plantillas).
5. Por cada número: su **Phone Number ID** (y el WABA ID).

Para desarrollar, Meta da un **número de prueba gratis** que puede escribir a hasta 5 números verificados:
se prueba todo sin tocar ningún número real.

## Diseño técnico

- **`src/whatsapp/cloud/cloud-adapter.ts`**: otra implementación de `WhatsAppAdapter` (el resto del bot no
  cambia). Envía con `POST https://graph.facebook.com/<versión>/<phone_number_id>/messages`; sube la media
  con `/<phone_number_id>/media`; descarga la recibida con el id de media; «escribiendo…» con el indicador
  de escritura; `labelChat` devuelve `{ ok: false, reason: 'la API oficial no tiene etiquetas' }`;
  `rejectCall` no hace nada; `start()` revisa el token y deja el estado en `open` (no hay QR).
- **Webhook en el panel** (`src/panel/routes/meta-webhook.ts`): `GET /meta/webhook` (verificación con
  `hub.verify_token`) y `POST /meta/webhook`, públicos, sin sesión ni CSRF, pero **con la firma**
  `X-Hub-Signature-256` (HMAC del cuerpo crudo con el App Secret) obligatoria. Reparte cada evento al
  adaptador del número por `phone_number_id`; responde 200 rápido. Mensajes repetidos: se descartan por id
  (ya hay idempotencia por id de mensaje).
- **Tipo de conexión** (hecho en el paso 1): si existe `data/conexiones/<id>/meta.json` (permisos 600:
  `phone_number_id`, `token`, `waba_id` opcional), el número va por la API oficial; si no, por QR. El
  **token** no va en la base ni en git, como el banco. Sin migración. El App Secret y el verify token van en `.env` (`META_APP_SECRET`,
  `META_VERIFY_TOKEN`): una app de Meta para todo el servidor.
- **Ventana de 24 h**: la base ya guarda el último mensaje de cada clienta. Antes de enviar fuera de la
  ventana, el motor no manda texto libre: si el flujo tiene plantilla para ese paso, la usa; si no, lo
  registra (`flow_events: fuera_de_ventana`) y lo avisa en el panel. Plantillas como datos del flujo
  (nombre e idioma de la plantilla aprobada), nunca en el código.
- **Avisos «Yo»**: en números por API se muestran en el panel (aviso en «Resumen» y «Chats»).
- **Panel → «Agregar un número»**: dos caminos, «Con QR» (como hoy) y «API oficial» (Phone Number ID +
  token, revisa que funcionen antes de guardar). Estado del webhook visible en el número.
- **Tests**: con `fetch` falso (nunca la API real) y webhooks firmados de ejemplo, con `fastify.inject`.

## Pasos (cada uno con su verificación)

1. ✅ **Adaptador + webhook** (2026-12-21): `src/whatsapp/cloud/` (`cloud-adapter.ts`, `webhook.ts`,
   `credentials.ts`) y `src/panel/routes/meta-webhook.ts`. Verificación: `npm run check`
   (`test/unit/cloud-adapter.test.ts`, `test/panel/meta-webhook.test.ts`, Meta simulada en `test/cloud-fakes.ts`).
   Falta probarlo con el número de prueba de Meta (necesita el servidor con HTTPS para el webhook).
2. ✅ **Panel** (2026-12-21): «Agregar un número» ofrece también «API oficial» (nombre, identificador del
   número, token y, opcional, identificador de la cuenta); «Pasar a la API oficial» / «Datos de la API oficial»
   (`/c/:conn/api-oficial`, token vacío = conserva el guardado); «Desconectar de la API» borra el token
   (`meta.json`), igual que eliminar el número. Antes de guardar se revisa con Meta (`verifyCloudCredentials`) y
   que el mismo número de Meta no esté en otro número del panel. El resumen muestra «Conexión: API oficial / QR»
   y avisa si falta `META_APP_SECRET`. Verificación: `test/panel/cloud.test.ts`.
3. ✅ **Límites de la API** (2026-12-21): pasadas 24 h desde el último mensaje de la clienta, los
   seguimientos, recordatorios y pasos van con la plantilla de Meta que tenga ese texto en el flujo (campo
   «Si pasaron más de 24 h: plantilla de Meta» del editor, `templates` en el JSON); sin plantilla no se envían
   y queda un aviso. Todos los avisos del bot quedan en el panel («Avisos del bot» en «Resumen», enlace en
   «Chats»; tabla `panel_notices`, migración 11); por QR también siguen llegando a «Yo». Etiquetas y llamadas
   ya estaban resueltas en el adaptador (paso 1). Verificación: `test/integration/api-oficial.test.ts` (reloj
   falso), `test/unit/cloud-adapter.test.ts` (envío de plantillas), `test/panel/flows.test.ts` y
   `test/panel/cloud.test.ts`. Falta: crear y aprobar la plantilla en Meta (la dueña, en el Administrador de
   WhatsApp) cuando el número esté por la API.
4. ✅ **Responder desde el panel** (2026-12-21, camino (c) elegido): cuadro «Responder» en cada chat
   (texto; pasadas 24 h, plantilla de Meta). Verificación: `test/panel/chats.test.ts` y el e2e «responder a una
   clienta desde el chat». Desde el 2026-12-22, «Chats» es una bandeja con «Te esperan» por urgencia (primero las
   ventanas de 24 h por vencer), archivos, notas de voz y aprobación de comprobantes (ver `SPEC.md`). La coexistencia (abajo) queda para cuando se pueda ser Tech Provider o usar un BSP.

   **Coexistencia** (pendiente) (usar la app en el teléfono y la API a la vez): la conexión de un número existente se
   hace con el «Embedded Signup» de Meta (la clienta escanea un código desde WhatsApp Business). Según varias
   fuentes requiere ser Tech Provider o pasar por un proveedor (BSP) — verificar con Meta antes de empezar
   este paso. Si no se puede directo: número solo por API y responder desde el panel (paso extra: enviar
   mensajes a mano desde «Chats»).
   **Revisión del 2026-12-21** (no se pudo abrir developers.facebook.com desde el entorno de desarrollo;
   coinciden varias fuentes externas — verificar con Meta):
   - La coexistencia solo se activa con el «Embedded Signup» de una app que sea **Tech Provider** o
     **Solution Partner (BSP)**: no se puede encender desde una app propia de desarrolladora.
   - Requisitos del número: WhatsApp Business app ≥ 2.24.17, usada activamente en el teléfono (algunas fuentes
     dicen al menos 7 días). Una cuenta (WABA) creada desde una app de desarrolladora no se puede pasar a coexistencia.
   - Al conectar se pueden traer los chats de los últimos 6 meses (plazo de 24 h); si el teléfono queda unos 14
     días sin abrir WhatsApp Business, el número se desconecta de la API; tope de 20 mensajes por segundo.
   - Caminos: (a) volverse Tech Provider (empresa verificada + revisión de la app por Meta, semanas) y hacer el
     Embedded Signup en el panel; (b) conectar los números a través de un BSP (pago mensual; otro adaptador);
     (c) número solo por la API, sin app en el teléfono, y responder a mano desde «Chats» del panel.
5. ✅ **Servidor y webhook** (2026-12-21): el webhook usa la URL pública con HTTPS que ya da Caddy
   (`https://<dominio>/meta/webhook`). El administrador lo configura en el panel, sin tocar el servidor:
   «Cuentas» → «Conexión con Meta» (`/meta`) muestra la URL, el token de verificación (lo crea el bot al azar),
   pide el App Secret (se guarda en `data/meta-app.json`, permisos 600; el `.env` tiene prioridad) y muestra si
   Meta verificó la URL y cuándo llegó el último aviso. Al guardar un número con el identificador de la cuenta,
   el panel suscribe la app a esa cuenta (`POST /<waba_id>/subscribed_apps`). El instalador muestra la URL al
   terminar. Guía para la dueña: `docs/guia-api-oficial.md`. Verificación: `test/panel/meta-webhook.test.ts`,
   `test/panel/cloud.test.ts`, `test/unit/cloud-adapter.test.ts`. **Falta**: la prueba real con Meta en el
   servidor (número de prueba de Meta primero).

Los números por QR siguen funcionando igual mientras se migra.
