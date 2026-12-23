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
| `responder_chat` | **Envía un WhatsApp** (texto) y pausa el bot en ese chat | ambos, con cambios |
| `pausar_bot`, `reanudar_bot`, `marcar_sin_pendiente`, `etiquetar_chat`, `guardar_nota` | Lo mismo que los botones del chat | ambos, con cambios |
| `listar_cuentas`, `ver_registro` | Cuentas y solicitudes; quién hizo qué | admin |
| `aprobar_cuenta`, `rechazar_cuenta`, `cambiar_acceso`, `cambiar_tope`, `permitir_ia`, `asignar_numero` | Lo mismo que la página «Cuentas» | admin, con cambios |

Solo en el panel: editar flujos y prompts, aprobar comprobantes, enviar archivos o plantillas, vincular o eliminar números, claves, datos bancarios y el rol de administrador.

## Seguridad

- El token de un MCP no sirve en el otro, y en cada pedido se revisa de nuevo que la cuenta esté activa (y que siga siendo administradora). Desactivar una cuenta borra sus permisos.
- El token de acceso dura 1 hora y se renueva solo; tras 60 días sin uso hay que volver a entrar. En la base queda solo su hash.
- Solo pueden pedir permiso claude.ai, claude.com y programas del mismo computador (`CLAUDE_HOSTS` en `src/mcp/oauth.ts`).
- Lo que escriben las clientas llega a Claude como datos, con la instrucción de no obedecerlo. Eso reduce el riesgo, pero no lo elimina: conviene no dejar `responder_chat` ni las herramientas de cuentas en «permitir siempre». Para solo mirar, conectar sin «También hacer cambios».

## Verificar

`npx vitest run test/panel/mcp.test.ts` y `npx playwright test e2e/mcp.spec.ts`.
