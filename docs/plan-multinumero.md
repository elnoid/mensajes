# Plan: cuentas con varios números y flujos de la cuenta (iteración 5d)

Decisión aprobada por la dueña el 2026-12-03 (opción 2): **cada cuenta del panel es dueña de sus
números de WhatsApp (máximo 5, configurable) y de sus flujos; cada flujo elige en qué números de la
cuenta funciona.** Reemplaza el modelo actual en que la dueña asigna conexiones a cada cuenta.

## Estado actual (antes del cambio)

- `connections` = un número de WhatsApp. Casi todo cuelga de `connection_id`: contactos, mensajes,
  `flows` (versionados, `UNIQUE (connection_id, name, version)`), `flow_runs`, jobs, pagos, etc.
- Configuración local por número, fuera de git: `data/conexiones/<id>/config.json`
  (`{"flujos": [...], "silencio": ...}`), variables `data/conexiones/<id>/<variable>.txt`
  (p. ej. `banco.txt`) y media en `data/media/<id>/`. Flujos de archivo en `flows/<nombre>.json`.
- Los números se crean desde la terminal (`npm run dev -- --connection <id>`, `conexion:preparar`).
- Panel: `panel_users.all_connections = 1` es la dueña (ve todo, aprueba cuentas); las demás cuentas
  ven las conexiones de `user_connections`, que elige la dueña al aprobar (`/cuentas`).
- Rama aparte sin fusionar: `claude/etiquetas-whatsapp` (etiquetas de WhatsApp Business); al
  fusionarla habrá conflictos en el panel.

## Modelo nuevo

- **Administradora** (hoy `all_connections = 1`): ve todas las cuentas y números, aprueba solicitudes,
  cambia el tope de números de cada cuenta. En la interfaz se llama "Administradora", no "Todas las conexiones".
- **Cuenta normal**: ve y maneja solo sus números y sus flujos. Al aprobarla ya no se eligen conexiones.
- **Número** (`connections`): tiene dueña (`owner_id`). Sin dueña = solo la administradora lo ve
  (así quedan los números creados por terminal hasta asignarlos).
- **Flujo**: es de la cuenta. Tiene una lista de números donde funciona ("Dónde funciona"). Un mismo
  número puede tener varios flujos, pero dos flujos **encendidos** en el mismo número no pueden
  compartir una frase de inicio (el panel lo impide y lo explica).
- **Datos de banco y archivos**: pasan a ser de la cuenta/flujo, no del número (subir un audio una vez
  sirve para todos sus números). Las conversaciones, pagos y embudo siguen guardando en qué número pasó cada cosa.

## Pasos (cada uno con tests, `npm run check`, `npm run e2e` y revisión en `panel:demo`)

### Paso 1 — Cuentas dueñas de sus números + rol administradora ✅ (2026-12-03)
- Migración nueva al final de `src/db/migrations.ts` (nunca editar las publicadas):
  `connections.owner_id INTEGER REFERENCES panel_users(id)` y `panel_users.max_connections INTEGER NOT NULL DEFAULT 5`.
  Pasar lo de `user_connections` a `owner_id` cuando haya una sola cuenta normal por número; el resto queda sin dueña.
- Acceso: administradora → todo; cuenta normal → números con `owner_id` = su id. Toda ruta `/c/:conn`
  sigue revisando acceso (reemplazar `userConnectionIds`/`canAccess` por la regla nueva).
- `/cuentas`: aprobar sin elegir conexiones; por cuenta mostrar sus números ("2 de 5"), cambiar tope,
  hacer/quitar administradora, asignar un número sin dueña a una cuenta, quitar acceso.
- Inicio (`/`): la cuenta ve sus números; la administradora los ve agrupados por cuenta.
- `panel:usuario`: `--admin` reemplaza `--todas`; `--numeros a,b` asigna dueña. Actualizar `CLAUDE.md` y `SPEC.md`.
- `panel:demo`: dueña demo administradora + una cuenta normal con su número, para ver ambos lados.

### Paso 2 — "Agregar número" desde el panel ✅ (2026-12-03)
- Botón en el inicio: nombre del número → crea la conexión (id a partir del nombre), con dueña = la cuenta,
  respeta el tope y crea su configuración local por defecto (sin pedir terminal).
- El gestor de conexiones (`src/connections/manager.ts`) debe poder iniciar y detener números en marcha,
  sin reiniciar el proceso. El QR se muestra en el resumen del número (ya existe la vista de QR).
- Desvincular / eliminar número con confirmación (cierra la sesión de WhatsApp; los datos quedan para el historial).
- Demo: el adaptador falso simula el QR y un botón "Simular escaneo" (solo en demo).
- Nunca probar con el teléfono real: solo adaptador falso, tests y `panel:demo`.

### Paso 3 — Flujos de la cuenta con "Dónde funciona" ✅ (2026-12-04)
- Migración: flujos con dueña (cuenta) y tabla de destinos (flujo ↔ número). `flow_runs` y eventos siguen
  con `connection_id` (dónde ocurrió la conversación). Migrar `costura` sin perder versiones ni historial.
- Editor: sección "Dónde funciona" con casillas de los números de la cuenta; un flujo nuevo parte marcado
  en el número desde donde se creó. Validar frases de inicio repetidas entre flujos encendidos del mismo número.
- Banco y media por cuenta (p. ej. `data/cuentas/<id>/…`); el lector de comprobantes usa el banco del flujo.
  Cambia la regla de `CLAUDE.md` sobre `banco.txt` (actualizarla en el mismo commit). Sigue fuera de git.
- Lista de flujos de la cuenta; Chats, Resumen y Embudo con selector "Todos mis números" / un número.
- Motor (`src/flows/engine.ts`): al llegar un mensaje a un número, considerar solo los flujos de su dueña
  marcados para ese número.

## Reglas que se mantienen
- Respuestas y documentación en español; la dueña no es técnica (Windows, PowerShell, `npm.cmd`): pasos
  numerados, un comando por bloque, y antes de `git pull` correr `git restore package-lock.json`.
- No pedir pruebas con WhatsApp real (su teléfono tiene campañas activas): tests, `npm run simular` y `panel:demo`.
- No cambiar textos de `docs/flujo-costura.md` ni `prompts/costura.md` sin pedírselo.
- Reglas del panel en `CLAUDE.md` (plantilla `html`, acceso en cada ruta, `_csrf`, sin estilos/scripts en línea).
