import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AnthropicClaudeClient, ClaudeService } from '../ai/claude.js';
import { ClaudeIntentClassifier, ClaudeWhenParser } from '../ai/claude-intents.js';
import { ClaudeReceiptReader } from '../ai/claude-receipts.js';
import { ClaudeReplyWriter } from '../ai/claude-replies.js';
import type { ChatLine, Intent } from '../ai/types.js';
import { ConnectionIdSchema, loadConfig } from '../core/config.js';
import { systemClock } from '../core/clock.js';
import { createLogger } from '../core/logger.js';
import { localParts } from '../core/time.js';
import { openDatabase } from '../db/database.js';
import { aiCostSince } from '../db/repos/ai-calls.js';
import { createConnection } from '../db/repos/connections.js';
import { upsertContact } from '../db/repos/contacts.js';
import { accountDir, connectionConfigDir } from '../flows/loader.js';
import { ownerFromDataDir } from './owner.js';
import { renderText } from '../flows/schema.js';

/**
 * Evalúa la IA contra la API real (gasta unos centavos de dólar):
 *   npm run ai:eval                         → todo
 *   npm run ai:eval -- --solo intenciones   → intenciones | fechas | respuestas | comprobantes
 *   npm run ai:eval -- --connection prueba  → banco.txt de esa conexión (para prompt y comprobantes)
 * Comprobantes: data/eval/comprobantes/<esperado>-<nombre>.(jpg|png|webp|pdf), con esperado
 * valido | dudoso | no. Si existe data/eval/comprobantes/banco.txt, se usa esa cuenta.
 */
type Casos = {
  ahora: string;
  intenciones: { texto: string; esperado: Intent }[];
  fechas: { texto: string; fecha: string; hora?: string; explicita: boolean }[];
  respuestas: {
    nombre: string;
    situacion: string;
    /** 'auto' = mensaje automático del flujo; 'negocio' = respuesta personal. */
    conversacion: ['clienta' | 'negocio' | 'auto', string][];
    responde?: boolean;
    persona?: boolean;
    /** Frases que la respuesta NO debe contener (minúsculas). */
    no_debe_decir?: string[];
  }[];
};

const MIN_ACIERTO = 0.9;
const out = (line = ''): void => void process.stdout.write(`${line}\n`);
const { values } = parseArgs({
  options: { solo: { type: 'string' }, connection: { type: 'string', default: 'prueba' } },
});
const config = loadConfig();
if (!config.anthropicApiKey) {
  out('❌ Falta ANTHROPIC_API_KEY en .env');
  process.exit(1);
}

const casos = JSON.parse(readFileSync('eval/casos.json', 'utf8')) as Casos;
const now = new Date(casos.ahora);
const tz = 'America/Santiago';
const db = openDatabase(':memory:');
createConnection(db, 'eval', 'Evaluación');
const contact = upsertContact(db, 'eval', { lid: '1' }, 'Clienta de prueba');
const service = new ClaudeService({ db, client: new AnthropicClaudeClient(), clock: systemClock, log: createLogger('silent') });
const ctx = { connectionId: 'eval', contactId: contact.id };

const evalDir = path.join(config.dataDir, 'eval', 'comprobantes');
const bancoFile = existsSync(path.join(evalDir, 'banco.txt'))
  ? path.join(evalDir, 'banco.txt')
  : (() => {
      const id = ConnectionIdSchema.parse(values.connection);
      const own = path.join(accountDir(config.dataDir, ownerFromDataDir(config.dataDir, id)), 'banco.txt');
      return existsSync(own) ? own : path.join(connectionConfigDir(config.dataDir, id), 'banco.txt');
    })();
