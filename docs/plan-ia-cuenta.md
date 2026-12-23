# Plan: IA de la cuenta, con contexto por flujo (iteración 5e)

> Desde el 2026-12-23 ya no hay momentos: la IA está siempre activa y decide sola cuándo escribir (ver `SPEC.md`). Lo que sigue sobre momentos es historia.

Plan aprobado por la dueña el 2026-12-05. Objetivo: que la IA siga la misma idea que los
flujos. Cada cuenta la enciende y escribe su contexto desde el panel. Cuando una clienta va en un
flujo, la IA usa el contexto de ese flujo; si no va en ninguno, usa el contexto general de la cuenta.

## Cómo funciona hoy

- **Encendido**: por número, fuera del panel. `data/conexiones/<id>/config.json` con
  `"ia": { "prompt": "costura", "limite_diario": 20 }` (`src/flows/loader.ts`). Al arrancar se copia a
  `connections.ai_enabled` / `ai_prompt` (`setConnectionAi`), pero esas columnas solo se informan, no se leen.
  Encender o apagar exige editar el archivo y reiniciar el bot.
- **Clave**: una sola, `ANTHROPIC_API_KEY` en `.env` (la paga la dueña). Si un número tiene `"ia"` y
  falta la clave, el bot no arranca (`src/index.ts`).
- **Con IA o sin IA**: un número con `"ia"` usa Claude para cuatro cosas: intenciones, fechas,
  comprobantes y respuestas libres. Sin `"ia"` usa palabras clave e intérprete de fechas simple, los
  comprobantes quedan siempre «dudosos» y no responde mensajes fuera del flujo.
- **Contexto**: `prompts/<nombre>.md` (en git, hoy solo `costura.md`, 2.185 caracteres). Puede usar
  `{{banco}}`, que se rellena con `data/cuentas/<cuenta>/banco.txt`. Es uno solo por número, para todos sus flujos.
- **Qué recibe la IA al responder** (`src/ai/claude-replies.ts`):
  - *Instrucciones fijas* (`REPLY_RULES`, en el código, iguales para todos) + «Información del negocio» = el prompt.
  - *Mensaje*: hora en Chile, nombre de WhatsApp de la clienta, la «situación» en palabras (estado de su
    flujo, armado en `engine.ts → situation()`), los últimos 20 mensajes de la conversación de ese número
    y cuáles siguen sin respuesta personal.
  - Responde en JSON: si responde, el texto, y si hace falta una persona (avisa al chat «Yo»).
- **Cuándo responde**: si el mensaje no lo resolvió el flujo (no es disparador, ni intención, ni
  comprobante). Agrupa mensajes seguidos (8 s), espera a que termine la secuencia y respeta pausas.
- **Límite diario**: respuestas por clienta cada 24 h en ese número (`limite_diario`, por defecto 20).
  Al superarlo no responde más ese día y avisa una vez al chat «Yo». Solo cuenta respuestas, no
  intenciones ni comprobantes.
- **Costos**: cada llamada queda en `ai_calls` (tokens y US$, según la tabla de precios de
  `src/ai/claude.ts`). El Resumen del panel muestra llamadas y gasto de los últimos 30 días.
  Estimación por respuesta: unos 2.500 tokens de entrada (reglas + contexto + conversación) y unos
  300 de salida, o sea alrededor de **US$ 0,0005** (unas 2.000 respuestas por US$ 1). Una clienta en
  el límite (20 al día) cuesta como máximo cerca de US$ 0,01 al día. Un contexto de 20.000 caracteres
  agrega unos US$ 0,0006 por respuesta.
- **Textos de costura dentro del código** (no son del prompt): `REPLY_RULES` nombra a «Anto y Leo» y
  los «libros de regalo»; las intenciones nombran a «Comparte con Anto & Leo»; la «situación» habla de
  «Quiero coser» y «¿Te lo mando?». Para otra cuenta eso es incorrecto (ver paso 6).

## Modelo nuevo

- **Contexto de la IA** = texto libre de la cuenta, versionado como los flujos. Hay dos clases:
  - *General de la cuenta*: para clientas que no van en ningún flujo (o cuyo flujo no tiene contexto propio).
  - *De un flujo*: opcional. Si el flujo no tiene uno, usa el general.
- **Qué contexto usa cada respuesta**: el flujo de la ejecución activa de la clienta en ese número; si
  no tiene, el de su última ejecución (igual que hoy la «situación»). Si ese flujo tiene contexto
  propio activo, ese; si no, el general. Si no hay ninguno, **la IA no responde** (no gasta) y el panel
  avisa «Falta el contexto general».
