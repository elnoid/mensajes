import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { AnthropicClaudeClient, ClaudeService } from '../ai/claude.js';
import { ClaudeIntentClassifier, ClaudeWhenParser } from '../ai/claude-intents.js';
import { ClaudeReplyWriter } from '../ai/claude-replies.js';
import { ConnectionIdSchema, loadConfig } from '../core/config.js';
import { systemClock } from '../core/clock.js';
import { createLogger } from '../core/logger.js';
import { type DB, openDatabase } from '../db/database.js';
import { aiCostSince } from '../db/repos/ai-calls.js';
import { effectiveAiContext } from '../db/repos/ai-contexts.js';
import { aiStageOn } from '../db/repos/ai-settings.js';
import { createConnection } from '../db/repos/connections.js';
import { activeFlowsForConnection, getActiveFlow, listFlowNames } from '../db/repos/flows.js';
import { businessSender, buildTurns, evaluateTurn, type FlowRef, flowMatchers } from '../eval/compare.js';
import { type Result, reportCsv, reportHtml, summarize } from '../eval/report.js';
import { PANEL_BUSINESS } from '../eval/panel-export.js';
import { readExportFolder } from '../eval/whatsapp-export.js';
import { accountDir, flowVariables, parseFlowFile, readVariables } from '../flows/loader.js';
import { type FlowDefinition, renderText } from '../flows/schema.js';
import { contextVariables } from '../panel/ai-context.js';

/**
 * Compara la IA con conversaciones reales exportadas de WhatsApp (gasta centavos de la API):
 *   npm run ai:comparar                              → chats de data/eval/conversaciones/
 *   npm run ai:comparar -- --carpeta "C:\ruta"       → otra carpeta (.txt/.zip de WhatsApp o .csv/.json del panel)
 *   npm run ai:comparar -- --limite 300              → cuántos puntos evaluar como máximo (100 por defecto)
 *   npm run ai:comparar -- --negocio "Anto & Leo"    → nombre del negocio en los chats (si no lo detecta)
 *   npm run ai:comparar -- --connection prueba       → número cuyos flujos, prompts y banco se usan
 * Usa los flujos, el prompt de cada flujo y los momentos de la cuenta guardados en data/app.db (solo los lee) y
 * deja el informe en data/eval/comparacion/ (HTML para leer y CSV para Excel). No envía nada a WhatsApp.
 */
const out = (line = ''): void => void process.stdout.write(`${line}\n`);
const { values } = parseArgs({
  options: {
    carpeta: { type: 'string' },
    connection: { type: 'string', default: 'prueba' },
    negocio: { type: 'string' },
    limite: { type: 'string', default: '100' },
  },
});
const config = loadConfig();
if (!config.anthropicApiKey) {
  out('❌ Falta ANTHROPIC_API_KEY en .env');
  process.exit(1);
}
const connectionId = ConnectionIdSchema.parse(values.connection);
const limit = Math.max(1, Math.min(2000, Number(values.limite) || 100));
const folder = path.resolve(values.carpeta ?? path.join(config.dataDir, 'eval', 'conversaciones'));
if (!existsSync(folder)) {
  mkdirSync(folder, { recursive: true });
  out(`📂 Creé la carpeta ${folder}`);
  out('   Pon ahí los chats exportados de WhatsApp (.txt o .zip) o del panel («Chats» → Exportar, .csv o .json) y vuelve a correr el comando.');
  process.exit(1);
}
const timeZone = 'America/Santiago';
const skipped: string[] = [];
const chats = readExportFolder(folder, timeZone, skipped);
for (const s of skipped) out(`⚠️  No pude leer ${s}`);
if (chats.length === 0) {
  out(`❌ No encontré chats exportados (.txt o .zip de WhatsApp, .csv o .json del panel) en ${folder}`);
  process.exit(1);
}

