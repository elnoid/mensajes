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

## Verificación de la iteración 1
1. Escanea el QR de la terminal en WhatsApp del número de prueba: *Dispositivos vinculados > Vincular un dispositivo*.
2. Desde otro teléfono envía "hola": debe llegar "eco: hola".
3. Llama al número de prueba: la llamada se corta sola y aparece `llamada rechazada` en el registro.
4. Detén con Ctrl+C y vuelve a ejecutar `npm run dev -- --connection prueba`: reconecta sin pedir QR.

Las credenciales de sesión quedan en `data/auth_state/<connection_id>/` (fuera de git). Para desvincular, borra esa carpeta.