- **Encendido** (cambio pedido por la dueña el 2026-12-05: **viene activa por defecto** y la cuenta
  decide si la usa y en qué momentos): interruptor de la cuenta (encendido si nunca lo tocó) + casillas
  «Dónde funciona la IA» con sus números (los números nuevos vienen marcados). Encendida en un número =
  Claude para intenciones, fechas, comprobantes y respuestas, igual que hoy con `"ia"`. Se aplica al
  momento, sin reiniciar el bot. Los números que ya existían conservan lo que tenían (con `"ia"` en su
  `config.json`, encendida; sin él, apagada hasta marcarla en el panel).
- **Momentos en que responde** (por flujo, todos activos por defecto): «Esperando su respuesta»,
  «Esperando aporte», «Preguntando cuándo paga», «Pagado», «No le interesa», «Terminado» y «Cerrado»;
  aparte, para la cuenta, «Sin flujo» (clienta que no va en ningún flujo). Mientras se envía la
  secuencia la respuesta espera a que termine, y se revisa el momento en que queda la clienta.
  Apagar un momento solo apaga las respuestas libres: intenciones y comprobantes siguen con IA para que
  el flujo funcione.
- **Límite**: «Respuestas máximas por clienta cada 24 h», uno por cuenta (1 a 500, por defecto 20),
  con el mismo funcionamiento de hoy (cuenta por número y clienta).
- **Administrador**: en «Cuentas» decide si cada cuenta *puede* usar la IA (es su clave y su dinero) y
  ve el gasto de cada una. Al aprobar una cuenta, la casilla «Puede usar IA» viene marcada.
- Los cambios de contexto se usan desde la siguiente respuesta, también en conversaciones en curso
  (a diferencia de los flujos, donde cada ejecución sigue con su versión).

## Pasos (cada uno con tests usando `FakeClaudeClient`, `npm run check`, `npm run e2e` y revisión en `panel:demo`)

### Paso 1 — Base de datos (sin cambiar el comportamiento) ✅ (2026-12-05)
- Migración 8, al final de `src/db/migrations.ts`:
  - `ai_contexts`: `id, owner_id, flow_name` (null = general), `version, text, hash, active, source`
    (`archivo`/`panel`), `created_by, created_at`. Único por (cuenta, flujo, versión), como `flows`.
    Guarda el texto **con** `{{banco}}` sin reemplazar (los datos bancarios nunca entran a la base).
  - `ai_settings` (una fila por cuenta; `owner_id` null = números sin dueña): `enabled, daily_limit, updated_at, updated_by`.
  - `connections.ai_enabled` (ya existe) pasa a ser el «dónde funciona» de la IA.
  - `connections.ai_config_imported_at` (marca que el `"ia"` de su `config.json` ya se importó).
  - `panel_users.ai_allowed INTEGER NOT NULL DEFAULT 1`.
- Repositorios `src/db/repos/ai-contexts.ts` (versiones, importar de archivo, activar, «usar el general»,
  contexto efectivo de un flujo) y `src/db/repos/ai-settings.ts` (encendido, límite, números marcados,
  permiso, `aiStatusFor`), con tests en `test/unit/ia-cuenta.test.ts`. Todavía nadie los usa: el bot
  sigue funcionando igual hasta el paso 2.
- Actualizar en `CLAUDE.md` la excepción a `connection_id` (los contextos son de la cuenta, como los flujos).

### Paso 2 — Importar lo de hoy y que el motor lea la base ✅ (2026-12-05)
- Al arrancar, si un número tiene `"ia"` en `config.json` y aún no se importó:
  - el texto de `prompts/<prompt>.md` entra **tal cual** como *contexto general* de la dueña del número
    (versión 1, `source = archivo`). Así todo se comporta igual que hoy: costura sigue usando
    exactamente ese texto, porque el flujo `costura` no tiene contexto propio y cae al general.
  - se enciende la IA en ese número y `limite_diario` pasa a ser el límite de la cuenta (si la cuenta no
    tenía uno), y se anota la marca de importado.
- Test: el texto guardado es el mismo que la IA recibía antes (el de `prompts/costura.md`, que ya se
  leía sin saltos de línea de Windows ni líneas vacías al final), y la respuesta de costura recibe
  exactamente el mismo `system` que antes (comparando con `FakeClaudeClient`).
- Si `prompts/costura.md` cambia en git, entra como versión nueva del general y se avisa en el registro
  (igual que `flows/*.json`). Si se edita en el panel, manda el panel hasta que el archivo cambie.
- Después de importar, el `"ia"` de `config.json` ya no manda: se maneja en el panel. Si sigue escrito
  no molesta (el registro dice «ia en config.json ya se importó; se maneja en el panel»).
  `conexion:preparar --ia` sigue escribiendo `"ia"` (sirve para importar el prompt la primera vez).