// ── Flujos, prompts y momentos de la cuenta (data/app.db, solo lectura) ──
const notes: string[] = [];
const dbFile = path.join(config.dataDir, 'app.db');
const real: DB | null = existsSync(dbFile) ? (new Database(dbFile, { readonly: true, fileMustExist: true }) as DB) : null;
let owner: number | null = null;
let flows: FlowRef[] = [];
let startFlows: FlowRef[] = [];
if (real) {
  owner = (real.prepare('SELECT owner_id FROM connections WHERE id = ?').get(connectionId) as { owner_id: number | null } | undefined)?.owner_id ?? null;
  flows = listFlowNames(real, owner)
    .map((name) => {
      const row = getActiveFlow(real, owner, name);
      return row ? { name, def: JSON.parse(row.definition_json) as FlowDefinition } : null;
    })
    .filter((f) => f !== null);
  startFlows = activeFlowsForConnection(real, connectionId).map((f) => ({ name: f.name, def: JSON.parse(f.definition_json) as FlowDefinition }));
}
if (flows.length === 0) {
  const costura = parseFlowFile(path.resolve('flows', 'costura.json')).flow;
  if (costura) flows = [{ name: 'costura', def: costura.definition }];
  notes.push('No encontré los flujos de la cuenta en data/app.db: usé flows/costura.json.');
}
if (startFlows.length === 0) startFlows = flows;
const variables = readVariables(accountDir(config.dataDir, owner));
const fill = (text: string, extra: Record<string, string> = {}, flow: string | null = null) => {
  const all = { ...flowVariables(accountDir(config.dataDir, owner), variables, flow), ...extra };
  for (const v of contextVariables(text)) all[v] ??= `(dato «${v}» de tu cuenta)`;
  return renderText(text, all);
};
/** Prompt del flujo en la cuenta; si no tiene, prompts/<flujo>.md. Sin flujo, ninguno (el bot no responde). */
const contextFor = (flow: string | null) => {
  if (!flow) return null;
  const c = real ? effectiveAiContext(real, owner, flow) : null;
  if (c) return { text: fill(c.row.text, {}, flow), label: `prompt de «${c.row.flow_name}», versión ${c.row.version}` };
  const file = path.resolve('prompts', `${flow}.md`);
  if (!existsSync(file)) return null;
  if (!fallbackPrompts.has(flow)) {
    fallbackPrompts.add(flow);
    notes.push(`El flujo «${flow}» no tiene prompt en data/app.db: usé prompts/${flow}.md.`);
  }
  return { text: fill(readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').trimEnd()), label: `prompts/${flow}.md` };
};
const fallbackPrompts = new Set<string>();
const stageOn = (flow: string | null, stage: string) => {
  try {
    return real ? aiStageOn(real, owner, flow, stage as Parameters<typeof aiStageOn>[3]) : true;
  } catch {
    return true;
  }
};

// ── Conversaciones ──
const matchers = flowMatchers(flows);
const fromWhatsApp = chats.filter((c) => !c.business);
const business = fromWhatsApp.length > 0 ? businessSender(fromWhatsApp, matchers, values.negocio) : PANEL_BUSINESS;
if (!business) {
  out('❌ No pude saber quién es el negocio en los chats. Indícalo con --negocio "<nombre tal como sale en el chat>".');
  process.exit(1);
}
const turns = chats.flatMap((c) => buildTurns(c, c.business ?? business, flows, matchers));
out(`💬 ${chats.length} chats · negocio: «${business}» · ${turns.length} puntos para comparar (se evalúan hasta ${limit})`);
if (turns.length === 0) {
  out('❌ No hay mensajes de clientas. ¿El nombre del negocio es correcto? (usa --negocio)');
  process.exit(1);
}

const memory = openDatabase(':memory:');
createConnection(memory, 'eval', 'Comparación');
const service = new ClaudeService({ db: memory, client: new AnthropicClaudeClient(), clock: systemClock, log: createLogger('silent') });
const services = { intents: new ClaudeIntentClassifier(service), when: new ClaudeWhenParser(service), replies: new ClaudeReplyWriter(service) };

const results: Result[] = [];
for (const [i, turn] of turns.entries()) {
  if (i >= limit) {
    results.push({ turn, verdict: null });
    continue;
  }
  const verdict = await evaluateTurn(turn, {
    flows,
    startFlows,
    services,
    contextFor,
    stageOn,
    render: (def, k, extra) => fill(def.texts[k] ?? '', extra),
    connectionId: 'eval',
    timeZone,
  });
  results.push({ turn, verdict });
  process.stdout.write(`\r  ${i + 1}/${Math.min(limit, turns.length)} evaluados`);
}
out();
real?.close();

const cost = aiCostSince(memory, 'eval', new Date(0));
const errors = memory.prepare(`SELECT COUNT(*) n FROM ai_calls WHERE outcome != 'ok'`).get() as { n: number };
if (errors.n > 0) notes.push(`${errors.n} llamadas a la IA fallaron (revisa la clave, el saldo o la conexión).`);
if (turns.length > limit) notes.push(`Se evaluaron ${limit} de ${turns.length} puntos (súbelo con --limite).`);

const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
const outDir = path.join(config.dataDir, 'eval', 'comparacion');
mkdirSync(outDir, { recursive: true });
const htmlFile = path.join(outDir, `comparacion-${stamp}.html`);
const csvFile = path.join(outDir, `comparacion-${stamp}.csv`);
writeFileSync(htmlFile, reportHtml(results, { title: 'Comparación de la IA con chats reales', generatedAt: new Date(), costUsd: cost.costUsd, notes }));
writeFileSync(csvFile, reportCsv(results));

const s = summarize(results);
out('\n== Resumen');
out(`  Puntos evaluados: ${s.evaluated} de ${s.turns} (${s.chats} chats)`);
out(`  Los maneja el flujo (inicio, «ya pagué», fechas, comprobantes): ${s.flowHandled}`);
out(`  La IA responde: ${s.aiResponds} · no responde: ${s.aiSilent} · avisa a una persona: ${s.aiHuman}`);
out(`  El negocio respondió y la IA no: ${s.missed} · nadie respondió y la IA sí: ${s.extra}`);
out(`  Llamadas: ${cost.calls} | costo: US$ ${cost.costUsd.toFixed(4)}`);
for (const n of notes) out(`  ⚠️ ${n}`);
out(`\n📄 Informe: ${htmlFile}`);
out(`📊 Para Excel: ${csvFile}`);
