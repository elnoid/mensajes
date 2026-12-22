# CLAUDE.md

Plataforma personal de WhatsApp (Baileys + TypeScript + SQLite + Claude). Decisiones completas en `SPEC.md`.

## Comandos
- `npm install` — dependencias
- `npm run dev` — arranca todas las conexiones habilitadas (crea `prueba` si no hay ninguna)
- `npm run dev -- --connection <id>` — arranca solo esa conexión (la crea si no existe)
- `npm run db:resumen` — estado, contactos, flujos y últimos mensajes por conexión
- `npm run conexion:preparar -- --connection <id> [--ia]` — crea la configuración local (`data/conexiones/<id>/`), lista los archivos de media que faltan y, con `--ia`, escribe `"ia"` en `config.json` (al arrancar, `prompts/<nombre>.md` pasa a ser el prompt del flujo con ese nombre; después la IA se maneja en la IA de cada flujo)
- `npm run ai:eval` — evalúa la IA contra la API real (requiere `ANTHROPIC_API_KEY`; gasta centavos)
- `npm run ai:comparar [-- --carpeta <dir>] [-- --limite 100] [-- --negocio "<nombre>"] [-- --connection <id>]` — compara la IA con chats reales exportados de WhatsApp (`.txt`/`.zip`) o del panel («Chats» → Exportar, `.csv`/`.json`), puestos en `data/eval/conversaciones/`: qué respondió el negocio (Sendy o a mano) y qué haría este bot, con los flujos, sus prompts y momentos (lee `data/app.db` sin modificarla); informe HTML y CSV en `data/eval/comparacion/` (requiere `ANTHROPIC_API_KEY`; gasta centavos)
- `npm run simular [-- --caso c] [-- --sin-ia]` — corre el bot real sobre un WhatsApp simulado con tiempo acelerado e imprime las conversaciones (no conecta teléfonos ni toca `data/app.db`)
- `npm run panel:usuario -- --usuario <u> --nombre "<N>" [--admin] [--numeros a,b] [--sin-ia]` — crea una cuenta del panel ya aprobada (`--admin`: administrador; `--numeros`: queda dueña de esos números; `--sin-ia`: sin permiso para usar la IA; con un usuario existente, `--numeros` le asigna números, `--sin-ia`/`--con-ia` cambian el permiso de IA y `--clave-nueva` cambia la clave)
- `npm run panel:demo [-- --puerto 3001]` — panel con datos simulados (WhatsApp falso, base en memoria; `demo` = administrador con IA simulada y prompt en el flujo de costura, `vale` = cuenta normal sin prompts, ambas con clave `demo-panel-2026`)
- `npm run e2e` — e2e del panel con Playwright sobre `panel:demo`
- `bash deploy/instalar.sh` — en el servidor (Ubuntu, usuario `ubuntu`): instala o actualiza todo (sistema, swap, firewall, Node 22, Caddy con HTTPS en `<ip>.sslip.io` o `DOMINIO`, deploy key de GitHub, compila, datos de `~/datos.tgz` sin `auth_state`, `.env`, servicio `mensajes` de systemd)
- En Windows/PowerShell usar `npm.cmd` en vez de `npm`
- `npm run check` — lint + typecheck + tests (debe pasar antes de cada commit)
- `npm test` — tests (vitest)
- `npm run lint` / `npm run typecheck`