- Motor (`src/flows/engine.ts`): en cada mensaje lee de la base si la IA está encendida en el número
  (cuenta encendida + número marcado + cuenta con permiso) y elige Claude o el respaldo sin IA; al
  responder elige el contexto (flujo → general), rellena `{{banco}}` con el banco de la cuenta y anota en
  el evento `ai_reply` qué contexto y versión usó. Si el momento está apagado no responde (evento
  `ai_reply_stage_off`); si no hay contexto, tampoco (evento `ai_reply_no_context`).
- Migración 9: `ai_stages_off (owner_id, flow_name, stage)`, solo los momentos apagados (sin filas = todos
  activos). Repositorio en `src/db/repos/ai-settings.ts` (`aiStageOn`, `setAiStage`, `listAiStagesOff`).
- Por defecto: `getAiSettings` sin fila = encendida; `createConnection`/`createOwnedConnection` marcan la IA.
- `src/index.ts`: ya no deja de arrancar por falta de clave; la IA queda apagada en todos los números
  con un aviso claro en el registro y en el panel («Falta ANTHROPIC_API_KEY en .env»).
- `npm run simular` y `npm run ai:eval` siguen leyendo `prompts/costura.md`.

### Paso 3 — Página «IA» de la cuenta en el panel ✅ (2026-12-05)
- Nueva entrada «IA» en el menú: `/c/:conn/ia` (revisa acceso; es de la dueña del número, como los flujos).
- Arriba: interruptor «IA encendida», casillas «Dónde funciona» con los números de la cuenta, campo
  «Respuestas máximas por clienta cada 24 h», y gasto de los últimos 30 días (total y por número).
  Avisos: falta la clave, el administrador no le dio permiso, falta el contexto general.
- «Contexto general»: cuadro de texto con ayuda («quiénes son, qué ofrecen, precios, cómo pagar, tono…»),
  botón para insertar `{{banco}}`, contador de caracteres (máximo 20.000) y costo aproximado por respuesta.
  «Revisar» muestra la diferencia con la versión activa y avisos (p. ej. dejó de usar `{{banco}}`, o
  `banco.txt` dice «COMPLETAR»); «Guardar» crea versión nueva. Lista de versiones con «Activar» y «Descargar .md».
- Lista de los flujos de la cuenta con «Usa su propio contexto» / «Usa el general» y enlace al editor.
- Casilla «Responder a clientas que no van en ningún flujo» (momento «Sin flujo»).
- Encender, apagar, cambiar límite y guardar contexto quedan en la auditoría del panel. Todo POST con `_csrf`.
- Hecho así: `src/panel/routes/ai.ts` (rutas) y `src/panel/ai-context.ts` (revisión, diferencias por línea y
  costo aproximado); «IA» es la quinta sección del menú. Sin el botón «insertar `{{banco}}`» (pediría un
  script; la ayuda explica dónde escribirlo) y el contador de caracteres se muestra al abrir y al revisar
  (no mientras se escribe, por la misma razón). `panel:demo` trae el contexto de costura en la cuenta demo.
  Tests en `test/panel/ia.test.ts` y e2e «IA de la cuenta».

### Paso 4 — Contexto del flujo en el editor de flujos ✅ (2026-12-05)
- Nueva sección «Contexto para la IA» en el editor (bajo «Dónde funciona»): opción «Usar el contexto
  general de la cuenta» (por defecto) o «Escribir uno para este flujo», con el mismo cuadro, revisión,
  versiones y avisos del paso 3. No crea versión nueva del flujo (se versiona aparte).
- En la misma sección, casillas «La IA responde cuando la clienta está…» con los momentos del flujo
  (todas marcadas por defecto).
- Si la IA está apagada en los números del flujo, la sección lo dice con enlace a la página «IA».
- Al pasar un número a otra cuenta (`transferNumber`), los contextos acompañan a los flujos que se mueven
  o copian (con sus momentos apagados), y la cuenta nueva recibe copia del contexto general si no tiene
  uno (como el banco).
- Hecho así: el cuadro de texto no cabía bien en la columna lateral del editor, así que el editor muestra
  una tarjeta «IA en este flujo» (qué contexto usa y en cuántos momentos responde) con el botón
  «Contexto y momentos de la IA», que abre `/c/:conn/flujos/:nombre/ia`: «Qué contexto usa» (con «Usar
  el contexto general»), el contexto propio (si no tiene, el cuadro parte con el general y la revisión
  compara con él), sus versiones y «Cuándo responde». Revisar, guardar, activar y descargar comparten
  el código con el contexto general (`src/panel/routes/ai.ts`). Al pasar un número: `carryFlowAi` y
  `adoptGeneralAiContext` (`src/db/repos/ai-contexts.ts`). Tests en `test/panel/ia-flujo.test.ts`,
  `test/unit/flujos-cuenta.test.ts` y e2e «IA de un flujo».

