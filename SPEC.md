# SPEC — Plataforma personal de WhatsApp

Plataforma propia (uso personal y de personas de confianza) conectada a WhatsApp por QR, con flujos automáticos y chatbot (Claude). Reemplaza a Sendypro en el flujo de ventas de costura de "Comparte con Anto & Leo".

## Objetivo

- Flujo de ventas: la clienta escribe "Quiero coser" desde un anuncio, recibe el libro y regalos, decide si aporta por transferencia; un seguimiento a los 30 minutos. Flujo aprobado en `docs/flujo-costura.md`.
- Hasta 3 o 4 conexiones (números), cada una con su QR, flujos y prompt.

## Fuera de alcance

API oficial de WhatsApp, permisos por rol, venta del servicio a terceros, más de 3 o 4 conexiones, responder chats desde el panel (v1).

## Decisiones

### Generales
- Conexión por QR con Baileys (sin navegador). Se asume el riesgo de baneo.
- Multi-conexión desde el día uno: todo dato y toda función lleva `connection_id`.
- Flujos definidos como datos (JSON validado con zod, guardado en la base de datos y versionado), no en el código.
- Estados, seguimientos y pausas en base de datos, nunca solo en memoria.
- WhatsApp detrás de una interfaz `WhatsAppAdapter`; adaptador falso para tests. Desarrollo solo con número de prueba.
- Credenciales de sesión solo en el servidor (`data/auth_state/<connection_id>/`, permisos 700); nunca en git, base de datos ni panel.
- Stack: Node 22 LTS, TypeScript (ESM), npm, Baileys (versión fijada), better-sqlite3 (WAL), zod, pino, Fastify + htmx, vitest, eslint, Playwright (e2e), `@anthropic-ai/sdk`.
- Modelo de IA: Claude Haiku (`claude-haiku-5-5`) para intenciones, respuestas, fechas y comprobantes.
- Horas guardadas en UTC; cálculo en `America/Santiago`.

### Hallazgos de la conexión real (iteración 1, Baileys 7)
- Los chats llegan con LID (`<número>@lid`) y el teléfono como identificador alternativo (`remoteJidAlt`).
  Cada contacto se guarda con `lid` y `phone`, únicos por conexión; si llegan por separado se fusionan.
  Para enviar se usa el LID.
- El chat "Yo" llega con el LID propio. Se reconoce comparando con la identidad de la conexión
  (`self_lid`/`self_phone`, guardados al conectar). No se guarda como conversación.
- Mensajes escritos a mano desde el teléfono: `fromMe` en tiempo real → se guardan como `human`.
- Envíos del bot: vuelven como eco; el adaptador genera el id antes de enviar y descarta ese eco.
- Mensajes recibidos con el bot apagado llegan al reconectar (tipo `append`). Se guardan siempre y se
  responden solo si son posteriores a `last_online_at` (latido cada 60 s) y el atraso es menor que
  `late_grace_min`. En la primera conexión de un número no se responde nada atrasado (evita contestar historial).
- Llamadas: llegan con LID y `callerPn` (teléfono).

### Llamadas
- Toda llamada entrante (voz o video) se rechaza automáticamente en todas las conexiones.
- Mensaje de texto opcional tras rechazar, configurable por conexión (`connections.call_reject_message`), desactivado por defecto.
- Cada llamada rechazada se registra en `messages` con `type = call`.

### Procesamiento de un mensaje entrante (orden)
1. Guardar el mensaje (idempotente por `wa_message_id`).
2. Si viene del chat "Yo" y empieza con `#`: ejecutar comando.
3. Si el chat está pausado: no hacer nada más.
4. Si coincide con un disparador: iniciar flujo; si ya existía una ejecución, se cancela con sus seguimientos y se reinicia.
5. Si es imagen y hay un flujo esperando pago: leer comprobante.
6. Si hay flujo activo: clasificar intención.
7. Sin intención detectada: responde la IA con el prompt de la conexión; el flujo sigue su curso.

### Intenciones
| Intención | Acción |
|---|---|
| Ya pagué (sin imagen) | Detiene seguimientos, etiqueta "dice que pagó", pide el comprobante (texto configurable en el flujo) |
| Pago más tarde | El bot pregunta cuándo; la IA interpreta la respuesta ("mañana", "el viernes") y agenda un recordatorio a esa hora |
| No me interesa | Detiene todo y etiqueta como perdida |

### Comprobantes
- Los lee Haiku. Valida destinatario (nombre, RUT, banco configurados por conexión en `receipt_account_json`) y monto mayor que 0.
- Válido: etiqueta pagado, detiene seguimientos, envía mensaje de agradecimiento del flujo.
- Dudoso: etiqueta "revisar" y aviso al chat "Yo".
- Limitación aceptada: el modelo no detecta imágenes editadas; la confirmación real es la cartola bancaria.

### Pausa manual del bot
- Por comandos en el chat "Yo" (contigo mismo): `#pausa +569XXXXXXXX` y `#bot +569XXXXXXXX`. Nada llega a la clienta.
- La pausa expira sola tras un plazo configurable por conexión (24 h por defecto); se puede reanudar antes con comando o desde el panel.
- Seguimientos que vencen durante la pausa se descartan.
- Mensajes manuales enviados desde el teléfono se registran como `human` pero no pausan el bot.

