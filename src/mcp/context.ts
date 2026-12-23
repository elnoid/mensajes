import type { McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { DB } from '../db/database.js';
import type { McpKind } from '../db/repos/mcp.js';
import { logPanelAction } from '../db/repos/panel-auth.js';
import { type PanelUserRow, userConnectionIds } from '../db/repos/panel-users.js';
import type { PanelOptions } from '../panel/types.js';

/** Un problema que se le explica a Claude (y a la persona) tal cual. */
export class ToolProblem extends Error {}

type Shape = z.ZodRawShape;
type ToolDef<S extends Shape> = {
  title: string;
  description: string;
  input: z.ZodObject<S>;
  /**
   * `leer`: solo consulta. `cambiar`: cambia algo del panel que se puede deshacer. `delicado`: le llega a
   * otra persona o corta un acceso. Las dos últimas solo existen si la cuenta autorizó hacer cambios.
   */
  effect: 'leer' | 'cambiar' | 'delicado';
  /** Sale de Aló (WhatsApp). */
  external?: boolean;
};

/** Lo que comparten las herramientas: quién las usa, qué números ve y qué puede hacer. */
export class McpToolkit {
  constructor(
    private readonly server: McpServer,
    readonly opts: PanelOptions,
    readonly user: PanelUserRow,
    readonly kind: McpKind,
    readonly canWrite: boolean,
  ) {}

  get db(): DB {
    return this.opts.db;
  }

  now(): Date {
    return this.opts.clock.now();
  }

  /** Números que alcanza: en el MCP de clientes, solo los propios, aunque quien lo use sea administrador. */
  numbers(): string[] {
    return userConnectionIds(this.db, this.kind === 'admin' ? this.user : { id: this.user.id, is_admin: 0 });
  }

  log(action: string, detail?: Record<string, unknown>, connectionId?: string): void {
    logPanelAction(this.db, { userId: this.user.id, connectionId: connectionId ?? null, action, detail: { ...detail, via: 'mcp' }, at: this.now() });
  }

  tool<S extends Shape>(name: string, def: ToolDef<S>, run: (args: z.output<z.ZodObject<S>>) => unknown): void {
    if (def.effect !== 'leer' && !this.canWrite) return;
    this.server.registerTool(
      name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.input as z.ZodObject,
        annotations: {
          title: def.title,
          readOnlyHint: def.effect === 'leer',
          destructiveHint: def.effect === 'delicado',
          openWorldHint: def.external ?? false,
        },
      },
      async (args: unknown) => {
        try {
          const result = await run(args as z.output<z.ZodObject<S>>);
          return { content: [{ type: 'text' as const, text: typeof result === 'string' ? result : JSON.stringify(result) }] };
        } catch (err) {
          if (!(err instanceof ToolProblem)) this.opts.log.error({ err, tool: name }, 'error en una herramienta del MCP');
          const text = err instanceof ToolProblem ? err.message : 'Ocurrió un error inesperado. Quedó registrado en el servidor.';
          return { isError: true, content: [{ type: 'text' as const, text }] };
        }
      },
    );
  }
}
