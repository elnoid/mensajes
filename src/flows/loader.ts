import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ConnectionIdSchema } from '../core/config.js';
import { type FlowDefinition, FlowSchema, mediaFiles, renderText, RUNTIME_SAMPLE, textVariables } from './schema.js';

/**
 * Configuración local (fuera de git):
 *   data/conexiones/<id>/config.json → del número: { "flujos": ["costura"], "silencio": "22:00-09:00", "ia": … }
 *   data/cuentas/<cuenta>/<variable>.txt → de la cuenta: valor de {{variable}} (p. ej. banco.txt)
 *   data/cuentas/<cuenta>/media/     → de la cuenta: archivos que envían sus flujos
 *   data/media/<id>/recibidos/       → del número: imágenes y PDF que llegan
 * <cuenta> es el id de la cuenta dueña del número, o "sin-duena". Los banco.txt y archivos que antes
 * vivían en data/conexiones/<id>/ y data/media/<id>/ se copian a la cuenta al arrancar (sin borrarlos).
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

/**
 * "ia" del config.json del número (formato anterior al panel). Al arrancar se importa a la base: el
 * texto de prompts/<nombre>.md pasa a ser el contexto general de la cuenta y la IA queda encendida en
 * el número. Desde ahí se maneja en el panel (ver FlowEngine.importConfigAi).
 */
export type ConnectionAi = {
  promptName: string;
  /** Texto de prompts/<nombre>.md tal cual (con sus {{variables}} sin reemplazar). */
  template: string;
  dailyLimit: number;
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
  /** Variables de la cuenta dueña (banco…). */
  variables: Record<string, string>;
  /** Archivos de los flujos de la cuenta dueña. */
  mediaDir: string;
  /** Carpeta de la cuenta dueña (donde se guardan sus variables). */
  accountDir: string;
  /** Donde se guardan las imágenes y PDF que llegan a este número. */
  receivedDir: string;
  /** Hay config.json para esta conexión. */
  configured: boolean;
  /** "ia" de config.json (para importarlo); null si no lo tiene. Si la IA funciona lo dice la base. */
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

/** Carpeta de la cuenta: sus variables (banco.txt…) y, en media/, los archivos de sus flujos. */
export function accountDir(dataDir: string, owner: number | null): string {
  if (owner !== null && (!Number.isInteger(owner) || owner < 1)) throw new Error(`cuenta inválida: ${owner}`);
  return path.join(dataDir, 'cuentas', owner === null ? 'sin-duena' : String(owner));
}

export function accountMediaDir(dataDir: string, owner: number | null): string {
  return path.join(accountDir(dataDir, owner), 'media');
}

/** Copia las variables y archivos de una cuenta a otra (al pasarle un número). Nunca sobrescribe. */
export function adoptAccountFiles(dataDir: string, from: number | null, to: number | null): void {
  if (from === to) return;
  copyMissing(accountDir(dataDir, from), accountDir(dataDir, to), (f) => /^[a-z0-9_]+\.txt$/.test(f));
  copyMissing(accountMediaDir(dataDir, from), accountMediaDir(dataDir, to), () => true);
}

/** Copia los datos bancarios propios de un flujo a la cuenta que lo recibe (con el nombre que quedó). Nunca sobrescribe. */
export function adoptFlowBank(dataDir: string, from: number | null, fromName: string, to: number | null, toName: string): void {
  copyMissing(flowAccountDir(accountDir(dataDir, from), fromName), flowAccountDir(accountDir(dataDir, to), toName), (f) => f === FLOW_BANK_FILE);
}

const FLOW_NAME = /^[a-z0-9_]+$/;
const FLOW_BANK_FILE = 'banco.txt';

/** Carpeta con los datos propios de un flujo de la cuenta: data/cuentas/<cuenta>/flujos/<flujo>/. */
export function flowAccountDir(accountDirPath: string, flowName: string): string {
  if (!FLOW_NAME.test(flowName)) throw new Error(`flujo inválido: ${flowName}`);
  return path.join(accountDirPath, 'flujos', flowName);
}

/**
 * Datos de la cuenta bancaria de un flujo (los escribe la dueña en el editor del flujo): con ellos se
 * revisan los comprobantes de ese flujo y se arma su {{banco}}. '' si el flujo no tiene los suyos.
 */
export function readFlowBank(accountDirPath: string, flowName: string): string {
  if (!accountDirPath || !FLOW_NAME.test(flowName)) return '';
  const file = path.join(flowAccountDir(accountDirPath, flowName), FLOW_BANK_FILE);
  return existsSync(file) ? readTextFile(file) : '';
}

/** Guarda (o borra, si viene vacío) los datos de la cuenta bancaria de un flujo. Fuera de git, como banco.txt. */
export function saveFlowBank(accountDirPath: string, flowName: string, text: string): void {
  const dir = flowAccountDir(accountDirPath, flowName);
  const file = path.join(dir, FLOW_BANK_FILE);
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${clean}\n`);
}

/** Variables con las que corre un flujo: las de la cuenta, con {{banco}} del flujo si tiene datos propios. */
export function flowVariables(accountDirPath: string, variables: Record<string, string>, flowName: string | null): Record<string, string> {
  const bank = flowName ? readFlowBank(accountDirPath, flowName) : '';
  return bank ? { ...variables, banco: bank } : variables;
}

function copyMissing(from: string, to: string, wanted: (file: string) => boolean): void {
  if (!existsSync(from)) return;
  for (const f of readdirSync(from)) {
    const src = path.join(from, f);
    if (!wanted(f) || !statSync(src).isFile() || existsSync(path.join(to, f))) continue;
    mkdirSync(to, { recursive: true });
    copyFileSync(src, path.join(to, f));
  }
}

/**
 * Copia a la cuenta lo que antes era del número: variables (*.txt de data/conexiones/<id>/) y
 * archivos de media (data/media/<id>/, sin recibidos/). Solo copia lo que la cuenta no tiene;
 * nunca sobrescribe ni borra.
 */
export function adoptLegacyFiles(dataDir: string, connectionId: string, owner: number | null): void {
  copyMissing(connectionConfigDir(dataDir, connectionId), accountDir(dataDir, owner), (f) => /^[a-z0-9_]+\.txt$/.test(f));
  copyMissing(mediaDirFor(dataDir, connectionId), accountMediaDir(dataDir, owner), () => true);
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

export function readVariables(dir: string): Record<string, string> {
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
    // Los valores de las plantillas se arman al enviar, solo con los datos de la cuenta (sin {{cuando}}).
    for (const [key, t] of Object.entries(def.templates ?? {})) {
      for (const p of t.params) {
        try {
          renderText(p, variables);
        } catch (err) {
          problems.push(`plantilla de Meta del texto "${key}": ${(err as Error).message}`);
        }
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
 * Guarda una variable de la cuenta en data/cuentas/<cuenta>/<nombre>.txt (fuera de git) y la aplica
 * en caliente en los números que corren: mensajes, comprobantes y prompt de la IA la usan desde ya.
 */
export function saveVariable(setups: (ConnectionSetup | undefined)[], dir: string, name: string, value: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${name}.txt`), `${value}\n`);
  for (const setup of setups) if (setup) applyVariable(setup, name, value);
}