### Paso 5 — Administrador ✅ (2026-12-05)
- «Cuentas»: casilla «Puede usar IA» por cuenta y gasto de IA de los últimos 30 días.
- `panel:usuario` acepta `--sin-ia`. `panel:demo` muestra una cuenta con IA y contexto por flujo, y otra
  sin contexto, con la IA simulada (`FakeReplyWriter`).
- Hecho así: cada cuenta muestra «IA: US$ x en 30 días» (o «Sin IA») junto a sus números, y en «Cambiar»
  la sección «IA» con «Puede usar IA», el número de usos y el gasto (`POST /cuentas/:id/ia`, auditoría
  `ia_permiso`). El gasto suma `ai_calls` de los números que hoy son de la cuenta, también los eliminados
  (`aiCostForOwnerSince`): si un número cambió de cuenta, su gasto anterior pasa con él. Al aprobar una
  solicitud, «Puede usar IA» viene marcada. `panel:usuario`: `--sin-ia` al crear o en una cuenta que ya
  existe, y `--con-ia` para devolver el permiso. `panel:demo`: la cuenta demo tiene contexto general,
  contexto propio en el flujo de costura, el momento «Terminado» apagado y gasto inventado; Vale no tiene
  contexto. Tests en `test/panel/cuentas-ia.test.ts` y e2e «Cuentas: gasto de IA y permiso para usarla».

### Paso 6 — Sacar los textos de costura del código ✅ (2026-12-05; `ai:eval` aprobado el 2026-12-06)
- Cambiar «Anto y Leo» y «libros de regalo» de `REPLY_RULES`, la descripción del negocio en las
  intenciones y las frases «Quiero coser» / «¿Te lo mando?» de la «situación» por textos que salgan de
  la cuenta y del flujo (su nombre, su frase de inicio y su pregunta). Para costura el resultado sería
  casi igual, pero cambia lo que lee la IA: requiere que corras `npm run ai:eval` (gasta centavos) antes
  de usarlo en ventas. Mientras no se haga, otras cuentas verán estas menciones a costura en las instrucciones.
- Hecho así:
  - `REPLY_RULES`: «los libros de regalo» → «lo que se entrega al pagar (regalos, material o productos)»;
    «Anto y Leo leen los mensajes» → «las personas del negocio leen los mensajes»; «"sí" a "¿Te lo
    mando?"» → «"sí" a la pregunta del flujo». Los nombres del negocio quedan solo en su contexto (el de
    costura ya dice «Somos Anto y Leo»).
  - Intenciones: «un emprendimiento chileno que le entrega material o productos y le pide un pago o
    aporte por transferencia»; el ejemplo de los moldes pasa a «¿el material viene en PDF?».
  - «Situación» (`src/flows/situation.ts`, `describeSituation`): sin flujo cita la primera frase de
    inicio de cada flujo del número (para costura queda igual: «no ha escrito "Quiero coser"»);
    esperando respuesta cita la última línea del último texto que envió el flujo antes de la espera
    (para costura: «¿Te lo mando? 👇»); «pagado», «más adelante» y «no le interesa» quedan en palabras
    generales. Tests en `test/unit/situacion-ia.test.ts` (también revisa que las instrucciones fijas no
    nombren a ningún negocio).
  - `npm run ai:eval` con la API real (2026-12-06): intenciones 39/39, fechas 15/15, respuestas 11/11 y
    comprobantes 3/3 (antes: respuestas 10/11). Los casos de `eval/casos.json` no cambiaron: sus
    «situaciones» son las mismas que arma el motor para costura.

## Fuera de este plan
- Tope de gasto mensual por cuenta (se puede agregar después con lo que ya guarda `ai_calls`).
- ~~Botón «Probar una pregunta» en el editor~~: hecho después como página «Probar la IA» (`/c/:conn/ia/probar`, ver `SPEC.md`).
- Clave de API propia por cuenta.

## Reglas que se mantienen
- Tests solo con `FakeClaudeClient`; nunca contra la API real.
- Migraciones solo al final de `src/db/migrations.ts`.
- No cambiar textos de `docs/flujo-costura.md` ni `prompts/costura.md` sin pedirlo.
- Panel: plantilla `html`, acceso en cada ruta, `_csrf` en todo POST, sin estilos ni scripts en línea.
- No pedir pruebas con WhatsApp real: tests, `npm run simular` y `panel:demo`.
- Pasos para la dueña: numerados, un comando por bloque, `git restore package-lock.json` antes de `git pull`.
