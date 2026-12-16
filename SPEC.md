# SPEC — Plataforma personal de WhatsApp

Plataforma propia (uso personal y de personas de confianza) conectada a WhatsApp por QR, con flujos automáticos y chatbot (Claude). Reemplaza a Sendypro en el flujo de ventas de costura de "Comparte con Anto & Leo".

## Objetivo

- Flujo de ventas: la clienta escribe "Quiero coser" desde un anuncio, recibe el libro y regalos, decide si aporta por transferencia; un seguimiento a los 30 minutos. Flujo aprobado en `docs/flujo-costura.md`.
- Hasta 3 o 4 conexiones (números), cada una con su QR, flujos y prompt.

## Fuera de alcance

API oficial de WhatsApp, permisos por rol más allá de administradora/cuenta, venta del servicio a terceros, más de 3 o 4 conexiones, responder chats desde el panel (v1).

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
- Por comandos en el chat "Yo" (contigo mismo). Nada llega a la clienta.
  - `#pausa` (o `#pausa 10`): lista los últimos N chats con actividad (5 por defecto, máx. 20), numerados, con nombre de WhatsApp y teléfono. Se responde con el número (o varios: `1 3`).
  - `#bot` (o `#bot 10`): lista solo los chats pausados; se responde con el número para reactivar.
  - La lista queda en `pending_commands` y vence a los 10 minutos. Comandos atrasados (llegados con el bot apagado) no se ejecutan.
- La pausa expira sola tras un plazo configurable por conexión (24 h por defecto); se puede reanudar antes con comando o desde el panel.
- Seguimientos que vencen durante la pausa se descartan.
- Mensajes manuales enviados desde el teléfono se registran como `human` pero no pausan el bot.

### Flujos
- Flujo de costura rediseñado y aprobado (2026-12-01): ver `docs/flujo-costura.md` (textos exactos, pasos, archivos).
- Decisiones del rediseño: espera de hasta 7 días tras "¿Te lo mando?" con un recordatorio a las 24 h y cierre silencioso (etiqueta `sin respuesta`) si no responde (cambio del 2026-12-02; antes 60 s; **reemplazado el 2026-12-16**: la espera dura 10 min y, sin respuesta, sigue igual con el material; si responde que no —«no», «no gracias», «ahora no»…, o la IA si empieza con «no» y no es claro— el flujo se corta (`on_no` de la espera, etiqueta `dijo que no`, estado perdida); un «no» escrito antes de la pregunta también corta); un solo seguimiento a los 30 min tras el mensaje de urgencia; libros de bonificación enviados con cualquier comprobante válido, sin límite de fecha; horario de silencio 22:00–09:00 para la conexión de costura.
- Incluye: mensaje de agradecimiento tras pago, horario de silencio (por conexión), disparadores variables (normalizados: mayúsculas, tildes, texto extra; varios disparadores por flujo), pausas humanizadas ("escribiendo…" + retrasos aleatorios).
- Horario de silencio: los envíos se corren al final del horario, salvo un recordatorio con hora pedida explícitamente por la clienta.
- Si la clienta vuelve a escribir el disparador, el flujo se reinicia.
- Jobs vencidos durante una caída: se ejecutan si el atraso es menor que `late_grace_min` (60 min por defecto); si no, se cancelan y se registran.

### Motor de flujo (iteración 3)
- Flujo como datos en `flows/<nombre>.json` (en git, sin datos bancarios), validado con zod al arrancar y guardado en `flows` con versión (nueva versión solo si cambia el contenido; cada ejecución sigue con su versión).
- Configuración local por conexión, fuera de git: `data/conexiones/<id>/config.json` (`{"flujos": ["costura"], "silencio": "22:00-09:00"}`) y, por cuenta, `data/cuentas/<cuenta>/<variable>.txt` para cada `{{variable}}` (p. ej. `banco.txt`) y la media en `data/cuentas/<cuenta>/media/` (desde la iteración 5d, paso 3). Sin `config.json` la conexión no corre flujos. `npm run conexion:preparar` crea las plantillas y lista lo que falta.
- El bot no arranca si falta un archivo, una variable o si `banco.txt` sigue diciendo "COMPLETAR".
- Cada paso, espera, seguimiento y recordatorio es un job en `scheduled_jobs` (no `setTimeout` encadenados). Al terminar un job, en la misma transacción se marca hecho y se agenda el siguiente. Se toman con `UPDATE` condicional (idempotente) y `dedupe_key` única.
- Tras un reinicio del proceso, los jobs que quedaron `running` se reintentan (se prefiere un posible duplicado a perder un envío). Un envío que falla se reintenta 2 veces (15 s, 30 s); si sigue fallando, la ejecución se corta y se avisa al chat "Yo".
- Pausas: las de hasta 60 s se humanizan ±30 % y muestran "escribiendo…" ("grabando audio…" antes de la nota de voz); las largas son exactas. Respuestas, seguimientos y recordatorios muestran "escribiendo…" ~2 s antes.
- Intenciones y comprobantes se evalúan desde el paso 15 (`waiting_payment`) y mientras se pregunta cuándo (`asking_when`); antes, los mensajes solo se guardan (salvo la respuesta a "¿Te lo mando?").
- Comprobante dudoso: además de etiquetar y avisar, cancela el seguimiento de 30 min (ya envió algo parecido a un comprobante).
- Pago más tarde: si no se entiende la fecha, el recordatorio queda para el día siguiente a las 10:00. Recordatorio con hora explícita → política `exact` (ignora el silencio); sin hora → `defer`.
- Un job que vence durante una pausa se descarta; si era un paso de la secuencia, la ejecución termina con `end_reason = 'pausa'`. Si vence fuera de `late_grace_min`, se marca `expired` y la secuencia termina con `end_reason = 'atraso'`.
- IA detrás de interfaces (`IntentClassifier`, `ReceiptReader`, `WhenParser`). Iteración 3: palabras clave, intérprete de fechas simple y lector que responde siempre "dudoso".
- Modo solo para desarrollo: `DEV_ESCALA_TIEMPO=60` divide por 60 las esperas mayores de 60 s (seguimiento, recordatorios, duración de la pausa); `DEV_COMPROBANTE=valido` acepta cualquier imagen como comprobante.

