import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConnectionIdSchema, loadConfig } from '../core/config.js';
import {
  connectionConfigDir,
  FlowConfigError,
  loadConnectionSetup,
  mediaDirFor,
  parseFlowFile,
  PLACEHOLDER,
} from '../flows/loader.js';
import { mediaFiles } from '../flows/schema.js';

/**
 * Prepara la configuración local de una conexión (nunca sobrescribe lo que ya existe):
 *   npm run conexion:preparar -- --connection prueba [--flujo costura] [--ia]
 * Crea data/conexiones/<id>/config.json, banco.txt (plantilla) y data/media/<id>/, y dice qué falta.
 */
const out = (line = ''): void => void process.stdout.write(`${line}\n`);
const { values } = parseArgs({
  options: {
    connection: { type: 'string', default: 'prueba' },
    flujo: { type: 'string', default: 'costura' },
    /** Activa la IA (Claude) en la conexión con el prompt del flujo. */
    ia: { type: 'boolean', default: false },
  },
});
const config = loadConfig();
const id = ConnectionIdSchema.parse(values.connection);
const confDir = connectionConfigDir(config.dataDir, id);
const mediaDir = mediaDirFor(config.dataDir, id);
mkdirSync(confDir, { recursive: true });
mkdirSync(mediaDir, { recursive: true });

const configFile = path.join(confDir, 'config.json');
if (!existsSync(configFile)) {
  writeFileSync(configFile, `${JSON.stringify({ flujos: [values.flujo], silencio: '22:00-09:00' }, null, 2)}\n`);
  out(`✔ creado ${configFile}`);
}
if (values.ia) {
  const current = JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  if (current.ia) out(`✔ la IA ya estaba activa en ${configFile}`);
  else {
    current.ia = { prompt: values.flujo, limite_diario: 20 };
    writeFileSync(configFile, `${JSON.stringify(current, null, 2)}\n`);
    out(`✔ IA activada en ${configFile} (prompt: prompts/${values.flujo}.md)`);
  }
  if (!config.anthropicApiKey) out('✘ falta ANTHROPIC_API_KEY en el archivo .env (la IA no arrancará sin ella)');
}
const bancoFile = path.join(confDir, 'banco.txt');
if (!existsSync(bancoFile)) {
  writeFileSync(bancoFile, `${PLACEHOLDER}: banco y tipo de cuenta\n${PLACEHOLDER}: titular\n${PLACEHOLDER}: RUT\n`);
  out(`✔ creado ${bancoFile} (ábrelo y escribe los datos reales, 3 líneas)`);
}

out();
out(`Archivos que van en ${mediaDir}:`);
const flow = parseFlowFile(path.join(config.flowsDir, `${values.flujo}.json`)).flow;
for (const f of flow ? mediaFiles(flow.definition) : []) {
  out(`  ${existsSync(path.join(mediaDir, f)) ? '✔' : '✘ falta'}  ${f}`);
}
out();
try {
  loadConnectionSetup(config, id);
  out(`✅ La conexión "${id}" está lista. Arranca con: npm run dev -- --connection ${id}`);
} catch (err) {
  if (!(err instanceof FlowConfigError)) throw err;
  out('Todavía falta:');
  for (const p of err.problems) out(`  - ${p}`);
  process.exitCode = 1;
}
