# mensajes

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
1. `npm run conexion:preparar -- --connection prueba` crea `data/conexiones/prueba/` y `data/media/prueba/`.
2. Escribe los datos de transferencia en `data/conexiones/prueba/banco.txt` (3 líneas).
3. Copia en `data/media/prueba/` los archivos que lista el comando (nombres exactos de `docs/flujo-costura.md`).
4. Repite el paso 1 hasta que diga "✅ La conexión está lista".

## Verificación de la iteración 3
1. `npm run check` en verde.
2. Con `DEV_ESCALA_TIEMPO=60` en `.env`: `npm run dev -- --connection prueba`.
3. Desde otro teléfono escribir "Quiero coser": llega la secuencia completa (texto, nota de voz, imagen, 3 PDF, aporte, datos, urgencia) y el seguimiento ~30 s después.
4. En el chat "Yo": `#pausa`, responder con el número; escribir "Quiero coser" desde el otro teléfono: no responde. `#bot` y el número: vuelve a responder.
5. `npm run db:resumen`: se ven el flujo, sus pasos y etiquetas.

Las credenciales de sesión quedan en `data/auth_state/<connection_id>/` y la base en `data/app.db` (fuera de git).
