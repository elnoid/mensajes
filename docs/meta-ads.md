# Meta Ads: «Conectar con Facebook»

El Resumen lee de Meta Ads cuánto se gastó por anuncio y por día (solo lectura, permiso `ads_read`).
Cada cuenta del panel conecta su propia cuenta publicitaria desde **Resumen › Invertiste (Meta) › Conectar Meta Ads**.

Hay dos formas:

- **Conectar con Facebook** (recomendada): la persona pulsa el botón, aprueba en Facebook qué cuentas
  publicitarias compartir y elige una en el panel. Necesita la app de Meta de abajo, una sola vez para todo el panel.
- **Pegar un token**: siempre disponible, también sin la app (en «Conectar pegando un token»).

## Armar la app de Meta (una sola vez, el administrador)

1. En [developers.facebook.com](https://developers.facebook.com) › Mis apps › **Crear app**. Caso de uso «Otro», tipo
   **Negocio**, y asóciala a tu portafolio comercial.
2. Agrega el producto **Inicio de sesión con Facebook para empresas**.
3. En su **Configuración**, en «URI de redireccionamiento de OAuth válidos», agrega la dirección del panel terminada en
   `/meta-ads/retorno`, por ejemplo `https://panel.tudominio.cl/meta-ads/retorno`. Tiene que ser HTTPS
   (en el servidor la pone Caddy); para probar en el computador sirve `http://localhost:3000/meta-ads/retorno`.
4. En **Configuraciones › Crear configuración**:
   - Tipo de token: **token de acceso de usuario del sistema**, vencimiento **Nunca** (así nadie tiene que reconectar).
     Si Meta no ofrece esa opción para tu app, usa «token de acceso de usuario»: dura unos 60 días y después el Resumen
     avisa «Revisar la conexión» y basta pulsar el botón de nuevo.
   - Activos: **Cuentas publicitarias** (como requerido). Con este tipo de token Meta no deja listar las cuentas
     (`me/adaccounts` responde «(#200) Missing Permissions»): el panel lee cuáles se aprobaron con `debug_token`
     (`src/ads/shared-accounts.ts`).
   - Permisos: **ads_read** (nada más: el panel no crea ni cambia anuncios).
   - Copia el **id de la configuración**.
5. En **Configuración de la app › Básica**, copia el **identificador de la app** y la **clave secreta de la app**.
6. En el `.env` del servidor (nunca en git):

   ```
   PANEL_URL=https://panel.tudominio.cl
   META_APP_ID=<identificador de la app>
   META_APP_SECRET=<clave secreta de la app>
   META_CONFIG_ID=<id de la configuración>
   ```

   Reinicia el bot. Si falta alguna de las 4, el bot no arranca y dice cuál falta.

## Dar acceso a cada persona

La app queda en **modo desarrollo**: en ese modo Meta solo deja conectarse a quienes tienen un rol en la app, y no hace
falta la revisión de Meta ni verificar el negocio.

1. En la app › **Roles de la app › Roles › Agregar personas › Evaluador**, escribe el nombre o correo de Facebook de la persona.
2. Ella acepta la invitación en [developers.facebook.com/requests](https://developers.facebook.com/requests)
   (una sola vez; si no tiene cuenta de desarrolladora, Facebook le pide crearla con su misma cuenta).
3. Desde ahí, en su panel pulsa **Conectar con Facebook**.

Para abrirla a cualquier persona habría que pasar la app a modo «En vivo», con política de privacidad, verificación del
negocio y revisión de `ads_read` por Meta. Con un grupo de confianza no hace falta.

## Cuentas en dólares u otra moneda

El gasto se pasa a pesos solo, sin escribir ningún valor (`src/ads/fx.ts`). El de cada día usa el último cierre
disponible ese día, así que los días pasados no cambian cuando se mueve el dólar; sábados, domingos y feriados usan el
del último día hábil.

- Dólar y euro: el **observado del Banco Central de Chile**, leído de `mindicador.cl`. El valor de un día es el promedio de
  las operaciones del día hábil anterior.
- Respaldo y demás monedas: [Exchange Rate API](https://www.exchangerate-api.com) (`open.er-api.com`), una vez al día.
- Los valores quedan en la base (`fx_rates`, migración 17). Si ninguna fuente responde, se usa el último guardado y se
  reintenta a los 10 minutos. Si solo falla el Banco Central, se usa el respaldo y se reintenta a las 3 horas; los días
  anteriores al primer valor guardado usan ese primer valor.

## Aviso de anuncios que pierden

El Resumen avisa si un anuncio gastó más de lo que vendió en los últimos 7 días. Solo cuenta días completos después de
conectar la cuenta de Meta, así que los primeros avisos pueden salir recién a los 3 días. Renovar el token de la misma cuenta
no reinicia esa fecha; cambiar de cuenta publicitaria o desconectarla, sí.

## Qué guarda el panel

- El token queda en `data/cuentas/<cuenta>/meta.json` (permisos 600), nunca en git, en la base ni en los registros.
  El panel solo muestra sus últimos 4 caracteres.
- Mientras la persona elige la cuenta publicitaria, el token espera en `data/cuentas/<cuenta>/meta-pendiente.json`
  (permisos 600) y se borra al conectar, al cancelar o a los 30 minutos.
- La vuelta de Facebook solo se acepta en la misma sesión del panel que pulsó el botón y para un número al que esa
  cuenta tiene acceso.
- Cada persona puede quitar el permiso cuando quiera desde Facebook (Configuración › Integraciones comerciales) o con
  «Desconectar Meta Ads» en el panel, que borra el token del servidor.