### IA (iteración 4)
- Claude Haiku 5.5 (`claude-haiku-5-5`) con salida estructurada (JSON validado con zod), SDK `@anthropic-ai/sdk` fijado. Clave en `.env` (`ANTHROPIC_API_KEY`), nunca en git.
- **Desde la iteración 5e (plan en `docs/plan-ia-cuenta.md`)** la IA es de la cuenta y vive en la base: viene encendida por defecto (cuenta encendida, números nuevos marcados, todos los momentos activos) y la cuenta decide si la usa, en qué números (`connections.ai_enabled`) y en qué momentos de cada flujo responde (`ai_stages_off`). Responde en un número si la cuenta la tiene encendida, el número está marcado, la administradora le dio permiso (`panel_users.ai_allowed`) y hay `ANTHROPIC_API_KEY`; si no, usa el respaldo sin IA (palabras clave, comprobantes siempre dudosos, sin respuestas libres). Sin clave el bot arranca igual, con la IA apagada.
- **Desde el 2026-12-14 (migración 10) la IA vive dentro de cada flujo**: cada flujo tiene su propio prompt completo (`ai_contexts` con `flow_name`); ya no hay contexto general, ni encendido por cuenta ni por número (`ai_settings.enabled` y `connections.ai_enabled` quedan en 1 sin uso). La IA responde en un número si la administradora le dio permiso a la cuenta y hay `ANTHROPIC_API_KEY`, y solo a clientas que van en un flujo con prompt, en los momentos marcados de ese flujo. A quien no va en ningún flujo no le responde (las intenciones, fechas y comprobantes siguen funcionando dentro de los flujos). La migración copió el contexto general activo de cada cuenta a sus flujos sin prompt propio (el general queda guardado, sin uso), y una cuenta con la IA apagada quedó con todos los momentos de sus flujos apagados. Lo que sigue en esta sección sobre contexto general, encendido y números describe lo anterior.
- Prompt: el del flujo en que va la clienta (activo o el último), versionado en `ai_contexts`. Sin flujo, o sin prompt, no responde. Se agrega debajo de las reglas fijas (`REPLY_RULES`: formato, no confirmar pagos, avisar a una persona). Las `{{variables}}` se rellenan con las de la cuenta al responder.
- Compatibilidad: `"ia": {"prompt": "costura", "limite_diario": 20}` en `config.json`: al arrancar, el texto de `prompts/<nombre>.md` es el prompt del flujo con ese nombre (si no hay uno, de cada flujo del número); entra como versión nueva solo si el archivo cambió. La primera vez el límite pasa a la cuenta si no tenía uno.
- Prompt de costura en `prompts/costura.md` (en git, sin datos bancarios; usa `{{banco}}`; también lo usan `npm run simular` y `npm run ai:eval`). Las reglas fijas de las respuestas (no confirmar pagos, cuándo pedir ayuda humana, cuándo no responder) están en el código (`src/ai/claude-replies.ts`).
- Intención (esfuerzo bajo) con los últimos 8 mensajes como contexto; fecha (esfuerzo bajo) con la hora actual de Chile; comprobante (esfuerzo medio) con la imagen o el PDF; respuesta (esfuerzo medio) con los últimos 20 mensajes y la situación del flujo (`src/flows/situation.ts`: cita la frase de inicio y la pregunta del propio flujo). Las instrucciones fijas (`REPLY_RULES`, intenciones) no nombran a ningún negocio: eso va en el contexto de la cuenta o del flujo.
- Comprobantes: la IA solo transcribe; el código decide. Válido = transferencia exitosa, monto > 0 y RUT del destinatario igual al de `banco.txt` de la cuenta (o, sin RUT visible, titular y banco coinciden). Un número de operación ya usado por otra clienta queda dudoso. Se aceptan imágenes y PDF; se guardan en `data/media/<id>/recibidos/` y cada lectura queda en `payments`.
- Respuestas: se agrupan los mensajes seguidos (8 s sin escribir); durante la secuencia (pasos 1–15) la respuesta queda pendiente y sale al terminar; la IA puede decidir no responder ("ok", "sí"). Si necesita una persona responde algo breve y avisa al chat "Yo". Límite de respuestas por clienta cada 24 h (aviso una vez).
- Si la API falla o rechaza: intención por palabras clave, fecha con el intérprete simple, comprobante dudoso, sin respuesta (aviso al chat "Yo" como máximo una vez por hora). El flujo nunca se corta.
- Cada llamada queda en `ai_calls` con tokens y costo estimado (tarifa de Haiku 5.5); `npm run db:resumen` muestra el gasto. `npm run ai:eval` mide aciertos contra la API real (`eval/casos.json` y comprobantes de ejemplo en `data/eval/comprobantes/`).

