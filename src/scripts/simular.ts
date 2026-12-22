import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AnthropicClaudeClient, ClaudeService } from '../ai/claude.js';
import { ClaudeIntentClassifier, ClaudeWhenParser } from '../ai/claude-intents.js';
import { ClaudeReceiptReader } from '../ai/claude-receipts.js';
import { ClaudeReplyWriter } from '../ai/claude-replies.js';
import type { AiServices } from '../ai/types.js';
import { FakeClock } from '../core/clock.js';
import { ConnectionIdSchema, loadConfig } from '../core/config.js';
import { createLogger } from '../core/logger.js';
import { localDayAt, localParts } from '../core/time.js';
import { ConnectionManager, defaultAi } from '../connections/manager.js';
import { openDatabase } from '../db/database.js';
import { aiCostSince } from '../db/repos/ai-calls.js';
import { createConnection } from '../db/repos/connections.js';
import { findContactByPhone } from '../db/repos/contacts.js';
import { listJobs } from '../db/repos/jobs.js';
import { listRuns } from '../db/repos/runs.js';
import { listContactTags } from '../db/repos/tags.js';
import { type ConnectionSetup, loadConnectionSetup } from '../flows/loader.js';
import { ownerFromDataDir } from './owner.js';
import { renderText } from '../flows/schema.js';
import type { ContactRef } from '../whatsapp/adapter.js';
import { FakeAdapter, type SentMessage } from '../whatsapp/fake/fake-adapter.js';
import { selfChatJid } from '../whatsapp/jid.js';

/**
 * Simulador: corre el bot real (flujo, programador, comandos e IA real con Claude) sobre un
 * WhatsApp simulado y con el tiempo acelerado. No conecta ningún teléfono ni toca data/app.db.
 *   npm run simular                       → todos los casos, con la conexión "prueba"
 *   npm run simular -- --caso c           → solo un caso (a..j)
 *   npm run simular -- --sin-ia           → sin Claude (palabras clave, sin respuestas)
 * Comprobantes: usa la primera captura valido-* y dudoso-* de data/eval/comprobantes/.
 */
const out = (line = ''): void => void process.stdout.write(`${line}\n`);
const { values } = parseArgs({
  options: {
    connection: { type: 'string', default: 'prueba' },
    caso: { type: 'string' },
    'sin-ia': { type: 'boolean', default: false },
  },
});
const config = loadConfig();
const conn = ConnectionIdSchema.parse(values.connection);
const TZ = 'America/Santiago';
const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const DAY = 24 * H;

// ── Configuración real de la conexión (flujo, banco, prompt), con media y base temporales ──
const loaded = loadConnectionSetup(config, conn, ownerFromDataDir(config.dataDir, conn));
if (loaded.flows.length === 0) {
  out(`❌ La conexión "${conn}" no tiene flujos. Corre: npm run conexion:preparar -- --connection ${conn}`);
  process.exit(1);
}
const tempMedia = mkdtempSync(path.join(tmpdir(), 'mensajes-sim-'));
let setup: ConnectionSetup = { ...loaded, mediaDir: tempMedia };
const conIa = !values['sin-ia'];
if (conIa && !setup.ai) {
  const raw = readFileSync(path.resolve('prompts', 'costura.md'), 'utf8');
  setup = { ...setup, ai: { promptName: 'costura', template: raw, dailyLimit: 20 } };
}
if (!conIa) setup = { ...setup, ai: null };
if (conIa && !config.anthropicApiKey) {
  out('❌ Falta ANTHROPIC_API_KEY en .env (o usa --sin-ia).');
  process.exit(1);
}

const db = openDatabase(':memory:');
createConnection(db, conn, conn);
const clock = new FakeClock(localDayAt(new Date(), 0, 11, 0, TZ)); // hoy a las 11:00 en Chile
const log = createLogger('silent');
let ai: AiServices = defaultAi();
if (conIa) {
  const service = new ClaudeService({ db, client: new AnthropicClaudeClient(), clock, log });
  ai = {
    intents: new ClaudeIntentClassifier(service),
    when: new ClaudeWhenParser(service),
    receipts: new ClaudeReceiptReader(service),
    replies: new ClaudeReplyWriter(service),
  };
}
let adapter!: FakeAdapter;
const manager = new ConnectionManager({
  db,
  log,
  clock,
  ai,
  random: () => 0.5,
  schedulerIntervalMs: 0,
  setup: () => setup,
  factory: (id) => (adapter = new FakeAdapter(id, { lid: '900000000000001', phone: '56900000001' }, () => clock.now())),
});
await manager.start(conn);
const self = adapter.self()!;

