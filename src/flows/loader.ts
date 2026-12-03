import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ConnectionIdSchema } from '../core/config.js';
import { type FlowDefinition, FlowSchema, mediaFiles, renderText, RUNTIME_SAMPLE, textVariables } from './schema.js';

/**
 * Configuración local de una conexión (fuera de git):
 *   data/conexiones/<id>/config.json  → { "flujos": ["costura"], "silencio": "22:00-09:00" }
 *   data/conexiones/<id>/<variable>.txt → valor de {{variable}} (p. ej. banco.txt)
 *   data/media/<id>/                  → archivos que envían los flujos
 */
/** Texto de las plantillas que crea `npm run conexion:preparar`: si sigue ahí, el bot no arranca. */
export const PLACEHOLDER = 'COMPLETAR';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LocalConfigSchema = z.strictObject({
  flujos: z.array(z.string().regex(/^[a-z0-9_]+$/)).default([]),
  silencio: z
    .string()
    .regex(/^\d\d:\d\d-\d\d:\d\d$/, 'usa el formato "22:00-09:00"')
    .refine((s) => s.split('-').every((p) => HHMM.test(p)), 'hora inválida')
    .nullable()
    .optional(),
  /** IA de la conexión: prompt (prompts/<nombre>.md) y límite de respuestas por clienta cada 24 h. */
  ia: z
    .strictObject({
      prompt: z.string().regex(/^[a-z0-9_-]+$/),
      limite_diario: z.number().int().min(1).max(500).default(20),
    })
    .optional(),
});

/** IA activa en una conexión. */
export type ConnectionAi = {
  promptName: string;
  prompt: string;
  dailyLimit: number;
  /** Prompt sin reemplazar las variables, para volver a armarlo si cambia una (p. ej. el banco desde el panel). */
  template?: string;
};

export type LoadedFlow = {
  definition: FlowDefinition;
  /** Definición normalizada (con valores por defecto) que se guarda en la tabla flows. */
  json: string;
  hash: string;
};

export type ConnectionSetup = {
  connectionId: string;
  flows: LoadedFlow[];
  /** undefined: sin config.json (no se toca lo guardado); null: sin horario de silencio. */
  quiet: { start: string; end: string } | null | undefined;
  variables: Record<string, string>;
  mediaDir: string;
  /** Hay config.json para esta conexión. */
  configured: boolean;
  /** null: la conexión no usa IA (intenciones por palabras clave y sin respuestas). */
  ai: ConnectionAi | null;
};

export class FlowConfigError extends Error {
  constructor(
    readonly connectionId: string,
    readonly problems: string[],
  ) {
    super(`Configuración inválida de la conexión "${connectionId}":\n  - ${problems.join('\n  - ')}`);
    this.name = 'FlowConfigError';
  }
}

export type LoaderPaths = { flowsDir: string; dataDir: string; promptsDir?: string };

export function connectionConfigDir(dataDir: string, connectionId: string): string {
  return path.join(dataDir, 'conexiones', ConnectionIdSchema.parse(connectionId));
}

export function mediaDirFor(dataDir: string, connectionId: string): string {
  return path.join(dataDir, 'media', ConnectionIdSchema.parse(connectionId));
}

/** Configuración local con la que nace un número creado desde el panel: sin flujos y con silencio 22:00–09:00. */
export const DEFAULT_LOCAL_CONFIG = { flujos: [] as string[], silencio: '22:00-09:00' };

/**
 * Crea data/conexiones/<id>/config.json (por defecto) y data/media/<id>/ si no existen. Nunca
 * sobrescribe una configuración que ya esté.
 */
export function ensureLocalConfig(dataDir: string, connectionId: string): void {
  const dir = connectionConfigDir(dataDir, connectionId);
  mkdirSync(dir, { recursive: true });
  mkdirSync(mediaDirFor(dataDir, connectionId), { recursive: true });
  const file = path.join(dir, 'config.json');
  if (!existsSync(file)) writeFileSync(file, `${JSON.stringify(DEFAULT_LOCAL_CONFIG, null, 2)}\n`);
}

/** Lee un .txt editado en Windows: quita BOM, pasa CRLF a LF y recorta espacios al final. */
function readTextFile(file: string): string {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trimEnd();
}

function readVariables(dir: string): Record<string, string> {
  const vars: Record<string, string> = {};
  if (!existsSync(dir)) return vars;
  for (const file of readdirSync(dir)) {
    const m = /^([a-z0-9_]+)\.txt$/.exec(file);
    if (m) vars[m[1]!] = readTextFile(path.join(dir, file));
  }
  return vars;
}

/** Lee y valida un archivo de flujo. Devuelve la definición o la lista de problemas. */
export function parseFlowFile(file: string): { flow?: LoadedFlow; problems: string[] } {
  if (!existsSync(file)) return { problems: [`no existe el flujo ${file}`] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    return { problems: [`${file} no es JSON válido: ${(err as Error).message}`] };
  }
  const parsed = FlowSchema.safeParse(raw);
  if (!parsed.success) return { problems: [`${file}:\n${z.prettifyError(parsed.error)}`] };
  const json = JSON.stringify(parsed.data);
  return { flow: { definition: parsed.data, json, hash: createHash('sha256').update(json).digest('hex') }, problems: [] };
}

/**
 * Revisa que existan los archivos de media y las variables {{x}} que usa el flujo, y que los
 * textos se puedan armar. Lo usan el arranque y el editor de flujos del panel.
 */