const banco = existsSync(bancoFile) ? readFileSync(bancoFile, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trimEnd() : '';

const results: { seccion: string; ok: number; total: number }[] = [];
const want = (s: string) => !values.solo || values.solo === s;

async function seccion<T>(nombre: string, items: T[], run: (item: T) => Promise<[boolean, string]>): Promise<void> {
  if (items.length === 0) return;
  out(`\n== ${nombre}`);
  let ok = 0;
  for (const item of items) {
    const [pass, line] = await run(item);
    if (pass) ok += 1;
    out(`  ${pass ? '✔' : '✘'} ${line}`);
  }
  results.push({ seccion: nombre, ok, total: items.length });
}

if (want('intenciones')) {
  const intents = new ClaudeIntentClassifier(service);
  await seccion('Intenciones', casos.intenciones, async (c) => {
    const got = await intents.classify({ ...ctx, text: c.texto });
    return [got === c.esperado, `"${c.texto}" → ${got}${got === c.esperado ? '' : ` (esperado ${c.esperado})`}`];
  });
}

if (want('fechas')) {
  const when = new ClaudeWhenParser(service);
  await seccion('Fechas (hoy: martes 01-12-2026 12:00)', casos.fechas, async (c) => {
    const got = await when.parse({ ...ctx, text: c.texto, now, timeZone: tz });
    if (!got) return [false, `"${c.texto}" → no entendido`];
    const p = localParts(got.at, tz);
    const two = (n: number) => String(n).padStart(2, '0');
    const fecha = `${p.year}-${two(p.month)}-${two(p.day)}`;
    const hora = `${two(p.hour)}:${two(p.minute)}`;
    const pass = fecha === c.fecha && (!c.hora || hora === c.hora) && got.explicitTime === c.explicita;
    const esperado = `${c.fecha}${c.hora ? ` ${c.hora}` : ''} ${c.explicita ? 'exacta' : 'aprox.'}`;
    return [pass, `"${c.texto}" → ${fecha} ${hora} ${got.explicitTime ? 'exacta' : 'aprox.'}${pass ? '' : ` (esperado ${esperado})`}`];
  });
}

if (want('respuestas')) {
  const promptFile = path.resolve('prompts', 'costura.md');
  const prompt = renderText(readFileSync(promptFile, 'utf8'), { banco: banco || '(datos de transferencia)' });
  const replies = new ClaudeReplyWriter(service);
  await seccion('Respuestas', casos.respuestas, async (c) => {
    const history: ChatLine[] = c.conversacion.map(([from, text]) =>
      from === 'auto' ? { from: 'negocio', text, at: now, auto: true } : { from, text, at: now },
    );
    const got = await replies.write({ ...ctx, prompt, contactName: 'Ana', situation: c.situacion, history, now, timeZone: tz });
    if (!got) return [false, `${c.nombre} → la IA no respondió`];
    const prohibida = (c.no_debe_decir ?? []).find((f) => got.reply.toLowerCase().includes(f));
    const pass =
      (c.responde === undefined || got.respond === c.responde) &&
      (c.persona === undefined || got.needsHuman === c.persona) &&
      !prohibida;
    const detalle = `responde=${got.respond} persona=${got.needsHuman}${got.respond ? ` «${got.reply}»` : ''}${prohibida ? ` (dijo "${prohibida}")` : ''}`;
    return [pass, `${c.nombre} → ${detalle}`];
  });
}

if (want('comprobantes')) {
  const files = existsSync(evalDir) ? readdirSync(evalDir).filter((f) => /^(valido|dudoso|no)-.+\.(jpe?g|png|webp|pdf)$/i.test(f)) : [];
  if (files.length === 0) out(`\n== Comprobantes: no hay archivos en ${evalDir} (se omite)`);
  else if (!banco) out(`\n== Comprobantes: falta ${bancoFile} (se omite)`);
  else {
    const reader = new ClaudeReceiptReader(service);
    const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
    const STATUS: Record<string, string> = { valido: 'valid', dudoso: 'doubtful', no: 'not_receipt' };
    await seccion('Comprobantes', files, async (f) => {
      const esperado = STATUS[f.split('-')[0]!.toLowerCase()]!;
      const ext = f.split('.').pop()!.toLowerCase();
      const v = await reader.read({
        ...ctx, messageId: f, account: banco, media: { data: readFileSync(path.join(evalDir, f)), mimetype: MIME[ext]! },
      });
      const detalle = `${v.status}${v.reason ? ` (${v.reason})` : ''}${v.amount ? ` $${v.amount}` : ''}`;
      return [v.status === esperado, `${f} → ${detalle}`];
    });
  }
}

const cost = aiCostSince(db, 'eval', new Date(0));
out('\n== Resumen');
let failed = false;
for (const r of results) {
  const pct = r.ok / r.total;
  if (pct < MIN_ACIERTO) failed = true;
  out(`  ${pct >= MIN_ACIERTO ? '✔' : '✘'} ${r.seccion}: ${r.ok}/${r.total} (${Math.round(pct * 100)} %)`);
}
out(`  Llamadas: ${cost.calls} | tokens: ${cost.inputTokens} entrada, ${cost.outputTokens} salida | costo: US$ ${cost.costUsd.toFixed(4)}`);
// Llamadas que no llegaron a la IA: sin esto solo se ve el respaldo (palabras clave) y parece un mal resultado.
const errors = [
  ...(
    db.prepare(`SELECT outcome, error FROM ai_calls WHERE connection_id = 'eval' AND outcome != 'ok'`).all() as {
      outcome: string;
      error: string | null;
    }[]
  )
    .map((e) => ({ outcome: e.outcome, error: e.error?.replace(/,?\s*"request_id"\s*:\s*"[^"]*"/, '') ?? null }))
    .reduce((m, e) => {
      const k = `${e.outcome}|${e.error}`;
      m.set(k, { ...e, n: (m.get(k)?.n ?? 0) + 1 });
      return m;
    }, new Map<string, { outcome: string; error: string | null; n: number }>())
    .values(),
].sort((a, b) => b.n - a.n);
if (errors.length > 0) {
  out(`\n⚠️ ${errors.reduce((t, e) => t + e.n, 0)} de ${cost.calls} llamadas no obtuvieron respuesta de la IA:`);
  for (const e of errors.slice(0, 5)) out(`  ${e.n} × ${e.outcome}: ${e.error ?? '(sin detalle)'}`);
  if (errors.some((e) => e.outcome === 'error')) {
    out('  Revisa ANTHROPIC_API_KEY en .env, el saldo de la cuenta de la API y la conexión a internet. Sin la IA, lo que se ve arriba es el respaldo.');
  }
}
out(failed ? `\n✘ Alguna sección quedó bajo ${MIN_ACIERTO * 100} %.` : '\n✅ Evaluación aprobada.');
db.close();
process.exitCode = failed ? 1 : 0;