### Avisos
Al chat "Yo" de cada conexión (comprobante por revisar, errores). Si la conexión cae, el estado se ve en el panel.

### Panel (v1, iteración 5)
- Fastify + htmx (servido localmente, sin CDN), en el mismo proceso que el bot (`npm run dev` lo abre en `http://127.0.0.1:3000`; `PANEL_PUERTO=0` lo desactiva). Escucha solo en 127.0.0.1; en el servidor, Caddy pone el HTTPS (`PANEL_HTTPS=1`: cookie `__Host-sid` con `Secure`).
- Login con contraseña (argon2id) y cookie de sesión (`HttpOnly`, `SameSite=Lax`, 7 días). En la base solo se guarda el hash del token. Token CSRF por sesión en todo POST y rechazo de POST de otro origen. CSP sin scripts en línea, `X-Frame-Options: DENY`, `no-store`.
- Mismo mensaje para usuario inexistente o clave mala (y mismo tiempo de respuesta). 5 fallos en 15 min (por IP o usuario) bloquean 15 min.
- **Cuentas con aprobación** (pedido del 2026-12-03): nadie entra sin aprobación. `/registro` solo crea una solicitud pendiente (máx. 3 por IP por hora y 10 pendientes); la administradora la aprueba en «Cuentas» (sin elegir números) o la rechaza (se borra). La primera cuenta se crea por consola: `npm run panel:usuario -- --usuario <u> --nombre "<N>" --admin`.
- **Cuentas dueñas de sus números** (iteración 5d, paso 1): cada número (`connections.owner_id`) tiene una cuenta dueña, hasta su tope (`panel_users.max_connections`, 5 por defecto, entre 0 y 50; no se puede bajar por debajo de los que ya tiene). Una cuenta ve solo sus números; un número ajeno responde 404. Sin dueña = solo lo ve la administradora (así quedan los creados por terminal hasta asignarlos).
- **Administradora** (`panel_users.is_admin`): ve todas las cuentas y todos los números (también los futuros), aprueba solicitudes y en «Cuentas» asigna números sin dueña, quita números (quedan sin dueña), cambia topes, hace o quita administradora y quita o devuelve el acceso (cierra sus sesiones). No puede cambiarse el rol ni quitarse el acceso a sí misma. Para pasar un número de una cuenta a otra, primero se le quita. El inicio de la administradora muestra los números agrupados por cuenta («Tus números», cada cuenta y «Sin dueña»); el de una cuenta, «Mis números» con su uso («2 de 5»).
- **Números desde el panel** (iteración 5d, paso 2): «Agregar número» (inicio) pide un nombre, crea el número con id a partir del nombre (sin repetir, ni con eliminados), dueña = la cuenta y dentro de su tope; crea `data/conexiones/<id>/config.json` por defecto (`{"flujos": [], "silencio": "22:00-09:00"}`) y `data/media/<id>/`, y lo enciende en el mismo proceso: el QR aparece en su resumen. «Conectar» enciende un número detenido; «Vincular de nuevo», tras cerrarse la sesión desde el teléfono, borra las credenciales y pide QR nuevo. «Desvincular WhatsApp» (con confirmación) cierra la sesión, borra `auth_state/<id>/` y olvida el teléfono (`self_*`, `last_online_at`); los datos quedan. «Eliminar número» (con confirmación) además lo archiva (`connections.archived_at`, migración 6): no se ve, no cuenta para el tope, no arranca y se cancelan sus envíos pendientes; conversaciones, pagos y flujos quedan para el historial. En `panel:demo`, los números nuevos piden un QR de mentira y «Simular escaneo» los conecta (solo demo). «Números sin dueña» queda como respaldo (números creados por terminal).
- Migración 5: `all_connections` pasó a `is_admin`; el número que veía una sola cuenta normal en `user_connections` quedó como suyo y el resto sin dueña; `user_connections` se eliminó.
- Funciones: elegir conexión; estado en vivo y QR (se actualiza cada 3 s; el QR vive solo en memoria); chats con búsqueda y filtros (estado, etiqueta, paso actual); conversación con remitente (clienta, flujo, IA, teléfono), paso, próximos envíos y comprobantes; pausar (duración de la conexión, 1 h o 7 días) y reactivar el bot por chat; agregar y quitar etiquetas; exportar CSV (UTF-8 con BOM y `;` para Excel, una fila por mensaje) o JSON (por chat) respetando los filtros; embudo por paso (por período y versión) con estado actual, motivos de cierre, intenciones, comprobantes y etiquetas.
- **IA de la cuenta** (iteración 5e, paso 3; reemplazada el 2026-12-14): la sección «IA» (`/c/:conn/ia`) ya no existe: el menú no la muestra y la ruta lleva a «Flujos». Lo que tenía pasó a la IA de cada flujo (prompt con revisión y versiones, límite y gasto) o se quitó (encendido, números, «sin flujo», contexto general).
- **IA de cada flujo** (`/c/:conn/flujos/:nombre/ia`; rediseño del 2026-12-14): el editor del flujo tiene el apartado «IA» (prompt guardado o «Todavía sin prompt», momentos activos) con «Abrir la IA de este flujo» / «Escribir el prompt». La página tiene el prompt completo del flujo («Revisar cambios» con diferencias por línea, avisos —deja de usar `{{banco}}`— y errores —vacío, más de 20.000 caracteres, un `{{dato}}` que la cuenta no tiene o que dice «COMPLETAR»— y costo aproximado; «Guardar» crea una versión; cualquier versión se activa o descarga como `prompt-<flujo>-v<n>.md`), «Probar en este flujo», «Cuándo responde» (casillas por momento: Esperando su respuesta, Esperando aporte, Preguntando cuándo paga, Pagado, No le interesa, Terminado, Cerrado), «Límite de respuestas» (por clienta cada 24 h, común a la cuenta) y el gasto de 30 días por número. Avisa si falta la clave de la API, si la administradora no le dio permiso o si el flujo no tiene prompt. Al pasar un número a otra cuenta, el prompt y los momentos acompañan a cada flujo (se mueven o se copian igual que el flujo).
- Edición de flujos: modo guiado (disparadores, textos, pausas y esperas) o avanzado (JSON completo, para cambiar la estructura). Se valida con el mismo `FlowSchema` y las mismas revisiones del arranque (archivos de media, variables, "COMPLETAR"); se muestra la diferencia campo por campo y avisos (p. ej. un texto que dejó de usar `{{banco}}`) antes de guardar. Guardar crea una versión nueva (`source = panel`) y el motor la usa sin reiniciar; las ejecuciones en curso siguen con su versión. Cualquier versión se puede reactivar (volver atrás) o descargar en JSON. Si otra versión se activó mientras se editaba, no se guarda.
- **Editor de flujos más cómodo** (pedido del 2026-12-16): un «+» entre cada par de mensajes (y antes del primero) abre los tipos de bloque (Mensaje, Nota de voz, Imagen, PDF, Esperar respuesta) y lo agrega justo ahí (`agregar:<secuencia>:<tipo>:<posición>`); el «Agregar» de abajo sigue agregando al final. Una imagen nueva viene con su cuadro «Texto bajo la imagen (opcional)»; si queda vacío, al revisar se envía la imagen sola (`dropEmptyCaptions`). El editor ya no muestra las tarjetas «Datos de banco» ni «Cómo escribir», y se quitó la ruta que guardaba el banco desde el panel; `banco.txt` y `{{banco}}` siguen funcionando para los flujos que lo usan y para revisar comprobantes.
- **Datos de la cuenta de cada flujo** (pedido del 2026-12-16): en el editor, antes de «Cuando paga» (o del botón para agregarla), la tarjeta «Datos de tu cuenta para revisar comprobantes» guarda los datos bancarios de ese flujo en `data/cuentas/<cuenta>/flujos/<flujo>/banco.txt` (fuera de git; no van al JSON del flujo ni a sus versiones). Se guardan con su botón o con cualquier botón del editor si cambiaron (auditoría `cuenta_pago_flujo`), sin perder el borrador; vaciarlos borra el archivo. Con ellos el bot revisa los comprobantes de las clientas de ese flujo y arma su `{{banco}}` (mensajes, prompt de la IA, «Probar la IA» y `ai:comparar`); se leen al momento, sin reiniciar. Sin datos propios se usa `banco.txt` de la cuenta. Al pasar un número a otra cuenta, los datos de cada flujo lo acompañan con el nombre con que quedó el flujo (nunca sobrescriben).
- **Editor de flujos en lienzo** (pedido del 2026-12-16): el editor se abre como un lienzo horizontal (`src/panel/flow-canvas.ts`, script `/static/lienzo.js` de `src/panel/client.ts`): Inicio → bloques de mensajes (cada tramo entre esperas es un bloque con vista previa de textos, audios, imágenes y PDF) → «Espera su respuesta» (salidas «Responde o no contesta» y «Dice que no» → «Se corta») → «Espera el comprobante» (válido → «Cuando paga»; dudoso → «Lo revisas tú»; no responde → seguimiento; respuestas automáticas). Las líneas se dibujan en el navegador; cada una tiene un «+» para insertar un bloque ahí, y «+ Bloque» agrega al final. Se mueve arrastrando con el mouse (o el dedo); la rueda solo acerca o aleja (cambio del 2026-12-16); tiene botones de zoom, «ver todo» y mapa chico; la posición se recuerda en la pestaña. Tocar un bloque abre su ventana al centro de la pantalla (`#cajon-…`; antes era un panel lateral, cambio del 2026-12-16; se cierra con la X, «Listo», Esc o tocando fuera; en celular ocupa toda la pantalla) con los mismos campos de antes, barras «+» de ancho completo entre mensajes y «Listo»; todo el lienzo es un solo formulario, así que el borrador funciona igual, y al volver se reabre el bloque que estaba abierto (o el del mensaje vacío si hubo un error). «IA del flujo», «Dónde funciona» y «Versiones» se abren también como ventanas al centro. Las pestañas «Lista» (`?modo=lista`, el editor vertical de antes) y «Avanzado (JSON)» siguen. Sin JavaScript se ve el lienzo como página desplazable y los paneles abren con el `#ancla`.
- **Ventana de un bloque** (pedido del 2026-12-16): sin «+» entre mensajes; arriba, fija mientras se baja, una barra con Mensaje, Nota de voz, Imagen y PDF agrega al final de ese bloque (la espera de respuesta se agrega con el «+» de las líneas o «+ Bloque») (y la ventana se reabre mostrando lo nuevo). Cada tipo tiene su color (mensaje azul, nota de voz morado, imagen verde, PDF rojo, espera ámbar), y la pausa antes de cada mensaje se muestra como «Espera N segundos». Para insertar entre bloques se usa el «+» de las líneas del lienzo; la vista «Lista» conserva el «+» entre mensajes.
- **Mover sin recargar** (pedido del 2026-12-16): las flechas de subir/bajar de cada mensaje lo mueven en la página (`/static/lienzo.js`), dentro de su bloque, y anotan la posición en `pos:<id>`; el orden se guarda con «Guardar cambios» (o con cualquier botón del editor). Sin JavaScript, las flechas siguen funcionando recargando. «Subir archivo» usa `accion=cargar:<id>` (antes usaba `subir:<id>`, la misma acción que «subir el mensaje», y además lo movía hacia arriba). Con JavaScript, «Subir archivo» tampoco recarga: envía el formulario por detrás, reemplaza solo ese mensaje (con el archivo nuevo elegido) y el borrador; si el archivo no sirve, el error aparece dentro del mismo mensaje. Sin archivo elegido, abre el selector.
- **Guardar directo** (pedido del 2026-12-16): «Guardar cambios» está arriba a la derecha del editor (al lado de «Versiones», con «Descartar») y al pie de cada panel lateral; guarda la versión nueva sin pasar por la página de revisión (`accion=guardar` en `/c/:conn/flujos/:nombre/revisar`). Si hay errores no guarda y los muestra; si otra persona activó otra versión mientras se editaba, no la pisa (409); si hay advertencias (p. ej. el flujo queda apagado), guarda y las muestra. La página de revisión con diferencias queda solo para el modo «Avanzado (JSON)».
- **Etiqueta «Pagado» en WhatsApp Business** (pedido del 2026-12-16): cuando termina la secuencia que deja a la clienta como pagada (`end: "paid"`, «Cuando paga»), el bot pone al chat la etiqueta de WhatsApp Business con el nombre de la etiqueta del comprobante válido (`receipt.valid.tag`, «pagado» en costura; «Pagado» si no tiene), usando la que ya existe aunque cambie mayúscula, tilde o género («Pagado»/«pagada») o creándola si no está (`labelChat` del adaptador, `src/whatsapp/labels.ts`). Para conocer las etiquetas, la primera vez pide a WhatsApp la colección de ajustes completa; sin esa lista no crea ninguna (evita pisar otra con el mismo id). Queda anotado en los eventos (`wa_label`, o `wa_label_failed` con el motivo, p. ej. si el número no es de WhatsApp Business); un fallo no cambia el flujo.
- **Un flujo apagado no se enciende solo** (2026-12-16): si `flows/<nombre>.json` cambia y la versión activa del flujo está apagada (p. ej. desde el panel), al arrancar entra la versión nueva del archivo pero con `"enabled": false` (aviso en el registro); al volver a arrancar no se crean más versiones. Encendido, el archivo nuevo entra como siempre.
- **Interruptor encendido/apagado** (pedido del 2026-12-16): cada flujo de la lista «Flujos» (y el encabezado del editor) tiene un interruptor verde (encendido) / rojo (apagado); un clic guarda una versión nueva con el estado cambiado (`POST /c/:conn/flujos/:nombre/estado`, `encender=1|0`). Encender revisa lo mismo que guardar (archivos, datos y frases que choquen con otro flujo encendido); apagar siempre se puede y las clientas que ya iban en el flujo siguen.
- **Modo oscuro** (pedido del 2026-12-16): botón sol/luna en la barra de arriba (`/static/tema.js`); por defecto sigue al teléfono o computador y la elección se recuerda en ese dispositivo (`localStorage`).
- **Espera de «¿Te lo mando?»** (cambio del 2026-12-16): la espera tiene `on_no` (casilla «Si responde que no… se corta el flujo» en el editor; las esperas nuevas la traen marcada). Si no contesta en 10 min, el flujo sigue igual; si contesta, sigue; si dice que no (claro, o ambiguo y la IA de intenciones lo clasifica como «no me interesa»), el flujo se corta (`lost`, motivo `dijo_que_no`, etiqueta «dijo que no»), también si lo escribió mientras llegaban los primeros mensajes.
- **Flujos de la cuenta** (iteración 5d, paso 3; migración 7): cada flujo es de una cuenta y elige en qué números funciona (`flow_targets`). La migración juntó los flujos de los números de cada cuenta conservando ids, versiones y ejecuciones; si dos números tenían un flujo con el mismo nombre, el segundo (por id de número) quedó como `<nombre>_<número>`. El editor tiene «Dónde funciona» (casillas de los números vigentes de la cuenta; los que lo piden en su `config.json` quedan marcados sin poder desmarcarse); un flujo nuevo parte marcado en el número desde donde se creó. Al guardar, activar una versión o cambiar dónde funciona, se rechazan frases de inicio iguales o contenidas una en otra entre flujos encendidos de un mismo número. Banco y media son de la cuenta (`data/cuentas/<cuenta>/`), así que el lector de comprobantes usa el banco de la dueña del número. Al pasar un número a otra cuenta, sus flujos lo acompañan (se mueven si eran solo de ese número, se copian si eran compartidos, se renombran si choca el nombre, o solo se marca el número si la cuenta ya tiene el mismo flujo idéntico) y la cuenta nueva recibe copia del banco y la media que le falten. Chats, Resumen y Embudo tienen el selector «Todos mis números» (`?numeros=todos`); cada chat muestra de qué número es y el CSV agrega la columna `numero`.
- Archivo frente a panel al arrancar: si `flows/<nombre>.json` cambió desde la última importación, se importa como versión nueva (y el log avisa si reemplaza una edición del panel); si no cambió, se mantiene la versión activa aunque venga del panel.
- Cada acción del panel (login, pausa, etiqueta, exportación, flujo, cuentas) queda en `panel_audit`.
- **Comparar con chats reales** (`npm run ai:comparar`, pedido del 2026-12-12; `src/eval/`): lee chats exportados de WhatsApp (Android `.txt`, iPhone `.zip` con `_chat.txt`; la media llega como «[imagen]», «[nota de voz]»…) o del panel («Chats» → Exportar, `.csv` o `.json`; ahí se sabe qué mandó el flujo y qué la IA o el teléfono, y el negocio es «Negocio»), reconoce al negocio (el remitente común a los chats, o `--negocio`) y los mensajes del flujo (por el trozo más largo de cada texto, sin variables), y deduce el momento de la clienta en cada punto. En cada grupo de mensajes de la clienta hace lo que haría el bot: frase de inicio, intención o fecha en «Esperando aporte»/«Preguntando cuándo», comprobante (no se prueba sin la imagen) o la respuesta de la IA con el prompt del flujo (sin flujo no responde; si el flujo no tiene prompt en la base, usa `prompts/<flujo>.md`), la situación y los momentos de la cuenta (esperando respuesta: la IA ve el resto de la secuencia, no la respuesta de Sendy). Informe HTML (lado a lado) y CSV con una columna para anotar cuál es mejor, en `data/eval/comparacion/` (fuera de git: son datos personales). Tope `--limite` (100 puntos); la IA ve los nombres y mensajes de las clientas, como en el bot.
- **Probar la IA** (`/c/:conn/ia/probar`, pedido del 2026-12-10; enlace en la IA de cada flujo): se escribe como si fuera una clienta, eligiendo dónde va (sin flujo —la IA no responde; sirve para probar la frase de inicio—, o un flujo y su momento: la conversación parte con los mensajes que el flujo ya le habría enviado). Imita al bot (`src/panel/ai-test.ts`): la frase de inicio arranca el flujo, contestar la pregunta sigue la secuencia, en «Esperando aporte» y «Preguntando cuándo» se clasifica la intención y se aplica la acción del flujo, y solo cuando el bot real lo haría se pide la respuesta a la IA con el prompt del flujo, la «situación» (`describeSituation`) y la conversación; respeta los momentos apagados. Muestra notas de lo que haría el bot (aviso al chat «Yo», no responder). No envía nada por WhatsApp ni guarda mensajes: el estado viaja en el formulario. Usa la IA real (`PanelOptions.aiTester`; en `panel:demo`, respuestas simuladas): el gasto queda en `ai_calls` con `contact_id` null y hay un tope de 100 usos por número cada 24 h. Requiere el permiso de IA de la cuenta.
- Fuera de v1: responder chats y ver las imágenes recibidas desde el panel.
- Prueba sin WhatsApp: `npm run panel:demo` (bot real con WhatsApp simulado, clientas inventadas, base en memoria; `demo` = administradora dueña de Costura, con IA simulada (nunca llama a la API), prompt en el flujo de costura (versión 1 del archivo y 2 del panel); `vale` = cuenta normal dueña de Prueba, sin prompts; «Tienda» sin dueña; clave `demo-panel-2026`).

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
| `connections` | id, name, owner_id (cuenta dueña o null), archived_at (eliminado desde el panel), enabled, status, self_lid, self_phone, last_online_at, ai_prompt, ai_enabled (siempre 1 desde la migración 10, sin uso), ai_config_imported_at, pause_default_min, quiet_start, quiet_end, late_grace_min, receipt_account_json, call_reject_message |
| `panel_users` | id, username, name, password_hash, status (`pending`/`active`/`disabled`), is_admin, max_connections, ai_allowed (la administradora le permite usar la IA), request_note, approved_by, approved_at, last_login_at |
| `panel_sessions` | token_hash (sha256 del token de la cookie), user_id, csrf_token, expires_at |
| `auth_attempts` | kind (`login_failed`/`signup`), username, ip, created_at |
| `panel_audit` | user_id, connection_id, action, detail_json, created_at |
| `contacts` | id, connection_id, lid, phone, name — UNIQUE(connection_id, lid) y UNIQUE(connection_id, phone) |
| `messages` | id, connection_id, contact_id, wa_message_id, direction, type, body, media_path, sent_by (`flow`/`ai`/`human`/`contact`/`system`), offline, wa_timestamp, created_at — UNIQUE(connection_id, wa_message_id) |
| `tags`, `contact_tags` | etiquetas por conexión |
| `ai_calls` | connection_id, contact_id, kind (`intent`/`when`/`receipt`/`reply`), model, tokens, cost_usd, outcome (`ok`/`refusal`/`invalid`/`error`) |
| `pending_commands` | connection_id, command, options_json, expires_at (lista de `#pausa`/`#bot` esperando un número) |
| `chat_state` | connection_id, contact_id, paused_until, paused_by |
| `flows` | id, owner_id (cuenta; null = sin dueña), name, version, definition_json, hash, active, source (`archivo`/`panel`), created_by — único (owner, name, version) |
| `flow_targets` | owner_id, flow_name, connection_id — en qué números funciona cada flujo |
| `ai_contexts` | id, owner_id (cuenta; null = sin dueña), flow_name (el flujo; null = contexto general antiguo, sin uso desde la migración 10), version, text (con `{{variables}}` sin reemplazar), hash, active, source (`archivo`/`panel`), created_by — único (owner, flujo, versión) |
| `ai_settings` | owner_id (una fila por cuenta), enabled (siempre 1 desde la migración 10, sin uso), daily_limit (1–500, por defecto 20), updated_at, updated_by |
| `ai_stages_off` | owner_id, flow_name, stage — momentos en que la cuenta apagó las respuestas de la IA |
| `flow_runs` | id, connection_id, contact_id, flow_id, flow_version, current_sequence, current_step, status, end_reason, started_at, ended_at — una sola activa por contacto |
| `scheduled_jobs` | id, connection_id, contact_id, flow_run_id, kind, step_id, run_at, quiet_policy, payload_json, status, attempts, last_error, dedupe_key — índice (status, run_at) |
| `flow_events` | connection_id, flow_run_id, step_id, event, created_at |
| `payments` | id, connection_id, contact_id, flow_run_id, message_id, amount, recipient_match, confidence, status, raw_json |
| `ai_calls` | connection_id, contact_id, kind, model, input_tokens, output_tokens, created_at |

