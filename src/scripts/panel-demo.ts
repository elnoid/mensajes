import { FakePushSender } from '../push/types.js';
import { deflateSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { FakeReceiptReader, FakeReplyWriter } from '../ai/fakes.js';
import { AiKeys } from '../ai/keys.js';
import { KeywordIntentClassifier } from '../ai/simple.js';
import type { PlanInput, ReplyInput, ReplyPlan, ReplyResult, ReplyWriter } from '../ai/types.js';
import type { Clock } from '../core/clock.js';
import { loadConfig } from '../core/config.js';
import { createLogger } from '../core/logger.js';
import { localDayAt } from '../core/time.js';
import { ConnectionManager } from '../connections/manager.js';
import { openDatabase } from '../db/database.js';
import { insertAiCall } from '../db/repos/ai-calls.js';
import { savePanelAiContext, syncAiContextFromFile } from '../db/repos/ai-contexts.js';
import { setPause } from '../db/repos/chat-state.js';
import { createConnection } from '../db/repos/connections.js';
import { flowOwnerOf } from '../db/repos/flows.js';
import { findContactByPhone } from '../db/repos/contacts.js';
import { createPanelUser, setConnectionOwner } from '../db/repos/panel-users.js';
import { addTag } from '../db/repos/tags.js';
import { accountDir, loadConnectionSetup, parseFlowFile } from '../flows/loader.js';
import { insertAdReferral } from '../db/repos/ad-referrals.js';
import { saveMetaConfig } from '../ads/config.js';
import { FakeFxSource } from '../ads/fx.js';
import { FakeMetaAdsClient, FakeMetaLogin } from '../ads/fake-client.js';
import { dayKey } from '../panel/html.js';
import { setSalesGoal } from '../db/repos/sales-goals.js';
import { mediaFiles } from '../flows/schema.js';
import { hashPassword } from '../panel/passwords.js';
import { liveFromManager, startPanel } from '../panel/start.js';
import type { ContactRef } from '../whatsapp/adapter.js';
import { FakeAdapter } from '../whatsapp/fake/fake-adapter.js';

/**
 * Panel con datos de demostración: corre el bot real (flujo de costura, IA simulada que nunca llama a la API) sobre un WhatsApp
 * simulado, con clientas inventadas de los últimos 10 días. Base en memoria y carpeta temporal:
 * no toca data/app.db, no conecta teléfonos y nada se envía a WhatsApp.
 *   npm run panel:demo                  → http://127.0.0.1:3000 (usuario demo = administrador; vale = cuenta normal)
 *   npm run panel:demo -- --puerto 3001
 */
const out = (line = ''): void => void process.stdout.write(`${line}\n`);
const { values } = parseArgs({ options: { puerto: { type: 'string' } } });
const config = loadConfig();
const port = values.puerto ? Number(values.puerto) : config.panel.port || 3000;
const TZ = 'America/Santiago';
const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const DEMO_USER = 'demo';
const DEMO_PASSWORD = 'demo-panel-2026';
const NORMAL_USER = 'vale';

/** «Probar la IA» en la demo: una respuesta inventada que repite la pregunta (nunca llama a la API). */
class DemoReplyWriter implements ReplyWriter {
  /** Simulado: precio y pago los responde el flujo; un reclamo lo detiene; el resto, al final. */
  async plan(input: PlanInput): Promise<ReplyPlan> {
    const last = [...input.history].reverse().find((l) => l.from === 'clienta')?.text ?? '';
    if (/estafa|reclamo|esper/i.test(last)) return 'ahora';
    return /cu[aá]nto|precio|vale|pago|^s[ií]\b|gracias/i.test(last) ? 'flujo' : 'al_final';
  }

  async write(input: ReplyInput): Promise<ReplyResult> {
    const last = [...input.history].reverse().find((l) => l.from === 'clienta')?.text ?? '';
    const human = /env[ií]o|impreso|clase|persona/i.test(last);
    return {
      respond: true,
      reply: human
        ? 'Déjame revisarlo y te cuento 🤍 (respuesta simulada de la demo)'
        : `(Respuesta simulada de la demo) Aquí la IA contestaría a «${last.slice(0, 80)}» con tu contexto 🤍`,
      needsHuman: human,
      humanReason: human ? 'pregunta algo que no está en el contexto (demo)' : null,
      replyTo: [...input.history].reverse().find((l) => l.from === 'clienta')?.id ?? null,
    };
  }
}

/** Reloj simulado mientras se arma la historia; después sigue la hora real. */
class DemoClock implements Clock {
  private fake: number | null;
  constructor(start: Date) {
    this.fake = start.getTime();
  }
  now(): Date {
    return new Date(this.fake ?? Date.now());
  }
  set(d: Date): void {
    if (this.fake !== null) this.fake = d.getTime();
  }
  goLive(): void {
    this.fake = null;
  }
  async sleep(ms: number): Promise<void> {
    if (this.fake !== null) this.fake += Math.max(0, ms);
    else await new Promise((r) => setTimeout(r, ms));
  }
}

// ── Archivos de muestra para la vista previa del editor (imagen y audio de verdad, sin depender de nada) ──
function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** PNG con un degradado violeta (el navegador lo reconoce por su contenido, aunque se llame .jpg). */
function demoPng(w: number, h: number): Buffer {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    rows[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      rows[o] = 109 + Math.round((x / w) * 100);
      rows[o + 1] = 79 + Math.round((y / h) * 90);
      rows[o + 2] = 216;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** WAV con dos tonos suaves. */
function demoWav(seconds: number): Buffer {
  const rate = 8000;
  const n = Math.round(rate * seconds);
  const buf = Buffer.alloc(44 + n);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + n, 4);
  buf.write('WAVEfmt ', 8, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.min(1, t * 8, (seconds - t) * 8);
    const f = t < seconds / 2 ? 523 : 659;
    buf[44 + i] = 128 + Math.round(60 * env * Math.sin(2 * Math.PI * f * t));
  }
  return buf;
}

// ── Configuración local temporal: flujo real de flows/, banco y archivos de mentira ──
const CONN = 'costura';
const dataDir = mkdtempSync(path.join(tmpdir(), 'mensajes-demo-'));
const confDir = path.join(dataDir, 'conexiones', CONN);
const mediaDir = path.join(dataDir, 'media', CONN);
mkdirSync(confDir, { recursive: true });
mkdirSync(mediaDir, { recursive: true });
writeFileSync(path.join(confDir, 'config.json'), JSON.stringify({ flujos: ['costura'], silencio: '22:00-09:00' }));
writeFileSync(path.join(confDir, 'banco.txt'), 'Banco de Demostración\nTitular Demo\nRUT 11.111.111-1');
const flowFile = parseFlowFile(path.join(config.flowsDir, 'costura.json'));
if (!flowFile.flow) throw new Error(flowFile.problems.join('\n'));
for (const f of mediaFiles(flowFile.flow.definition)) {
  const data = /\.(jpe?g|png|webp)$/i.test(f) ? demoPng(480, 320) : /\.(ogg|opus|mp3|m4a|aac)$/i.test(f) ? demoWav(1.6) : 'demo';
  writeFileSync(path.join(mediaDir, f), data);
}

// ── Bot real sobre WhatsApp simulado ──
const db = openDatabase(':memory:');
createConnection(db, CONN, 'Costura (demo)');
createConnection(db, 'respaldo', 'Respaldo (demo)');
createConnection(db, 'prueba', 'Prueba (demo)');
const realNow = new Date();

// Cuentas: la tuya de demostración (administrador, dueño de Costura y Respaldo), una cuenta normal
// con su número (para ver el panel como lo ve ella) y un número sin dueña por asignar
const demoHash = await hashPassword(DEMO_PASSWORD);
const demo = createPanelUser(db, { username: DEMO_USER, name: 'Demo', passwordHash: demoHash, status: 'active', admin: true, at: realNow });
setConnectionOwner(db, CONN, demo.id);
setConnectionOwner(db, 'respaldo', demo.id);
const vale = createPanelUser(db, { username: NORMAL_USER, name: 'Vale', passwordHash: demoHash, status: 'active', at: realNow });
setConnectionOwner(db, 'prueba', vale.id);
// Prompt de la IA del flujo de costura de la cuenta demo (versión 1, del archivo); Vale no tiene prompts.
syncAiContextFromFile(db, demo.id, 'costura', readFileSync(path.resolve('prompts', 'costura.md'), 'utf8').replace(/\r\n?/g, '\n').trimEnd());
createConnection(db, 'tienda', 'Tienda (demo)');
const setup = loadConnectionSetup({ flowsDir: config.flowsDir, dataDir }, CONN, demo.id);
// Los demás números (también los que se agregan en el panel) usan el banco y los archivos de su cuenta.
const setups = new Map([[CONN, setup]]);
const setupFor = (id: string) => {
  if (!setups.has(id)) setups.set(id, loadConnectionSetup({ flowsDir: config.flowsDir, dataDir }, id, flowOwnerOf(db, id)));
  return setups.get(id)!;
};
const clock = new DemoClock(localDayAt(realNow, -10, 10, 0, TZ));
const log = createLogger('silent');
const receipts = new FakeReceiptReader();
const adapters = new Map<string, FakeAdapter>();
const manager = new ConnectionManager({
  db,
  log,
  clock,
  // IA simulada: nunca llama a la API (la que responde preguntas libres decide no responder).
  ai: { intents: new KeywordIntentClassifier(), receipts, replies: new FakeReplyWriter() },
  random: Math.random,
  schedulerIntervalMs: 0,
  setup: setupFor,
  // Costura ya está vinculada; cualquier otro número (también los que se agregan en el panel) pide QR.
  factory: (id) => {
    const n = adapters.size + 1;
    const a = new FakeAdapter(id, { lid: `90000000000000${n}`, phone: `5690000000${n}` }, () => clock.now(), id === CONN ? 'open' : 'qr');
    adapters.set(id, a);
    return a;
  },
});
await manager.start(CONN);
await manager.start('respaldo');
await manager.start('prueba');
const wa = adapters.get(CONN)!;

async function advanceTo(target: Date): Promise<void> {
  for (;;) {
    const next = manager.nextRunAt();
    if (!next || next > target) break;
    if (next > clock.now()) clock.set(next);
    await manager.runDue(CONN);
  }
  if (target > clock.now()) clock.set(target);
  await manager.runDue(CONN);
}
const advance = (ms: number) => advanceTo(new Date(clock.now().getTime() + ms));

let seq = 0;
function clienta(name: string): { ref: ContactRef; dice: (t: string) => Promise<void>; comprobante: (v: 'valid' | 'doubtful') => Promise<void> } {
  seq += 1;
  const ref = { lid: `17640000${String(seq).padStart(7, '0')}`, phone: `5699${String(1000000 + seq * 7919).slice(-7)}` };
  return {
    ref,
    dice: async (text) => {
      await wa.simulateMessage({ contact: ref, text, pushName: name });
    },
    comprobante: async (status) => {
      receipts.next.push(
        status === 'valid'
          ? { status: 'valid', amount: [3000, 5000, 10000][seq % 3]!, recipientMatch: 'rut', reason: 'demo' }
          : { status: 'doubtful', amount: 2000, reason: 'el RUT del destinatario no coincide (demo)' },
      );
      await wa.simulateMessage({ contact: ref, type: 'image', mimetype: 'image/jpeg', media: demoPng(360, 480), pushName: name });
    },
  };
}

/** Escenario que empieza `day` días atrás a la hora indicada. */
async function at(day: number, hour: number, minute: number, run: () => Promise<void>): Promise<void> {
  await advanceTo(localDayAt(realNow, -day, hour, minute, TZ));
  await run();
}

out('Armando datos de demostración…');
const ana = clienta('Ana Pérez');
const bea = clienta('Bea Soto');
const carla = clienta('Carla Muñoz');
const dani = clienta('Daniela Rojas');
const eli = clienta('Eli 🌸');
const fran = clienta('Francisca');
const gabi = clienta('Gabi González');
const hilda = clienta('Hilda');
const ines = clienta('Inés Vidal');
const jose = clienta('Josefina');
const karen = clienta('Karen L.');
const lore = clienta('Lorena');

await at(9, 10, 5, async () => {
  await ana.dice('Hola! Quiero coser');
  await advance(40 * S);
  await ana.dice('sí, porfa');
  await advance(2 * H);
  await ana.comprobante('valid');
});
await at(9, 11, 30, async () => {
  await bea.dice('Quiero coser 🧵');
});
await at(8, 15, 0, async () => {
  await carla.dice('quiero coser');
  await advance(30 * S);
  await carla.dice('si');
  await advance(H);
  await carla.dice('no me interesa, gracias');
});
await at(6, 19, 20, async () => {
  await dani.dice('Hola, quiero coser!');
  await advance(MIN);
  await dani.dice('sí');
  await advance(10 * MIN);
  await dani.dice('pago más tarde');
});
await at(5, 12, 0, async () => {
  await eli.dice('Quiero coser');
  await advance(MIN);
  await eli.dice('Sii');
  await advance(40 * MIN);
  await eli.dice('ya pagué');
});
await at(4, 9, 40, async () => {
  await fran.dice('Quiero coser');
  await advance(MIN);
  await fran.dice('sí');
  await advance(3 * H);
  await fran.comprobante('doubtful');
});
await at(3, 16, 10, async () => {
  await gabi.dice('Hola! ¿venden telas?');
});
await at(2, 10, 15, async () => {
  await hilda.dice('Quiero coser');
  await advance(MIN);
  await hilda.dice('sí');
  await advance(5 * H);
  await hilda.comprobante('valid');
});
await at(1, 18, 0, async () => {
  await ines.dice('quiero coser porfa');
  await advance(MIN);
  await ines.dice('si me interesa');
  await advance(2 * H);
});
await at(1, 20, 30, async () => {
  await jose.dice('Quiero coser');
  await advance(MIN);
  await jose.dice('sí');
});
const today = localDayAt(realNow, 0, 9, 30, TZ);
if (today < realNow) {
  await at(0, 9, 30, async () => {
    await karen.dice('Quiero coser');
  });
}
await advanceTo(new Date(realNow.getTime() - 20 * MIN));
await lore.dice('Hola! Quiero coser 😊');
await advanceTo(realNow);

// Etiquetas y pausa puestas "a mano"
const contact = (c: { ref: ContactRef }) => findContactByPhone(db, CONN, c.ref.phone!)!;
addTag(db, CONN, contact(ana).id, 'clienta frecuente', clock.now());
addTag(db, CONN, contact(gabi).id, 'consulta', clock.now());
setPause(db, CONN, contact(gabi).id, new Date(realNow.getTime() + 20 * H), 'panel: demo', clock.now());

// Anuncio de origen (Click to WhatsApp) de varias clientas, en su primer mensaje.
for (const [c, ad] of [[ana, '9001'], [bea, '9001'], [carla, '9002'], [dani, '9001'], [eli, '9002'], [hilda, '9001'], [jose, '9002'], [lore, '9001']] as const) {
  const id = contact(c).id;
  const first = db.prepare('SELECT wa_message_id, wa_timestamp FROM messages WHERE connection_id = ? AND contact_id = ? ORDER BY wa_timestamp LIMIT 1').get(CONN, id) as
    | { wa_message_id: string; wa_timestamp: string }
    | undefined;
  if (!first) continue;
  const title = ad === '9001' ? 'Aprende a coser desde cero' : 'Lo que dicen nuestras alumnas';
  insertAdReferral(db, { connectionId: CONN, contactId: id, waMessageId: first.wa_message_id, ad: { id: ad, title }, at: new Date(first.wa_timestamp) });
}

// ── Desde aquí el tiempo es el real ──
clock.goLive();
manager.heartbeat(CONN);
manager.engine(CONN)!.scheduler.start(1000);

// IA: el flujo de costura de la cuenta demo tiene una segunda versión del prompt, editada en el panel,
// y Vale no tiene prompts. Gasto de IA inventado de los últimos días.
savePanelAiContext(
  db,
  demo.id,
  'costura',
  'Taller de costura online (demostración).\n\nEn este flujo la clienta ya recibió el valor y los datos para transferir:\n{{banco}}\n\nResponde dudas sobre el pago y el acceso al curso. Si pregunta por otra cosa, dile que la ayudará una persona.',
  demo.id,
);
// Meta del día de la cuenta demo (el Resumen muestra cuánto lleva hoy).
setSalesGoal(db, demo.id, { kind: 'monto', value: 10000 }, demo.id, clock.now());

// Meta Ads simulado: la cuenta demo tiene conectada una cuenta publicitaria con dos anuncios y gasto
// inventado de los últimos 40 días (la cuenta de Vale no lo tiene conectado).
const metaAds = new FakeMetaAdsClient();
metaAds.info = { id: 'act_100200300', name: 'Costura (demo)', currency: 'CLP', timezone: 'America/Santiago' };
metaAds.validToken = 'token-demo-no-real';
for (let i = 0; i < 40; i++) {
  const day = dayKey(new Date(realNow.getTime() - i * 24 * H), 'America/Santiago');
  metaAds.rows.push(
    { day, adId: '9001', adName: 'Video tutorial', campaignId: '7001', campaignName: 'Costura invierno', spend: 300 + ((i * 37) % 250) },
    { day, adId: '9002', adName: 'Carrusel testimonios', campaignId: '7001', campaignName: 'Costura invierno', spend: 150 + ((i * 53) % 200) },
  );
}
// «Conectar con Facebook» simulado: vuelve al panel sin salir a Facebook y comparte dos cuentas
// publicitarias (una en dólares, para ver la conversión). Se prueba con la cuenta de Vale.
metaAds.accounts = [
  metaAds.info,
  { id: 'act_400500600', name: 'Tienda (dólares)', currency: 'USD', timezone: 'America/Santiago', active: true },
];
const fx = new FakeFxSource();
fx.closes.USD = [{ day: dayKey(realNow, 'America/Santiago'), clp: 952.3 }];
const metaLogin = new FakeMetaLogin(metaAds.validToken);
saveMetaConfig(accountDir(dataDir, demo.id), {
  cuenta: 'act_100200300',
  token: metaAds.validToken,
  nombre: metaAds.info.name,
  moneda: 'CLP',
  zona: 'America/Santiago',
  pesosPorUnidad: 1,
  conectadaEl: new Date(realNow.getTime() - 40 * 24 * H).toISOString(),
});
for (let i = 0; i < 36; i++) {
  insertAiCall(db, {
    connectionId: i % 6 === 0 ? 'respaldo' : CONN,
    contactId: null,
    kind: i % 4 === 0 ? 'receipt' : i % 3 === 0 ? 'intent' : 'reply',
    model: 'claude-haiku-5-5',
    inputTokens: 1800,
    outputTokens: 140,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: i % 4 === 0 ? 0.0041 : 0.0024,
    outcome: 'ok',
    at: new Date(realNow.getTime() - (i * 7 + 3) * H),
  });
}

// Los números sin vincular muestran un QR de mentira que se renueva cada 20 s, como en WhatsApp
for (const a of adapters.values()) if (a.status === 'qr') await a.simulateQr(a.nextQr());
const qrTimer = setInterval(() => {
  for (const a of adapters.values()) if (a.status === 'qr') void a.simulateQr(a.nextQr());
}, 20_000);

// Una solicitud pendiente, para ver «Cuentas»
createPanelUser(db, {
  username: 'leo',
  name: 'Leo',
  passwordHash: await hashPassword(`no-se-usa-${Math.random()}`),
  status: 'pending',
  requestNote: 'Hola, soy Leo (solicitud de demostración)',
  at: clock.now(),
});

const app = await startPanel({
  db,
  log,
  clock,
  live: {
    ...liveFromManager(manager, (id) => setups.get(id), 1, (id) =>
      loadConnectionSetup({ flowsDir: config.flowsDir, dataDir }, id, flowOwnerOf(db, id)),
    ),
    simulateScan: async (id) => {
      const a = adapters.get(id);
      if (a?.status === 'qr') await a.simulateStatus('open');
    },
  },
  dataDir,
  push: new FakePushSender(),
  aiKeys: new AiKeys({ db, dataDir, serverKey: true }),
  // Clave simulada: acepta cualquiera que no termine en «mala».
  aiKeyVerifier: async (key) => (key.endsWith('mala') ? 'invalida' : 'ok'),
  metaAds,
  fx,
  metaLogin,
  aiTester: { intents: new KeywordIntentClassifier(), replies: new DemoReplyWriter() },
  demo: true,
  host: config.panel.host,
  port,
});

out('');
out(`✅ Panel de demostración en http://${config.panel.host}:${port}`);
out(`   Administrador: usuario ${DEMO_USER}   clave ${DEMO_PASSWORD}`);
out(`   Cuenta normal:  usuario ${NORMAL_USER}   clave ${DEMO_PASSWORD} (ve solo su número)`);
out('   Datos inventados (nada llega a WhatsApp). Ctrl+C para cerrar; al cerrar se borra todo.');

const shutdown = async (): Promise<void> => {
  clearInterval(qrTimer);
  await app.close();
  await manager.stopAll();
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
