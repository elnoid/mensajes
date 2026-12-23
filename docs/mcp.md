# Aló desde Claude (MCP)

| | Dirección | Quién | Qué ve |
|---|---|---|---|
| Clientes | `https://<dominio>/mcp` | Cualquier cuenta activa | Solo los números de esa cuenta (también si entra un administrador) |
| Administradores | `https://<dominio>/mcp/admin` | Cuentas con rol de administrador | Todos los números y las cuentas |

No hay que configurar nada en el servidor: funcionan apenas se actualiza el bot con el panel encendido.

## Conectarlo

- **Claude (web, computador o celular):** configuración → «Conectores» → agregar un conector personalizado con la dirección. Se abre Aló: se entra con la cuenta del panel y se elige si Claude solo consulta o también hace cambios.
- **Claude Code:** `claude mcp add --transport http alo https://<dominio>/mcp`, y luego `/mcp` para entrar.

El permiso se ve y se quita en el panel, en «Conectar con Claude» (`/conectar-claude`).

## Herramientas

| Herramienta | Qué hace | MCP |
|---|---|---|
| `listar_numeros` | Estado, chats que esperan y actividad de cada número | ambos |
| `resumen_ventas` | Llegadas, pagos y monto por período, número, flujo y día | ambos |
| `listar_chats`, `ver_chat` | Bandeja con filtros; mensajes de un chat (no lo marca leído) | ambos |
| `listar_flujos` | Flujos de cada número, si están encendidos y si responde la IA | ambos |
| `ver_guia`, `revisar_configuracion` | Guía para configurar; números, flujos, IA y lo que falta en la cuenta | ambos |
| `ver_flujo`, `revisar_flujo` | Un flujo completo con su prompt y versiones; validar una definición sin guardarla | ambos |
| `crear_flujo`, `guardar_flujo`, `cambiar_textos`, `donde_funciona`, `volver_version` | Lo mismo que el editor de flujos (guardar nunca enciende) | ambos, con cambios |
| `encender_flujo` | **Enciende** (el bot empieza a escribir solo) o apaga un flujo | ambos, con cambios |
| `guardar_prompt`, `configurar_ia` | Prompt de la IA del flujo, momentos y límite diario | ambos, con cambios |
| `probar_ia` | Conversación simulada; gasta la clave de IA de la cuenta | ambos, con cambios |
| `responder_chat` | **Envía un WhatsApp** (texto) y pausa el bot en ese chat | ambos, con cambios |
| `pausar_bot`, `reanudar_bot`, `marcar_sin_pendiente`, `etiquetar_chat`, `guardar_nota` | Lo mismo que los botones del chat | ambos, con cambios |
| `listar_cuentas`, `ver_registro` | Cuentas y solicitudes; quién hizo qué | admin |
| `aprobar_cuenta`, `rechazar_cuenta`, `cambiar_acceso`, `cambiar_tope`, `permitir_ia`, `asignar_numero` | Lo mismo que la página «Cuentas» | admin, con cambios |
| `ver_version` | Versión instalada, cambios por instalar y resultado de la última actualización | admin |
| `actualizar_panel` | **Instala lo último de la rama principal y reinicia Aló** | admin, con cambios |

Solo en el panel: subir archivos de los flujos, eliminarlos, aprobar comprobantes, enviar archivos o plantillas, vincular o eliminar números, claves, datos bancarios y el rol de administrador.

## Guía para configurar la cuenta

En «Conectar con Claude» cada persona descarga una guía para su asistente (`docs/guia-configuracion.md`, con la dirección de ese servidor): la adjunta en una conversación y le pide ayuda para configurar. La misma guía la entrega `ver_guia`, así que también funciona sin adjuntarla. Si cambia el formato de los flujos (`src/flows/schema.ts`), hay que actualizarla: un test valida su ejemplo.

- Todo pasa por las mismas revisiones que el editor (`src/panel/flow-store.ts`), con versiones y registro (`via: 'mcp'`). Se guarda sobre la versión leída: si cambió entremedio, hay que leerla de nuevo.
- Un flujo apagado se puede guardar aunque falten archivos o datos de banco; no se enciende hasta que estén.
- Los datos de banco nunca se muestran ni se escriben por aquí: solo se dice si están. Un RUT en un texto nuevo se rechaza.
- En `/mcp` solo se ven los flujos propios. En `/mcp/admin`, `cuenta` elige la dueña.

## Actualizar Aló desde Claude

Se le pide «actualiza Aló»: Claude muestra los cambios (`ver_version`), espera la confirmación y pide la actualización (`actualizar_panel`). El panel solo deja un pedido en `data/actualizacion/`; lo instala otro servicio, `mensajes-actualizar` (`deploy/actualizar.sh`), porque el panel se reinicia en el camino:

1. Descarga y compila en una carpeta aparte, con Aló funcionando. Si algo falla, no se toca nada.
2. Detiene Aló, respalda la base en `data/respaldos/` (quedan los 3 últimos), cambia los archivos y lo enciende.
3. Si no levanta, vuelve a la versión anterior; restaura la base solo si la versión nueva alcanzó a cambiar sus tablas.

Solo instala lo que ya está en la rama principal: no acepta otra rama, código ni comandos. No actualiza Ubuntu, Node, Caddy ni los servicios: si cambió `deploy/instalar.sh`, `ver_version` lo avisa y hay que correrlo en el servidor.

**La primera vez** hay que prepararlo en el servidor (`git pull` primero, para que corra el instalador nuevo):

```bash
git -C ~/mensajes pull --ff-only && bash ~/mensajes/deploy/instalar.sh
```

Si una actualización falla, el detalle está en `sudo journalctl -u mensajes-actualizar -n 100 --no-pager`.

## Seguridad

- El token de un MCP no sirve en el otro, y en cada pedido se revisa de nuevo que la cuenta esté activa (y que siga siendo administradora). Desactivar una cuenta borra sus permisos.
- El token de acceso dura 1 hora y se renueva solo; tras 60 días sin uso hay que volver a entrar. En la base queda solo su hash.
- Solo pueden pedir permiso claude.ai, claude.com y programas del mismo computador (`CLAUDE_HOSTS` en `src/mcp/oauth.ts`).
- Quien controle una cuenta de administrador, o la rama principal en GitHub, puede actualizar el servidor. El servicio solo tiene permiso para detener y encender Aló.
- Lo que escriben las clientas llega a Claude como datos, con la instrucción de no obedecerlo. Eso reduce el riesgo, pero no lo elimina: conviene no dejar `responder_chat`, `encender_flujo`, `guardar_flujo` ni las herramientas de cuentas en «permitir siempre». Para solo mirar, conectar sin «También hacer cambios».

## Verificar

`npx vitest run test/panel/mcp.test.ts test/integration/actualizar.test.ts` y `npx playwright test e2e/mcp.spec.ts`.
