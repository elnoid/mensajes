import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { FakeReceiptReader } from '../ai/fakes.js';
import { KeywordIntentClassifier, NoReplyWriter, SimpleWhenParser } from '../ai/simple.js';
import type { Clock } from '../core/clock.js';
import { loadConfig } from '../core/config.js';
import { createLogger } from '../core/logger.js';
import { localDayAt } from '../core/time.js';
import { ConnectionManager } from '../connections/manager.js';
import { openDatabase } from '../db/database.js';
import { setPause } from '../db/repos/chat-state.js';
import { createConnection } from '../db/repos/connections.js';
import { findContactByPhone } from '../db/repos/contacts.js';
import { createPanelUser, setUserConnections } from '../db/repos/panel-users.js';
import { addTag } from '../db/repos/tags.js';
import { loadConnectionSetup, parseFlowFile } from '../flows/loader.js';
import { mediaFiles } from '../flows/schema.js';
import { hashPassword } from '../panel/passwords.js';
import { liveFromManager, startPanel } from '../panel/start.js';
import type { ContactRef } from '../whatsapp/adapter.js';
import { FakeAdapter } from '../whatsapp/fake/fake-adapter.js';

/**
 * Panel con datos de demostración: corre el bot real (flujo de costura, sin IA) sobre un WhatsApp
 * simulado, con clientas inventadas de los últimos 10 días. Base en memoria y carpeta temporal:
 * no toca data/app.db, no conecta teléfonos y nada se envía a WhatsApp.
 *   npm run panel:demo                  → http://127.0.0.1:3000 (usuario demo)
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
for (const f of mediaFiles(flowFile.flow.definition)) writeFileSync(path.join(mediaDir, f), 'demo');
const setup = loadConnectionSetup({ flowsDir: config.flowsDir, dataDir }, CONN);

// ── Bot real sobre WhatsApp simulado ──
const db = openDatabase(':memory:');
createConnection(db, CONN, 'Costura (demo)');
createConnection(db, 'prueba', 'Prueba (demo)');
const realNow = new Date();
const clock = new DemoClock(localDayAt(realNow, -10, 10, 0, TZ));
const log = createLogger('silent');
const receipts = new FakeReceiptReader();
const adapters = new Map<string, FakeAdapter>();
const manager = new ConnectionManager({
  db,
  log,
  clock,
  ai: { intents: new KeywordIntentClassifier(), when: new SimpleWhenParser(), receipts, replies: new NoReplyWriter() },
  random: Math.random,
  schedulerIntervalMs: 0,
  setup: (id) =>
    id === CONN
      ? setup
      : { connectionId: id, flows: [], quiet: undefined, variables: {}, mediaDir: '', configured: false, ai: null },
  factory: (id) => {
    const a = new FakeAdapter(id, { lid: '900000000000001', phone: '56900000001' }, () => clock.now());
    adapters.set(id, a);
    return a;
  },
});
await manager.start(CONN);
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
      await wa.simulateMessage({ contact: ref, type: 'image', mimetype: 'image/jpeg', media: Buffer.from('demo'), pushName: name });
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
  await advance(MIN);
  await dani.dice('el viernes');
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

// ── Desde aquí el tiempo es el real ──
clock.goLive();
manager.heartbeat(CONN);
manager.engine(CONN)!.scheduler.start(1000);

// La conexión "prueba" pide QR (un código de mentira que se renueva cada 20 s, como WhatsApp)
const prueba = adapters.get('prueba')!;
const fakeQr = () => prueba.simulateQr(`DEMO-NO-ES-UN-QR-REAL-${Date.now()}`);
await fakeQr();
const qrTimer = setInterval(() => void fakeQr(), 20_000);

// Cuentas: la tuya de demostración (ve todo) y una solicitud pendiente
const demo = createPanelUser(db, { username: DEMO_USER, name: 'Demo', passwordHash: await hashPassword(DEMO_PASSWORD), status: 'active', at: clock.now() });
setUserConnections(db, demo.id, { all: true, connectionIds: [] });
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
  live: liveFromManager(manager, (id) => (id === CONN ? setup : undefined)),
  dataDir,
  demo: true,
  host: config.panel.host,
  port,
});

out('');
out(`✅ Panel de demostración en http://${config.panel.host}:${port}`);
out(`   Usuario: ${DEMO_USER}   Clave: ${DEMO_PASSWORD}`);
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