/** Aplica en memoria una variable recién guardada (mensajes, comprobantes y contexto de la IA). */
function applyVariable(setup: ConnectionSetup, name: string, value: string): void {
  setup.variables[name] = value;
}

/** Valor actual de una variable de la cuenta (su archivo). */
export function readVariable(dir: string, name: string): string {
  const file = path.join(dir, `${name}.txt`);
  return existsSync(file) ? readTextFile(file) : '';
}

export function loadConnectionSetup(paths: LoaderPaths, connectionId: string, owner: number | null = null): ConnectionSetup {
  const configDir = connectionConfigDir(paths.dataDir, connectionId);
  const configFile = path.join(configDir, 'config.json');
  adoptLegacyFiles(paths.dataDir, connectionId, owner);
  const varsDir = accountDir(paths.dataDir, owner);
  const mediaDir = accountMediaDir(paths.dataDir, owner);
  const variables = readVariables(varsDir);
  const base = {
    connectionId,
    mediaDir,
    accountDir: varsDir,
    receivedDir: path.join(mediaDirFor(paths.dataDir, connectionId), 'recibidos'),
    variables,
  };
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

  const flows: LoadedFlow[] = [];
  for (const name of config.flujos) {
    const { flow, problems: p } = parseFlowFile(path.join(paths.flowsDir, `${name}.json`));
    problems.push(...p);
    if (!flow) continue;
    if (flow.definition.name !== name) problems.push(`flows/${name}.json tiene "name": "${flow.definition.name}"`);
    problems.push(
      ...checkFlowResources(flow.definition, { variables: flowVariables(varsDir, variables, name), mediaDir, configDir: varsDir }),
    );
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
      for (const v of new Set(missing)) problems.push(`el prompt usa {{${v}}}: completa ${path.join(varsDir, `${v}.txt`)}`);
      if (missing.length === 0) {
        ai = { promptName: config.ia.prompt, template: raw, dailyLimit: config.ia.limite_diario };
      }
    }
  }
  if (problems.length > 0) throw new FlowConfigError(connectionId, problems);

  const [start, end] = config.silencio ? config.silencio.split('-') : [];
  return {
    ...base,
    flows,
    quiet: start && end ? { start, end } : null,
    configured: true,
    ai,
  };
}
