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

## Verificación de la iteración 2 (Windows: usar `npm.cmd`)
1. `npm run check` en verde.
2. `npm run dev` y desde otro teléfono enviar "hola": llega "eco: hola".
3. Responder a mano desde el teléfono de prueba, llamar al número y escribir en el chat "Yo".
4. Detener (Ctrl+C), enviar 1 mensaje desde el otro teléfono, volver a arrancar: ese mensaje recibe eco.
5. `npm run db:resumen`: aparecen los mensajes (`contact`, `system`, `human` y la llamada) y nada del chat "Yo".

Las credenciales de sesión quedan en `data/auth_state/<connection_id>/` y la base en `data/app.db` (fuera de git).
