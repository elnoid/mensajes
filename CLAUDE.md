# CLAUDE.md

Plataforma personal de WhatsApp (Baileys + TypeScript + SQLite + Claude). Decisiones completas en `SPEC.md`.

## Comandos
- `npm install` — dependencias
- `npm run dev -- --connection <id>` — arranca una conexión (QR en terminal)
- `npm run check` — lint + typecheck + tests (debe pasar antes de cada commit)
- `npm test` — tests (vitest)
- `npm run lint` / `npm run typecheck`

## Reglas
- Responder y documentar en español.
- Toda tabla, función y dato lleva `connection_id`.
- WhatsApp solo a través de `src/whatsapp/adapter.ts`; tests con el adaptador falso, nunca con un número real.
- Flujos como datos (JSON validado), nunca en el código.
- Estado y seguimientos en la base de datos, nunca solo en memoria.
- Nunca commitear `.env`, `data/`, `auth_state/` ni bases de datos.
- Desarrollo solo con el número de prueba; el número de ventas se conecta solo en el servidor.
- Iteraciones cortas, cada una con su comando de verificación (ver `SPEC.md`).
- Fijar versiones exactas de dependencias (`save-exact`).