export function checkFlowResources(
  def: FlowDefinition,
  local: { variables: Record<string, string>; mediaDir: string; configDir: string },
): string[] {
  const { variables, mediaDir, configDir } = local;
  const problems: string[] = [];
  for (const file of mediaFiles(def)) {
    if (!existsSync(path.join(mediaDir, file))) problems.push(`falta el archivo ${path.join(mediaDir, file)}`);
  }
  for (const v of textVariables(def)) {
    if (variables[v] === undefined) problems.push(`falta la variable {{${v}}}: crea ${path.join(configDir, `${v}.txt`)}`);
    else if (!variables[v]) problems.push(`la variable {{${v}}} está vacía (${path.join(configDir, `${v}.txt`)})`);
    else if (variables[v]!.includes(PLACEHOLDER)) {
      problems.push(`completa ${path.join(configDir, `${v}.txt`)} (todavía dice "${PLACEHOLDER}")`);
    }
  }
  if (problems.length === 0) {
    for (const [key, text] of Object.entries(def.texts)) {
      try {
        renderText(text, { ...RUNTIME_SAMPLE, ...variables });
      } catch (err) {
        problems.push(`texto "${key}": ${(err as Error).message}`);
      }
    }
  }
  return problems;
}

/** Valida una definición (objeto ya leído) y la normaliza como la guarda la tabla flows. */
export function parseFlowDefinition(raw: unknown): { flow?: LoadedFlow; issues: { path: string; message: string }[] } {
  const parsed = FlowSchema.safeParse(raw);
  if (!parsed.success) {
    return { issues: parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })) };
  }
  const json = JSON.stringify(parsed.data);
  return { flow: { definition: parsed.data, json, hash: createHash('sha256').update(json).digest('hex') }, issues: [] };
}

/**
 * Carga y valida todo lo que necesita una conexión para correr sus flujos. Falla al arrancar
 * (no al enviar) si falta un flujo, un archivo de media o una variable.
 */
/**
 * Guarda una variable en data/conexiones/<id>/<nombre>.txt (fuera de git) y la aplica en caliente:
 * los mensajes, la revisión de comprobantes y el prompt de la IA la usan desde ya.
 */
export function saveVariable(setup: ConnectionSetup | undefined, configDir: string, name: string, value: string): void {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, `${name}.txt`), `${value}\n`);
  if (!setup) return;
  setup.variables[name] = value;
  if (setup.ai?.template) {
    try {
      setup.ai.prompt = renderText(setup.ai.template, setup.variables);
    } catch {
      // Falta otra variable del prompt: se queda el anterior.
    }
  }
}

/** Valor actual de una variable (el de memoria si la conexión corre; si no, el archivo). */
export function readVariable(setup: ConnectionSetup | undefined, configDir: string, name: string): string {
  if (setup?.variables[name] !== undefined) return setup.variables[name];
  const file = path.join(configDir, `${name}.txt`);
  return existsSync(file) ? readTextFile(file) : '';
}

export function loadConnectionSetup(paths: LoaderPaths, connectionId: string): ConnectionSetup {
  const configDir = connectionConfigDir(paths.dataDir, connectionId);
  const mediaDir = mediaDirFor(paths.dataDir, connectionId);
  const configFile = path.join(configDir, 'config.json');
  const base = { connectionId, mediaDir, variables: {} as Record<string, string> };
  if (!existsSync(configFile)) return { ...base, flows: [], quiet: undefined, configured: false, ai: null };

  const problems: string[] = [];
  let config: z.infer<typeof LocalConfigSchema>;
  try {
    const parsed = LocalConfigSchema.safeParse(JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '')));
    if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
    config = parsed.data;
  } catch (err) {
    throw new FlowConfigError(connectionId, [`${configFile}: ${(err as Error).message}`]);
  }

  const variables = readVariables(configDir);
  const flows: LoadedFlow[] = [];
  for (const name of config.flujos) {
    const { flow, problems: p } = parseFlowFile(path.join(paths.flowsDir, `${name}.json`));
    problems.push(...p);
    if (!flow) continue;
    if (flow.definition.name !== name) problems.push(`flows/${name}.json tiene "name": "${flow.definition.name}"`);
    problems.push(...checkFlowResources(flow.definition, { variables, mediaDir, configDir }));
    flows.push(flow);
  }
  let ai: ConnectionAi | null = null;
  if (config.ia) {
    const promptsDir = paths.promptsDir ?? path.join(path.dirname(paths.flowsDir), 'prompts');
    const promptFile = path.join(promptsDir, `${config.ia.prompt}.md`);
    if (!existsSync(promptFile)) problems.push(`no existe el prompt ${promptFile}`);
    else {
      const raw = readTextFile(promptFile);
      const missing = [...raw.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/g)]
        .map((m) => m[1]!)
        .filter((v) => !variables[v] || variables[v]!.includes(PLACEHOLDER));
      for (const v of new Set(missing)) problems.push(`el prompt usa {{${v}}}: completa ${path.join(configDir, `${v}.txt`)}`);
      if (missing.length === 0) {
        ai = { promptName: config.ia.prompt, prompt: renderText(raw, variables), dailyLimit: config.ia.limite_diario, template: raw };
      }
    }
  }
  if (problems.length > 0) throw new FlowConfigError(connectionId, problems);

  const [start, end] = config.silencio ? config.silencio.split('-') : [];
  return {
    ...base,
    variables,
    flows,
    quiet: start && end ? { start, end } : null,
    configured: true,
    ai,
  };
}
