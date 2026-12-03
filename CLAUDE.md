# CLAUDE.md

Plataforma personal de WhatsApp (Baileys + TypeScript + SQLite + Claude). Decisiones completas en `SPEC.md`.

## Comandos
- `npm install` — dependencias
- `npm run dev` — arranca todas las conexiones habilitadas (crea `prueba` si no hay ninguna)
- `npm run dev -- --connection <id>` — arranca solo esa conexión (la crea si no existe)
- `npm run db:resumen` — estado, contactos, flujos y últimos mensajes por conexión
- `npm run conexion:preparar -- --connection <id> [--ia]` — crea la configuración local (`data/conexiones/<id>/`), lista los archivos de media que faltan y, con `--ia`, activa la IA
- `npm run ai:eval` — evalúa la IA contra la API real (requiere `ANTHROPIC_API_KEY`; gasta centavos)
- `npm run simular [-- --caso c] [-- --sin-ia]` — corre el bot real sobre un WhatsApp simulado con tiempo acelerado e imprime las conversaciones (no conecta teléfonos ni toca `data/app.db`)
- En Windows/PowerShell usar `npm.cmd` en vez de `npm`
- `npm run check` — lint + typecheck + tests (debe pasar antes de cada commit)
- `npm test` — tests (vitest)
- `npm run lint` / `npm run typecheck`

## Reglas
- Responder y documentar en español.
- Toda tabla, función y dato lleva `connection_id`.
- WhatsApp solo a través de `src/whatsapp/adapter.ts`; tests con el adaptador falso, nunca con un número real.
- Flujos como datos (`flows/*.json` validado con zod), nunca en el código. Textos exactos de `docs/flujo-costura.md`.
- Datos bancarios solo en `data/conexiones/<id>/banco.txt`, nunca en git.
- IA solo a través de `src/ai/` (interfaces en `types.ts`); tests con `FakeClaudeClient`, nunca contra la API real. Modelo: `claude-haiku-5-5`.
- Estado y seguimientos en la base de datos, nunca solo en memoria.
- Nunca commitear `.env`, `data/`, `auth_state/` ni bases de datos.
- Desarrollo solo con el número de prueba; el número de ventas se conecta solo en el servidor.
- Iteraciones cortas, cada una con su comando de verificación (ver `SPEC.md`).
- Migraciones solo agregando al final de `src/db/migrations.ts`; nunca editar una publicada.
- Fijar versiones exactas de dependencias (`save-exact`).
