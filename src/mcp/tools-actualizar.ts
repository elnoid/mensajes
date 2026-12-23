import { z } from 'zod';
import { fmtDateTime } from '../panel/html.js';
import { UpdateProblem, type Updater } from '../updates/types.js';
import { type McpToolkit, ToolProblem } from './context.js';

const MAX_CHANGES = 40;

/** Pasa los problemas de la actualización tal cual; los demás quedan en el registro del servidor. */
async function explain<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw err instanceof UpdateProblem ? new ToolProblem(err.message) : err;
  }
}

/** Actualizar Aló en el servidor: solo a lo último de la rama principal, nunca otro código ni comandos. */
export function updateTools(kit: McpToolkit, updater: Updater): void {
  kit.tool(
    'ver_version',
    {
      title: 'Ver la versión de Aló',
      description: 'Qué versión de Aló corre en el servidor, qué cambios hay por instalar y cómo va o terminó la última actualización.',
      input: z.object({}),
      effect: 'leer',
    },
    async () => {
      const last = updater.lastRun();
      const info = await explain(updater.check());
      const pending = info.latest.sha !== info.current.sha;
      return {
        instalada: { version: info.current.sha, del: fmtDateTime(info.current.at) },
        ...(pending
          ? {
              por_instalar: {
                version: info.latest.sha,
                del: fmtDateTime(info.latest.at),
                cambios: info.changes.slice(0, MAX_CHANGES),
                total_de_cambios: info.changes.length,
                ...(info.canUpdate ? {} : { problema: 'La rama principal no continúa la versión instalada: hay que revisarlo en el servidor.' }),
                ...(info.installerChanged ? { aviso: 'También cambió el instalador: después hay que correr deploy/instalar.sh en el servidor.' } : {}),
              },
            }
          : { al_dia: true }),
        ultima_actualizacion: last && {
          estado: last.estado,
          detalle: last.detalle,
          version: last.a,
          pedida_por: last.por,
          empezo: last.inicio && fmtDateTime(last.inicio),
          termino: last.fin && fmtDateTime(last.fin),
        },
      };
    },
  );

  kit.tool(
    'actualizar_panel',
    {
      title: 'Actualizar Aló en el servidor',
      description:
        'Instala la última versión de la rama principal y reinicia Aló: corta el panel y WhatsApp de todas las cuentas por un momento. Antes, muestra los cambios de ver_version y espera la confirmación de la persona. Tarda varios minutos; el resultado se ve con ver_version.',
      input: z.object({
        version: z
          .string()
          .regex(/^[0-9a-f]{40}$/)
          .describe('La versión por instalar, completa, como la da ver_version.'),
      }),
      effect: 'delicado',
    },
    async (a) => {
      const r = await explain(updater.request(a.version, kit.user.username));
      kit.log('actualizar_panel', { de: r.from, a: r.to });
      return 'Actualización pedida. Compila con Aló funcionando y al final lo reinicia; en ese momento esta conexión puede fallar un rato. Mira el resultado con ver_version en unos minutos.';
    },
  );
}
