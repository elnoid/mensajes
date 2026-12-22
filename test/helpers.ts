import { ClaudeService } from '../src/ai/claude.js';
import { ClaudeIntentClassifier, ClaudeWhenParser } from '../src/ai/claude-intents.js';
import { ClaudeReceiptReader } from '../src/ai/claude-receipts.js';
import { ClaudeReplyWriter } from '../src/ai/claude-replies.js';
import {
  FakeClaudeClient,
  FakeIntentClassifier,
  FakeReceiptReader,
  FakeReplyWriter,
  FakeWhenParser,
} from '../src/ai/fakes.js';
import type { AiServices } from '../src/ai/types.js';
import { FakeClock } from '../src/core/clock.js';
import { createLogger } from '../src/core/logger.js';
import { ConnectionManager } from '../src/connections/manager.js';
import { type DB, openDatabase } from '../src/db/database.js';
import { loadConnectionSetup } from '../src/flows/loader.js';
import { flowOwnerOf } from '../src/db/repos/flows.js';
import { FakeAdapter } from '../src/whatsapp/fake/fake-adapter.js';
import { FLOWS_DIR } from './fixtures.js';

export const silentLog = createLogger('silent');

/** 2026-12-01 12:00 en Santiago (UTC-3 en verano). */
export const MEDIODIA = '2026-12-01T15:00:00Z';

export type SetupOptions = {
  db?: DB;
  clock?: FakeClock;
  /** Carpeta de datos con config.json, banco.txt y media (ver fixtures.makeDataDir). */
  dataDir?: string;
  timeScale?: number;
  /** Azar de las pausas humanizadas (0,5 = pausa exacta). */
  random?: () => number;
  /** Usa los servicios de Claude reales (intención, fecha, comprobante, respuestas) sobre este cliente simulado. */
  claude?: FakeClaudeClient;
  /** ¿Tiene clave la dueña del número? (por defecto, sí) */
  aiReady?: (connectionId: string) => boolean;
};

/**
 * Base en memoria + gestor con adaptadores falsos, reloj falso e IA falsa.
 * `adapters` se llena al arrancar cada conexión. El programador no corre solo:
 * el tiempo avanza con `advance(ms)`.
 */
export function setup(opts: SetupOptions = {}) {
  const db = opts.db ?? openDatabase(':memory:');
  const clock = opts.clock ?? new FakeClock(MEDIODIA);
  const ai = {
    intents: new FakeIntentClassifier(),
    receipts: new FakeReceiptReader(),
    when: new FakeWhenParser(),
    replies: new FakeReplyWriter(),
  };
  const services: AiServices | null = opts.claude
    ? (() => {
        const service = new ClaudeService({ db, client: opts.claude!, clock, log: silentLog });
        return {
          intents: new ClaudeIntentClassifier(service),
          when: new ClaudeWhenParser(service),
          receipts: new ClaudeReceiptReader(service),
          replies: new ClaudeReplyWriter(service),
        };
      })()
    : null;
  const adapters = new Map<string, FakeAdapter>();
  const dataDir = opts.dataDir;
  // Una sola configuración por conexión, compartida con el panel (como en src/index.ts).
  const setups = new Map<string, ReturnType<typeof loadConnectionSetup>>();
  const setupFor = (id: string) => {
    if (!setups.has(id)) setups.set(id, loadConnectionSetup({ flowsDir: FLOWS_DIR, dataDir: dataDir! }, id, flowOwnerOf(db, id)));
    return setups.get(id)!;
  };
  const manager = new ConnectionManager({
    db,
    log: silentLog,
    clock,
    ai: services ?? ai,
    ...(opts.aiReady ? { aiReady: opts.aiReady } : {}),
    random: opts.random ?? (() => 0.5), // 0,5 = pausas exactamente en su valor base
    schedulerIntervalMs: 0,
    ...(opts.timeScale ? { timeScale: opts.timeScale } : {}),
    ...(dataDir ? { setup: setupFor } : {}),
    factory: (id) => {
      const a = new FakeAdapter(id, { lid: `9${id.length}0000000001`, phone: `5690000000${id.length}` }, () => clock.now());
      adapters.set(id, a);
      return a;
    },
  });

  /** Avanza el reloj ejecutando cada job justo a su hora, como en tiempo real. */
  async function advance(ms: number): Promise<void> {
    const target = clock.now().getTime() + ms;
    for (;;) {
      const next = manager.nextRunAt();
      if (!next || next.getTime() > target) break;
      if (next.getTime() > clock.now().getTime()) clock.set(next);
      for (const id of manager.connectionIds()) await manager.runDue(id);
    }
    if (target > clock.now().getTime()) clock.set(new Date(target));
    for (const id of manager.connectionIds()) await manager.runDue(id);
  }

  return { db, manager, adapters, adapter: (id: string) => adapters.get(id)!, clock, ai, advance, setupFor };
}

export const CLIENTA = { lid: '176400000000001', phone: '56911111111' };
export const CLIENTA2 = { lid: '176400000000002', phone: '56922222222' };
