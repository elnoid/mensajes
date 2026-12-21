# Guía: conectar un número por la API oficial de WhatsApp

Para la dueña del panel. Se hace una vez por cuenta de Meta y después una vez por número. Necesitas el
**servidor ya instalado** (el panel con su dirección `https://…`): Meta no puede mandar los mensajes a tu
computador. Lo marcado «(verificar)» puede haber cambiado en Meta; si algo no calza, sigue lo que diga Meta.

## Antes de empezar: qué cambia

- El número **sale de la app de WhatsApp Business del teléfono**: las conversaciones se atienden desde el
  panel («Chats» → abrir un chat → «Enviar»). Usar la app y la API a la vez («coexistencia») exige ser
  Tech Provider o un proveedor (BSP); queda para más adelante.
- Pasadas **24 horas** desde el último mensaje de la clienta, solo se le puede escribir con una
  **plantilla aprobada por Meta** (se paga por envío). Ver «Plantillas» abajo.
- No hay etiquetas de WhatsApp Business ni chat «Yo»: los avisos del bot quedan en «Resumen» del panel.

## 1. En Meta (una sola vez)

1. **business.facebook.com**: crea (o usa) tu portafolio comercial. Si puedes, verifícalo (Configuración →
   Centro de seguridad): sube los límites de envío.
2. **developers.facebook.com** → Mis apps → Crear app → tipo **Empresa** → agrega el producto **WhatsApp**
   y conéctalo a tu portafolio.
3. En business.facebook.com → Configuración → **Usuarios del sistema**: crea uno (rol administrador),
   asígnale la app y tu cuenta de WhatsApp, y **genera un token** sin vencimiento con los permisos
   `whatsapp_business_messaging` y `whatsapp_business_management`. Cópialo: Meta lo muestra una sola vez.
4. En la cuenta de WhatsApp Business agrega un **método de pago** (lo piden las plantillas).

## 2. En el panel: «Conexión con Meta» (una sola vez)

Entra como administradora → **Cuentas** → **Conexión con Meta**. La página muestra los datos y los pasos:

1. En developers.facebook.com → tu app → WhatsApp → **Configuración** → Webhook → Editar: pega la
   **URL de devolución de llamada** y el **token de verificación** que muestra el panel. Al guardar, Meta
   la revisa: en el panel aparece «Meta verificó la dirección del webhook».
2. En «Campos del webhook», suscribe **messages**.
3. En la app → Configuración de la app → **Básica** → «Clave secreta de la app» → Mostrar: pégala en el
   panel (App Secret) y guarda.
4. Deja la app en modo **Activo** (Live) (verificar: en modo de desarrollo Meta no manda los mensajes reales).

## 3. Agregar cada número

1. El número tiene que estar **registrado en la API** (developers.facebook.com → tu app → WhatsApp →
   Configuración de la API → agregar número; Meta lo verifica con un código por SMS o llamada). Si el
   número está en la app de WhatsApp Business, primero hay que eliminar la cuenta en la app (verificar el
   paso exacto con Meta: se pierden los chats del teléfono).
2. En el panel → **Números** → «API oficial de WhatsApp»: nombre, **identificador del número de
   teléfono**, **token** y el **identificador de la cuenta de WhatsApp Business** (con este, el panel
   suscribe tu app a la cuenta para que lleguen los mensajes). El panel prueba los datos con Meta antes de
   guardarlos.
3. Para un número que hoy va por QR: entra al número → «Pasar a la API oficial».
4. Prueba: escribe al número desde otro teléfono. En «Conexión con Meta» debe cambiar «Último aviso
   recibido de Meta» y el mensaje aparece en «Chats».

## Plantillas (para escribir pasadas 24 horas)

1. En business.facebook.com → WhatsApp Manager → **Plantillas de mensajes** → Crear: categoría
   **Utilidad**, idioma (p. ej. Español (CHL) = `es_CL`), el texto y, si quieres, variables `{{1}}`.
   Meta la revisa (minutos a horas).
2. En el panel → Flujos → el flujo → en el seguimiento o recordatorio, «Si pasaron más de 24 h (API
   oficial): plantilla de Meta»: el nombre exacto, el idioma y los valores de `{{1}}`, `{{2}}`…
3. Para escribirle a mano a alguien fuera de las 24 horas: en su chat aparece el cuadro de plantilla.

Si una plantilla falla, el aviso de Meta se ve en «Resumen» («la plantilla no existe con ese nombre e
idioma», «pasaron más de 24 horas»…).