## Reglas
- Responder y documentar en español.
- Toda tabla, función y dato lleva `connection_id`. Excepción: los flujos son de la cuenta (`flows.owner_id`) y `flow_targets` dice en qué números funcionan; sus ejecuciones (`flow_runs`, `flow_events`) sí llevan `connection_id`. Igual la IA: vive dentro de cada flujo (pedido del 2026-12-14, migración 10): cada flujo tiene su prompt (`ai_contexts`, de la cuenta, con `flow_name`; sin contexto general), sus momentos (`ai_stages_off`) y la cuenta su límite (`ai_settings.daily_limit`); responde solo a clientas que van en un flujo con prompt, si la cuenta tiene permiso (`aiStatusFor`/`aiStageOn`/`effectiveAiContext`). No hay página «IA» general ni encendido por cuenta o número. La meta del día del Resumen también es de la cuenta (`sales_goals.owner_id`, migración 11) y se mide en todos sus números. El motor corre en un número solo los flujos de su dueña marcados para él (`activeFlowsForConnection`); pasar un número a otra cuenta usa `transferNumber` (`src/connections/ownership.ts`).
- WhatsApp solo a través de `src/whatsapp/adapter.ts` (QR: `baileys/`; API oficial de Meta: `cloud/`, si existe `data/conexiones/<id>/meta.json` con el token; el App Secret del webhook va en `.env` o `data/meta-app.json`, ambos con permisos 600 y nunca en git ni en la base); tests con el adaptador falso o la Meta simulada (`test/cloud-fakes.ts`), nunca con un número real ni la API real.
- Flujos como datos (`flows/*.json` validado con zod), nunca en el código. Textos exactos de `docs/flujo-costura.md`.
- Datos bancarios solo en `data/cuentas/<cuenta>/banco.txt` (uno por cuenta; `sin-duena` para los números sin dueña) y, si un flujo tiene los suyos (tarjeta «Datos de tu cuenta» del editor), en `data/cuentas/<cuenta>/flujos/<flujo>/banco.txt` (`readFlowBank`/`saveFlowBank`/`flowVariables`: con ellos se revisan los comprobantes de ese flujo y se arma su `{{banco}}`); nunca en git, en la base ni en el JSON del flujo. La media de los flujos va en `data/cuentas/<cuenta>/media/`; los archivos recibidos de las clientas, en `data/media/<id>/recibidos/`, y los enviados a mano desde «Chats», en `data/media/<id>/enviados/`. Lo que había en `data/conexiones/<id>/*.txt` y `data/media/<id>/` se copia solo a la cuenta al arrancar (sin borrar).
- Meta Ads solo a través de `src/ads/` (`MetaAdsClient`, solo lectura del gasto); tests y `panel:demo` con `FakeMetaAdsClient`, nunca contra la API real. El token de cada cuenta va solo en `data/cuentas/<cuenta>/meta.json` (permisos 600), nunca en git, en la base ni en logs; el gasto leído se guarda en la base (`ad_spend`, migración 12) y se pasa a pesos con el último cierre de cada día (`src/ads/fx.ts`, `fx_rates`, migración 17: dato público, sin dueña ni `connection_id`; tests con `FakeFxSource`). Se conecta con «Conectar con Facebook» (`MetaLogin`, app de Meta en `.env`: `META_APP_ID`/`META_APP_SECRET`/`META_CONFIG_ID`/`PANEL_URL`, guía en `docs/meta-ads.md`; tests y demo con `FakeMetaLogin`) o pegando un token; mientras se elige la cuenta, el token espera en `meta-pendiente.json` (600, vence a los 30 min) y la vuelta de Facebook (`/meta-ads/retorno`) solo se acepta con el `state` firmado de la misma sesión.
- IA solo a través de `src/ai/` (interfaces en `types.ts`); tests con `FakeClaudeClient`, nunca contra la API real. Modelo: `claude-haiku-5-5`.
- Estado y seguimientos en la base de datos, nunca solo en memoria.
- Panel (`src/panel/`): HTML solo con la plantilla `html` (escapa todo); cada ruta `/c/:conn/...` revisa el acceso del usuario; todo POST lleva `_csrf`; sin estilos ni scripts en línea (CSP). Ningún botón recarga la página ni borra lo escrito: lo hace `/static/suave.js` (`client-suave.ts`); un formulario nuevo es un `<form method="post">` normal que redirige (303) a su misma página o responde 4xx con el motivo en `[data-error]`. Tests de rutas con `fastify.inject` (`test/panel/`).
- El panel es también la app del celular «Aló» (PWA, `src/panel/pwa.ts`): el service worker solo guarda la página «Sin conexión», nunca chats ni páginas con datos.
- Notificaciones del teléfono solo a través de `src/push/` (`PushSender`; tests y `panel:demo` con `FakePushSender`, nunca contra el servicio real), sin el texto de los mensajes. Las claves van solo en `data/push.json` (600), nunca en git, en la base ni en logs.
- Las cuentas del panel requieren aprobación: `/registro` solo crea solicitudes pendientes.
- Cada cuenta es dueña de sus números (`connections.owner_id`, tope `max_connections`, 5 por defecto) y ve solo esos; el administrador (`is_admin`) ve todo. El acceso se revisa con `canAccessConnection`/`userConnectionIds` (`src/db/repos/panel-users.ts`); los números eliminados (`archived_at`) no se ven ni cuentan para el tope, pero sus datos no se borran.
- Nunca commitear `.env`, `data/`, `auth_state/` ni bases de datos.
- Desarrollo solo con el número de prueba; el número de ventas se conecta solo en el servidor.
- Iteraciones cortas, cada una con su comando de verificación (ver `SPEC.md`).
- Migraciones solo agregando al final de `src/db/migrations.ts`; nunca editar una publicada.
- Fijar versiones exactas de dependencias (`save-exact`).
