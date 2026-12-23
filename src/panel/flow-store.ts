import {
  addFlowTarget,
  type FlowOwner,
  type FlowRow,
  listFlowNames,
  listFlowTargets,
  savePanelFlowVersion,
  setFlowTargets,
} from '../db/repos/flows.js';
import { accountDir, accountMediaDir, checkFlowResources, flowVariables, parseFlowDefinition } from '../flows/loader.js';
import type { FlowDefinition } from '../flows/schema.js';
import { diffFlows, flowSlug, flowWarnings, newFlow } from './flow-editor.js';
import { flowNumbers, triggerConflicts } from './flow-places.js';
import type { PanelOptions } from './types.js';

export type FlowValidation = { problems: string[]; warnings: string[]; definition?: FlowDefinition; json?: string; hash?: string };
export type FlowLog = (action: string, detail: Record<string, unknown>) => void;

/** Revisar y guardar flujos de una cuenta, igual desde el editor del panel que desde el MCP. */
export class FlowStore {
  constructor(private readonly opts: PanelOptions) {}

  private get dataDir(): string {
    return this.opts.dataDir ?? 'data';
  }

  /** Números de la cuenta cuyo config.json lista el flujo: ahí funciona siempre (lo decide el servidor). */
  lockedTargets(owner: FlowOwner, name: string): string[] {
    return flowNumbers(this.opts.db, owner)
      .filter((c) => this.opts.live.setup(c.id)?.flows.some((f) => f.definition.name === name))
      .map((c) => c.id);
  }

  /** Tras un cambio en los flujos de la cuenta, cada número que corre recarga los suyos. */
  reload(owner: FlowOwner): void {
    for (const c of flowNumbers(this.opts.db, owner)) this.opts.live.reloadFlows(c.id);
  }

  /**
   * Valida igual que al arrancar (esquema, nombre, archivos de media y variables de la cuenta) y que
   * sus frases no choquen con otro flujo encendido en los números donde funciona. `variables`: las de la
   * cuenta; null si no se pudieron leer, y «aparte» si los archivos y datos los revisa quien llama.
   */
  validate(owner: FlowOwner, name: string, raw: unknown, base: FlowDefinition, variables: Record<string, string> | null | 'aparte'): FlowValidation {
    const { flow, issues } = parseFlowDefinition(raw);
    if (!flow) return { problems: issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)), warnings: [] };
    const problems: string[] = [];
    const warnings = flowWarnings(base, flow.definition);
    if (flow.definition.name !== name) problems.push(`el "name" debe seguir siendo "${name}"`);
    const dir = accountDir(this.dataDir, owner);
    if (variables === null) {
      warnings.push('Este número no está corriendo: no se pudo revisar que existan los archivos y variables.');
    } else if (variables !== 'aparte') {
      // Apagado se puede guardar a medias (los archivos se suben de a uno); encenderlo exige que esté todo.
      (flow.definition.enabled === false ? warnings : problems).push(
        ...checkFlowResources(flow.definition, {
          variables: flowVariables(dir, variables, name),
          mediaDir: accountMediaDir(this.dataDir, owner),
          configDir: dir,
        }),
      );
    }
    problems.push(...triggerConflicts(this.opts.db, owner, name, flow.definition, listFlowTargets(this.opts.db, owner, name)));
    return { problems, warnings, definition: flow.definition, json: flow.json, hash: flow.hash };
  }

  /** Flujo nuevo, apagado y con solo un saludo, marcado para funcionar en `ids` (números de la cuenta). */
  create(owner: FlowOwner, title: string, trigger: string, ids: string[], userId: number, log: FlowLog): { problems: string[] } | { slug: string } {
    const { db } = this.opts;
    const slug = flowSlug(title);
    const phrase = trigger.trim().toLowerCase();
    const problems: string[] = [];
    if (!slug) problems.push('Escribe un nombre con letras o números.');
    else if (listFlowNames(db, owner).includes(slug)) problems.push('Ya existe un flujo con ese nombre en tu cuenta.');
    if (!phrase) problems.push('Escribe la frase que inicia el flujo.');
    if (problems.length > 0) return { problems };
    const parsed = parseFlowDefinition(newFlow(slug, title, phrase)).flow;
    if (!parsed) return { problems: ['No se pudo crear el flujo.'] };
    db.transaction(() => {
      savePanelFlowVersion(db, owner, slug, parsed.json, parsed.hash, userId);
      for (const id of ids) addFlowTarget(db, owner, slug, id);
    })();
    this.reload(owner);
    log('crear_flujo', { flujo: slug });
    return { slug };
  }

  /** Guarda una versión ya validada, la activa en los bots y la anota en la auditoría (null si no cambió nada). */
  commit(owner: FlowOwner, name: string, base: FlowDefinition, v: FlowValidation, userId: number, log: FlowLog): FlowRow | null {
    const row = savePanelFlowVersion(this.opts.db, owner, name, v.json!, v.hash!, userId);
    if (!row) return null;
    this.reload(owner);
    log('guardar_flujo', { flujo: name, version: row.version, cambios: diffFlows(base, v.definition!).map((d) => d.label) });
    return row;
  }

  /** «Dónde funciona»: solo números vigentes de la cuenta; los que pide config.json quedan siempre. */
  setPlaces(owner: FlowOwner, name: string, def: FlowDefinition, ids: string[], log: FlowLog): { problems: string[]; chosen: string[] } {
    const { db } = this.opts;
    const allowed = new Set(flowNumbers(db, owner).map((c) => c.id));
    const chosen = [...new Set([...ids.filter((id) => allowed.has(id)), ...this.lockedTargets(owner, name)])];
    const problems = triggerConflicts(db, owner, name, def, chosen);
    if (problems.length > 0) return { problems, chosen };
    // Se conservan los números eliminados que ya estaban marcados (no se ven, pero guardan el historial).
    const archived = listFlowTargets(db, owner, name).filter((id) => !allowed.has(id));
    setFlowTargets(db, owner, name, [...chosen, ...archived]);
    this.reload(owner);
    log('donde_flujo', { flujo: name, numeros: chosen });
    return { problems, chosen };
  }
}