## Iteraciones

Estado: 1, 2 y 3 cerradas y probadas en Windows con el número de prueba (iteración 3: secuencia completa con audio, imagen y PDF, seguimiento, comprobante, `#pausa`/`#bot` y `db:resumen`, el 2026-12-01). Iteración 4: tests en verde, `npm run ai:eval` aprobado con la API real (intenciones 39/39, fechas 15/15, comprobantes 3/3, respuestas 10/11) y `npm run simular` revisado caso a caso (2026-12-03). Pendiente: descargar un comprobante real desde WhatsApp con un número de prueba (se hará en la prueba local, iteración 5b). Iteración 5 (panel) cerrada: tests de rutas y `npm run e2e` en verde, y prueba manual con `npm run panel:demo` en Windows aprobada (2026-12-03). Iteración 5d, paso 1 (cuentas dueñas de sus números + administradora): tests, `npm run e2e` y revisión en `panel:demo` (escritorio, celular, modo oscuro) en verde (2026-12-03). Paso 2 (agregar, conectar, desvincular y eliminar números desde el panel): tests, `npm run e2e` y revisión en `panel:demo` en verde (2026-12-03). Paso 3 (flujos de la cuenta con «Dónde funciona», banco y media por cuenta, selector «Todos mis números»): tests, `npm run e2e` y revisión en `panel:demo` en verde, y prueba manual con `npm run panel:demo` en Windows aprobada (2026-12-04). Iteración 5d completa. Iteración 5e (IA de la cuenta, plan en `docs/plan-ia-cuenta.md`), paso 1 (migración 8 y repositorios `ai-contexts`/`ai-settings`, sin cambiar el comportamiento): tests en verde (2026-12-05). Paso 2 (importar `"ia"` de `config.json`, el motor lee la IA de la base, contexto por flujo, momentos y IA activa por defecto; migración 9): tests en verde (2026-12-05). Paso 3 (página «IA» del panel: encendido, números, límite, «sin flujo», gasto y contexto general con revisión y versiones): tests, `npm run e2e` y revisión en `panel:demo` (escritorio, celular, modo oscuro) en verde (2026-12-05). Paso 4 (IA de cada flujo: contexto propio con versiones, «Usar el contexto general», momentos en que responde, y la IA acompaña a los flujos al pasar un número): tests, `npm run e2e` y revisión en `panel:demo` en verde (2026-12-05). Paso 5 («Cuentas»: permiso «Puede usar IA» y gasto de IA de 30 días por cuenta; `panel:usuario --sin-ia`; demo con IA simulada y contexto por flujo): tests, `npm run e2e` y revisión en `panel:demo` en verde (2026-12-05). Paso 6 (instrucciones fijas de la IA sin textos de costura; la «situación» cita la frase de inicio y la pregunta del propio flujo): tests en verde (2026-12-05) y `npm run ai:eval` aprobado con la API real (intenciones 39/39, fechas 15/15, respuestas 11/11, comprobantes 3/3; 2026-12-06). Iteración 5e completa.