### Flujos
- Flujo de costura rediseñado y aprobado (2026-12-01): ver `docs/flujo-costura.md` (textos exactos, pasos, archivos).
- Decisiones del rediseño: espera de hasta 60 s tras "¿Te lo mando?"; un solo seguimiento a los 30 min tras el mensaje de urgencia; libros de bonificación enviados con cualquier comprobante válido, sin límite de fecha; horario de silencio 22:00–09:00 para la conexión de costura.
- Incluye: mensaje de agradecimiento tras pago, horario de silencio (por conexión), disparadores variables (normalizados: mayúsculas, tildes, texto extra; varios disparadores por flujo), pausas humanizadas ("escribiendo…" + retrasos aleatorios).
- Horario de silencio: los envíos se corren al final del horario, salvo un recordatorio con hora pedida explícitamente por la clienta.
- Si la clienta vuelve a escribir el disparador, el flujo se reinicia.
- Jobs vencidos durante una caída: se ejecutan si el atraso es menor que `late_grace_min` (60 min por defecto); si no, se cancelan y se registran.

### Avisos
Al chat "Yo" de cada conexión (comprobante por revisar, errores). Si la conexión cae, el estado se ve en el panel.

### Panel (v1)
- Login con contraseña (hash argon2) y cookie de sesión, solo por HTTPS en producción.
- Usuarios sin roles; cada usuario ve solo las conexiones asignadas (`user_connections`). La dueña tiene todas.
- Funciones: elegir conexión, ver chats, editar flujos (validado y versionado), etiquetar y filtrar, exportar chats (CSV/JSON), embudo por paso, estado de conexión y QR.

### Conexiones futuras
Mixtas: algunas de la dueña, otras de personas de confianza que entran al panel con su clave.

### Infraestructura
- Prueba local de 1 a 2 días (iteración 5b) antes del servidor.
- VPS: Vultr Santiago u OVHcloud VPS-1 (EE.UU. Este, o zona local Santiago si existe); mínimo 1 GB + swap, recomendado 2 GB, Ubuntu LTS, systemd, Caddy (HTTPS Let's Encrypt), dominio propio a comprar, ufw, SSH solo con llave.
- Migración local → servidor: copiar `data/app.db` y `data/media/`; escanear QR nuevo en el servidor (no copiar `auth_state/`; nunca dos instancias con la misma sesión).
- Respaldos diarios cifrados con restic a Backblaze B2 o Cloudflare R2, retención 14 días (base de datos, media y credenciales de sesión).
- El número de ventas se conecta solo en el servidor (iteración 7).

## Esquema de base de datos (SQLite)

| Tabla | Campos clave |
|---|---|
| `connections` | id, name, enabled, status, self_lid, self_phone, last_online_at, ai_prompt, ai_enabled, pause_default_min, quiet_start, quiet_end, late_grace_min, receipt_account_json, call_reject_message |
| `panel_users` | id, name, password_hash |
| `user_connections` | user_id, connection_id |
| `contacts` | id, connection_id, lid, phone, name — UNIQUE(connection_id, lid) y UNIQUE(connection_id, phone) |
| `messages` | id, connection_id, contact_id, wa_message_id, direction, type, body, media_path, sent_by (`flow`/`ai`/`human`/`contact`/`system`), offline, wa_timestamp, created_at — UNIQUE(connection_id, wa_message_id) |
| `tags`, `contact_tags` | etiquetas por conexión |
| `chat_state` | connection_id, contact_id, paused_until, paused_by |
| `flows` | id, connection_id, name, version, definition_json, active |
| `flow_runs` | id, connection_id, contact_id, flow_id, flow_version, current_step, status, end_reason, started_at, ended_at |
| `scheduled_jobs` | id, connection_id, contact_id, flow_run_id, kind, run_at, payload_json, status, attempts, last_error — índice (status, run_at) |
| `flow_events` | connection_id, flow_run_id, step_id, event, created_at |
| `payments` | id, connection_id, contact_id, flow_run_id, message_id, amount, recipient_match, confidence, status, raw_json |
| `ai_calls` | connection_id, contact_id, kind, model, input_tokens, output_tokens, created_at |

## Iteraciones

| # | Entrega | Criterio de término |
|---|---|---|
| 1 | Esqueleto + adaptador Baileys con QR en terminal, eco y rechazo de llamadas | `npm run check` en verde; QR escaneado con número de prueba; "hola" → "eco: hola"; llamada rechazada; reinicio reconecta sin QR |
| 2 | Migraciones SQLite, repositorios, gestor multi-conexión | Test de integración: 2 conexiones falsas aisladas por `connection_id`, sin duplicados al reconectar |
| 3 | Motor de flujo, programador, horario de silencio, pausas humanizadas, comandos, envío de audio/imagen/PDF | Tests con reloj falso: secuencia de `docs/flujo-costura.md`, seguimiento a los 30 min, cancelación por intención, reanudación tras reinicio, silencio 22:00–09:00 |
| 4 | IA: intenciones, respuestas, fechas, comprobantes, costos | Tests con cliente simulado + `npm run ai:eval` contra la API real |
| 5 | Panel | Tests de rutas + `npm run e2e` |
| 5b | Prueba local 1–2 días con flujo real | Sin errores, embudo coherente, seguimientos a tiempo |
| 6 | Despliegue y respaldos | `deploy/verify.sh`: HTTPS, reinicio sin QR, restauración + `integrity_check` |
| 7 | Cambio al número de ventas, apagar Sendypro | 48 h sin errores con flujo real |

## Riesgos

Baneo del número; cambios de protocolo que rompen Baileys; avisos dependientes de la misma conexión; comprobantes falsos o mal leídos; costos de IA (límite diario por contacto); filtración de credenciales; duplicados y carreras; datos personales (Ley 21.719); RAM.