// ── Utilidades ──
const flowTexts = new Map<string, string>();
for (const f of setup.flows) {
  for (const [key, text] of Object.entries(f.definition.texts)) {
    if (!text.includes('{{cuando}}')) flowTexts.set(renderText(text, setup.variables), key);
  }
}

/** Caso en curso: sus envíos se agregan a la conversación en el orden en que ocurren. */
let current: { entries: Entry[]; chat: string; sentPtr: number } | null = null;

function flush(): void {
  if (!current) return;
  for (const m of adapter.sent.slice(current.sentPtr)) {
    if (m.chatId === current.chat) current.entries.push({ at: m.at, line: `🤖 Bot      ${describeSent(m)}` });
    else if (m.chatId === selfChatJid(self)) current.entries.push({ at: m.at, line: `📣 A tu "Yo" 💬 ${indent(m.text ?? '')}` });
  }
  current.sentPtr = adapter.sent.length;
}

function duration(ms: number): string {
  const min = Math.round(ms / MIN);
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / (24 * 60))} días`;
}

async function advance(ms: number): Promise<void> {
  const target = clock.now().getTime() + ms;
  for (;;) {
    const next = manager.nextRunAt();
    if (!next || next.getTime() > target) break;
    if (next.getTime() > clock.now().getTime()) clock.set(next);
    await manager.runDue(conn);
  }
  clock.set(new Date(target));
  await manager.runDue(conn);
  flush();
}

function when(d: Date): string {
  const p = localParts(d, TZ);
  const two = (n: number) => String(n).padStart(2, '0');
  const days = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  return `${days[p.weekday]} ${two(p.day)}-${two(p.month)} ${two(p.hour)}:${two(p.minute)}:${two(p.second)}`;
}

function indent(text: string): string {
  return text.split('\n').join('\n                        ');
}

function describeSent(m: SentMessage): string {
  if (m.kind === 'voice') return `🎤 nota de voz (${m.file})`;
  if (m.kind === 'image') return `🖼️ imagen (${m.file})`;
  if (m.kind === 'document') return `📄 PDF «${m.fileName}»`;
  const key = flowTexts.get(m.text ?? '');
  return key ? `[texto del flujo: ${key}]` : `💬 ${indent(m.text ?? '')}`; // los textos con fecha se muestran completos
}

type Entry = { at: Date; line: string };
const MEDIA: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
const evalDir = path.join(config.dataDir, 'eval', 'comprobantes');
function receiptFile(prefix: string): string | null {
  if (!existsSync(evalDir)) return null;
  const f = readdirSync(evalDir).find((x) => x.toLowerCase().startsWith(`${prefix}-`) && /\.(jpe?g|png|webp|pdf)$/i.test(x));
  return f ? path.join(evalDir, f) : null;
}

let contactSeq = 0;

/** Un caso: cada uno con su propia clienta. */
async function caso(id: string, titulo: string, run: (c: Clienta) => Promise<void>): Promise<void> {
  if (values.caso && values.caso !== id) return;
  contactSeq += 1;
  const ref: ContactRef = { lid: `17640000000${String(contactSeq).padStart(4, '0')}`, phone: `5699000${String(contactSeq).padStart(4, '0')}` };
  const name = ['Ana', 'Bea', 'Carla', 'Dani', 'Eli', 'Fran', 'Gabi', 'Hilda', 'Inés'][contactSeq - 1] ?? 'Clienta';
  const start = clock.now();
  const entries: Entry[] = [];
  current = { entries, chat: `${ref.lid}@lid`, sentPtr: adapter.sent.length };
  const c = new Clienta(ref, name, entries);
  out(`\n━━━━━━━━ Caso ${id}: ${titulo} ━━━━━━━━`);
  try {
    await run(c);
  } catch (err) {
    out(`  ❌ Error: ${err instanceof Error ? err.message : String(err)}`);
  }
  flush();
  current = null;
  for (const e of entries) out(`  ${when(e.at)}  ${e.line}`);

  const contact = findContactByPhone(db, conn, ref.phone!);
  if (contact) {
    const runs = listRuns(db, conn, contact.id);
    const last = runs.at(-1);
    const tags = listContactTags(db, conn, contact.id);
    const pending = last ? listJobs(db, conn, { runId: last.id, status: 'pending' }) : [];
    out(`  ── Resultado: flujo ${last ? `${last.status}${last.end_reason ? ` (${last.end_reason})` : ''}` : 'no iniciado'}` +
      `${tags.length ? ` | etiquetas: ${tags.join(', ')}` : ''}`);
    for (const j of pending) out(`     pendiente: ${j.step_id ?? j.kind} el ${when(new Date(j.run_at))}`);
  }
  out(`  ── Tiempo simulado: ${duration(clock.now().getTime() - start.getTime())}`);
  await advance(DAY); // separa los casos
}

class Clienta {
  constructor(
    readonly ref: ContactRef,
    readonly name: string,
    private readonly entries: Entry[],
  ) {}

  async dice(text: string): Promise<void> {
    flush();
    this.entries.push({ at: clock.now(), line: `👩 ${this.name.padEnd(7)} ${indent(text)}` });
    await adapter.simulateMessage({ contact: this.ref, text, pushName: this.name });
    flush();
  }

  async envia(file: string): Promise<void> {
    const ext = file.split('.').pop()!.toLowerCase();
    const mimetype = MEDIA[ext]!;
    flush();
    this.entries.push({ at: clock.now(), line: `👩 ${this.name.padEnd(7)} 📎 ${path.basename(file)}` });
    await adapter.simulateMessage({
      contact: this.ref,
      type: mimetype === 'application/pdf' ? 'document' : 'image',
      mimetype,
      ...(mimetype === 'application/pdf' ? { fileName: path.basename(file) } : {}),
      media: readFileSync(file),
      pushName: this.name,
    });
    flush();
  }

  async yo(text: string): Promise<void> {
    flush();
    this.entries.push({ at: clock.now(), line: `🙋 Tú (Yo) ${text}` });
    await adapter.simulateMessage({ contact: self, text, fromMe: true });
    flush();
  }

  /** "Quiero coser" y "sí" a "¿Te lo mando?", hasta la urgencia. */
  async pideTodo(): Promise<void> {
    await this.dice('Hola! Quiero coser 😊');
    await advance(8 * S);
    await this.dice('sí');
    await advance(30 * S);
  }
}

out(`Simulador · conexión "${conn}" · ${conIa ? 'IA real (Claude Haiku 5.5)' : 'sin IA'} · el tiempo avanza artificialmente`);

await caso('a', 'pregunta sin flujo', async (c) => {
  await c.dice('hola, ¿de qué se trata?');
  await advance(30 * S);
});

await caso('b', '"Quiero coser" + "sí" y seguimiento a los 30 min', async (c) => {
  await c.pideTodo();
  await advance(35 * MIN);
});

await caso('c', '"Quiero coser" sin responder: a los 10 min sigue igual con el material', async (c) => {
  await c.dice('Quiero coser');
  await advance(15 * MIN);
});

await caso('j', '"Quiero coser" y responde "no gracias": el flujo se corta', async (c) => {
  await c.dice('Quiero coser');
  await advance(20 * S);
  await c.dice('No, gracias');
  await advance(15 * MIN);
});

await caso('d', 'pregunta antes de "¿Te lo mando?"', async (c) => {
  await c.dice('Quiero coser');
  await advance(3 * S);
  await c.dice('¿los moldes vienen a tamaño real?');
  await advance(2 * MIN);
});

await caso('e', 'pago más tarde, después pide un recordatorio y dice la fecha', async (c) => {
  await c.pideTodo();
  await c.dice('lo veo más tarde');
  await advance(30 * S);
  await c.dice('te transfiero después, ¿me lo recuerdas?');
  await advance(20 * S);
  await c.dice('el viernes en la tarde');
  await advance(20 * S);
});

await caso('f', 'comprobante válido', async (c) => {
  const file = receiptFile('valido');
  if (!file) return out(`  (omitido: pon una captura valido-*.jpg en ${evalDir})`);
  await c.pideTodo();
  await c.envia(file);
  await advance(MIN);
});

await caso('g', 'comprobante dudoso', async (c) => {
  const file = receiptFile('dudoso');
  if (!file) return out(`  (omitido: pon una captura dudoso-*.jpg en ${evalDir})`);
  await c.pideTodo();
  await c.envia(file);
  await advance(MIN);
});

await caso('h', 'algo que la IA no sabe', async (c) => {
  await c.pideTodo();
  await c.dice('¿me pueden coser un bolso por encargo?');
  await advance(30 * S);
});

await caso('i', '#pausa y #bot desde tu chat "Yo"', async (c) => {
  await c.dice('hola');
  await advance(30 * S);
  await c.yo('#pausa');
  await c.yo('1');
  await c.dice('Quiero coser');
  await advance(MIN);
  await c.yo('#bot');
  await c.yo('1');
  await c.dice('Quiero coser');
  await advance(10 * S);
});

const cost = aiCostSince(db, conn, new Date(0));
out(`\nIA: ${cost.calls} llamadas · US$ ${cost.costUsd.toFixed(4)}`);
await manager.stopAll();
db.close();
rmSync(tempMedia, { recursive: true, force: true });
