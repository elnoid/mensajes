import { z } from 'zod';
import { transferNumber } from '../connections/ownership.js';
import { aiCostForOwnerSince } from '../db/repos/ai-calls.js';
import { setPanelUserAiAllowed } from '../db/repos/ai-settings.js';
import { type ConnectionRow, getConnection, listActiveConnections } from '../db/repos/connections.js';
import { listRecentAudit } from '../db/repos/panel-auth.js';
import {
  approvePanelUser,
  findPanelUser,
  listPanelUsers,
  MAX_CONNECTIONS_LIMIT,
  type PanelUserRow,
  rejectPanelUser,
  setMaxConnections,
  setPanelUserStatus,
} from '../db/repos/panel-users.js';
import { fmtDateTime } from '../panel/html.js';
import { type McpToolkit, ToolProblem } from './context.js';

const usuario = z.string().max(64).describe('Usuario de la cuenta, como lo da listar_cuentas.');
const soloUsuario = z.object({ usuario });
const STATUS: Record<PanelUserRow['status'], string> = { pending: 'solicitud pendiente', active: 'activa', disabled: 'sin acceso' };

/**
 * Herramientas de administración (página «Cuentas» del panel). Dar o quitar el rol de administrador se
 * hace solo en el panel.
 */
export function adminTools(kit: McpToolkit): void {
  const { db } = kit;

  const account = (username: string): PanelUserRow => {
    const u = findPanelUser(db, username.trim().toLowerCase().replace(/^@/, ''));
    if (!u) throw new ToolProblem(`No existe la cuenta «${username}». Usa listar_cuentas para ver las que hay.`);
    return u;
  };
  const approved = (username: string): PanelUserRow => {
    const u = account(username);
    if (u.status === 'pending') throw new ToolProblem(`La cuenta «${u.username}» todavía es una solicitud: apruébala primero.`);
    return u;
  };
  const pending = (username: string): PanelUserRow => {
    const u = account(username);
    if (u.status !== 'pending') throw new ToolProblem(`La cuenta «${u.username}» no es una solicitud pendiente.`);
    return u;
  };
  const other = (username: string): PanelUserRow => {
    const u = approved(username);
    if (u.id === kit.user.id) throw new ToolProblem('No puedes cambiar el acceso de tu propia cuenta.');
    return u;
  };
  const number = (id: string): ConnectionRow => {
    const c = getConnection(db, id);
    if (!c || c.archived_at) throw new ToolProblem(`No existe el número «${id}». Usa listar_numeros.`);
    return c;
  };

  kit.tool(
    'listar_cuentas',
    {
      title: 'Ver cuentas',
      description: 'Cuentas del panel y solicitudes pendientes: números y tope, rol, permiso y gasto de IA, último ingreso.',
      input: z.object({}),
      effect: 'leer',
    },
    () => {
      const conns = listActiveConnections(db);
      const since = new Date(kit.now().getTime() - 30 * 86_400_000);
      return {
        cuentas: listPanelUsers(db).map((u) => {
          const base = { usuario: u.username, nombre: u.name, estado: STATUS[u.status], creada: fmtDateTime(u.created_at) };
          if (u.status === 'pending') return { ...base, nota_de_la_solicitud: u.request_note };
          const ai = aiCostForOwnerSince(db, u.id, since);
          return {
            ...base,
            administrador: u.is_admin === 1,
            numeros: conns.filter((c) => c.owner_id === u.id).map((c) => c.id),
            tope_de_numeros: u.max_connections,
            ia_permitida: u.ai_allowed === 1,
            ia_30_dias: { usos: ai.calls, costo_usd: Number(ai.costUsd.toFixed(4)) },
            ultimo_ingreso: u.last_login_at ? fmtDateTime(u.last_login_at) : null,
          };
        }),
        numeros_sin_duena: conns.filter((c) => c.owner_id === null).map((c) => c.id),
      };
    },
  );

  kit.tool(
    'ver_registro',
    {
      title: 'Ver el registro de acciones',
      description: 'Quién hizo qué en el panel y por el MCP, de lo más nuevo a lo más antiguo.',
      input: z.object({ usuario: usuario.optional(), limite: z.number().int().min(1).max(200).default(50) }),
      effect: 'leer',
    },
    (a) =>
      listRecentAudit(db, a.limite, a.usuario ? account(a.usuario).username : undefined).map((r) => ({
        el: fmtDateTime(r.created_at),
        usuario: r.username,
        accion: r.action,
        ...(r.connection_id ? { numero: r.connection_id } : {}),
        ...(r.detail_json ? { detalle: JSON.parse(r.detail_json) as unknown } : {}),
      })),
  );

  kit.tool(
    'aprobar_cuenta',
    {
      title: 'Aprobar una solicitud',
      description: 'Aprueba una solicitud de cuenta: esa persona ya puede entrar al panel.',
      input: soloUsuario.extend({ permitir_ia: z.boolean().describe('Si la cuenta puede usar la IA en sus números. Pregúntalo si no te lo dijeron.') }),
      effect: 'delicado',
    },
    (a) => {
      const u = pending(a.usuario);
      db.transaction(() => {
        approvePanelUser(db, u.id, kit.user.id, kit.now());
        setPanelUserAiAllowed(db, u.id, a.permitir_ia);
      })();
      kit.log('aprobar_cuenta', { usuario: u.username, ia: a.permitir_ia });
      return `Cuenta «${u.username}» aprobada, ${a.permitir_ia ? 'con' : 'sin'} permiso para usar la IA.`;
    },
  );

  kit.tool(
    'rechazar_cuenta',
    { title: 'Rechazar una solicitud', description: 'Rechaza y borra una solicitud pendiente. No se puede deshacer: tendría que pedirla de nuevo.', input: soloUsuario, effect: 'delicado' },
    (a) => {
      const u = pending(a.usuario);
      rejectPanelUser(db, u.id);
      kit.log('rechazar_cuenta', { usuario: u.username });
      return `Solicitud de «${u.username}» rechazada.`;
    },
  );

  kit.tool(
    'cambiar_acceso',
    {
      title: 'Quitar o devolver el acceso',
      description: 'Quita o devuelve el acceso de una cuenta al panel. Al quitarlo se cierran sus sesiones y se desconecta su Claude; sus números siguen funcionando.',
      input: soloUsuario.extend({ acceso: z.boolean().describe('true: puede entrar; false: no puede.') }),
      effect: 'delicado',
    },
    (a) => {
      const u = other(a.usuario);
      setPanelUserStatus(db, u.id, a.acceso ? 'active' : 'disabled');
      kit.log(a.acceso ? 'activar_cuenta' : 'desactivar_cuenta', { usuario: u.username });
      return `La cuenta «${u.username}» ${a.acceso ? 'puede entrar' : 'ya no puede entrar'}.`;
    },
  );

  kit.tool(
    'cambiar_tope',
    {
      title: 'Cambiar el tope de números',
      description: 'Cuántos números de WhatsApp puede tener una cuenta.',
      input: soloUsuario.extend({ tope: z.number().int().min(0).max(MAX_CONNECTIONS_LIMIT) }),
      effect: 'cambiar',
    },
    (a) => {
      const u = approved(a.usuario);
      const r = setMaxConnections(db, u.id, a.tope);
      if (!r.ok) throw new ToolProblem(`«${u.username}» ya tiene ${r.owned} números: el tope no puede ser menor.`);
      kit.log('cambiar_tope', { usuario: u.username, tope: a.tope });
      return `Tope de «${u.username}»: ${a.tope} (antes, ${u.max_connections}).`;
    },
  );

  kit.tool(
    'permitir_ia',
    {
      title: 'Dar o quitar el permiso de IA',
      description: 'Dice si una cuenta puede usar la IA. Sin permiso, la IA deja de responder en sus números; los flujos siguen.',
      input: soloUsuario.extend({ permitir: z.boolean() }),
      effect: 'delicado',
    },
    (a) => {
      const u = approved(a.usuario);
      setPanelUserAiAllowed(db, u.id, a.permitir);
      kit.log('ia_permiso', { usuario: u.username, permitir: a.permitir });
      return `«${u.username}» ${a.permitir ? 'puede' : 'ya no puede'} usar la IA.`;
    },
  );

  kit.tool(
    'asignar_numero',
    {
      title: 'Asignar un número a una cuenta',
      description: 'Pasa un número a una cuenta, o lo deja sin dueña. La dueña anterior deja de verlo, con sus chats; los flujos del número lo acompañan.',
      input: z.object({
        numero: z.string().max(32).describe('Id del número, como lo da listar_numeros.'),
        usuario: z.string().max(64).nullable().describe('Usuario de la cuenta que lo recibe; null lo deja sin dueña.'),
      }),
      effect: 'delicado',
    },
    (a) => {
      const c = number(a.numero);
      const to = a.usuario === null ? null : approved(a.usuario);
      if (to && to.status !== 'active') throw new ToolProblem(`La cuenta «${to.username}» no tiene acceso al panel: devuélveselo primero.`);
      if (c.owner_id === (to?.id ?? null)) return 'No hubo cambios: el número ya estaba así.';
      const before = listPanelUsers(db).find((u) => u.id === c.owner_id)?.username ?? null;
      const r = transferNumber(db, kit.opts.dataDir ?? 'data', c.id, to?.id ?? null);
      if (!r.ok) throw new ToolProblem(r.reason === 'tope' ? `«${to!.username}» llegó a su tope de ${r.max} números: súbelo primero.` : 'No se pudo asignar el número.');
      kit.opts.live.ownerChanged(c.id);
      kit.log(to ? 'asignar_numero' : 'quitar_numero', { usuario: to?.username ?? before, ...(to ? { antes: before } : {}) }, c.id);
      return to ? `«${c.name}» ahora es de «${to.username}».` : `«${c.name}» quedó sin dueña.`;
    },
  );
}