| # | Entrega | Criterio de término |
|---|---|---|
| 1 | Esqueleto + adaptador Baileys con QR en terminal, eco y rechazo de llamadas | `npm run check` en verde; QR escaneado con número de prueba; "hola" → "eco: hola"; llamada rechazada; reinicio reconecta sin QR |
| 2 | Migraciones SQLite, repositorios, gestor multi-conexión | Test de integración: 2 conexiones falsas aisladas por `connection_id`, sin duplicados al reconectar |
| 3 | Motor de flujo, programador, horario de silencio, pausas humanizadas, comandos, envío de audio/imagen/PDF | Tests con reloj falso: secuencia de `docs/flujo-costura.md`, seguimiento a los 30 min, cancelación por intención, reanudación tras reinicio, silencio 22:00–09:00 |
| 4 | IA: intenciones, respuestas, fechas, comprobantes, costos | Tests con cliente simulado + `npm run ai:eval` contra la API real |
| 5 | Panel | Tests de rutas + `npm run e2e` |
| 5d | Cuentas con varios números (máx. 5) y flujos de la cuenta con "Dónde funciona" — plan en `docs/plan-multinumero.md` | Por paso: tests + `npm run e2e` + revisión en `panel:demo` |
| 5b | Prueba local 1–2 días con flujo real | Sin errores, embudo coherente, seguimientos a tiempo |
| 6 | Despliegue y respaldos | `deploy/verify.sh`: HTTPS, reinicio sin QR, restauración + `integrity_check` |
| 7 | Cambio al número de ventas, apagar Sendypro | 48 h sin errores con flujo real |

## Riesgos

Baneo del número; cambios de protocolo que rompen Baileys; avisos dependientes de la misma conexión; comprobantes falsos o mal leídos; costos de IA (límite diario por contacto); filtración de credenciales; duplicados y carreras; datos personales (Ley 21.719); RAM.
