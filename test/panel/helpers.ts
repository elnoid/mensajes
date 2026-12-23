import { FakeFxSource } from '../../src/ads/fx.js';
import { FakeMetaAdsClient, FakeMetaLogin } from '../../src/ads/fake-client.js';
import type { FastifyInstance } from 'fastify';
import { createConnection } from '../../src/db/repos/connections.js';
import type { DB } from '../../src/db/database.js';
import { createPanelUser, setConnectionOwner } from '../../src/db/repos/panel-users.js';
import { hashPassword } from '../../src/panel/passwords.js';
import { buildPanel } from '../../src/panel/server.js';
import type { PanelOptions } from '../../src/panel/types.js';
import { FakePushSender } from '../../src/push/types.js';
import { liveFromManager } from '../../src/panel/start.js';
import { flowOwnerOf } from '../../src/db/repos/flows.js';
import { loadConnectionSetup } from '../../src/flows/loader.js';
import { FLOWS_DIR } from '../fixtures.js';
import { AiKeys, type KeyCheck } from '../../src/ai/keys.js';
import { FakeIntentClassifier, FakeReplyWriter } from '../../src/ai/fakes.js';
import { setup as setupBot, silentLog } from '../helpers.js';
import { makeDataDir } from '../fixtures.js';

export const CLAVE = 'clave-de-prueba-123';

let hashCache: Promise<string> | null = null;
export function claveHash(): Promise<string> {
  hashCache ??= hashPassword(CLAVE);
  return hashCache;
}

/** Crea una cuenta: administrador por defecto; con `conns` es una cuenta normal dueña de esos números. */
export async function addUser(
  db: DB,
  username: string,
  access: { admin?: boolean; conns?: string[] } = { admin: true },
  status: 'active' | 'pending' = 'active',
) {
  const u = createPanelUser(db, {
    username,
    name: username.toUpperCase(),
    passwordHash: await claveHash(),
    status,
    admin: access.admin ?? false,
    at: new Date(),
  });
  if (status === 'active') {
    for (const id of access.conns ?? []) {
      const r = setConnectionOwner(db, id, u.id);
      if (!r.ok) throw new Error(`no se pudo asignar ${id}: ${r.reason}`);
    }
  }
  return u;
}

/** Cliente con cookie: inicia sesión y guarda el token CSRF de la última página. */
export class Browser {
  cookie = '';
  csrf = '';
  constructor(readonly app: FastifyInstance) {}

  private remember(res: { headers: Record<string, unknown>; body: string }) {
    const set = res.headers['set-cookie'];
    const raw = Array.isArray(set) ? set[0] : (set as string | undefined);
    if (raw) {
      const pair = raw.split(';')[0]!;
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const m = /name="_csrf" value="([^"]+)"/.exec(res.body);
    if (m) this.csrf = m[1]!;
  }

  async get(url: string, headers: Record<string, string> = {}) {
    const res = await this.app.inject({ method: 'GET', url, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...headers } });
    this.remember(res);
    return res;
  }

  async post(url: string, form: Record<string, string | string[]> = {}, opts: { csrf?: boolean; headers?: Record<string, string> } = {}) {
    const body = new URLSearchParams();
    if (opts.csrf !== false && this.csrf) body.append('_csrf', this.csrf);
    for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
    const res = await this.app.inject({
      method: 'POST',
      url,
      payload: body.toString(),
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        host: 'localhost:80',
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...opts.headers,
      },
    });
    this.remember(res);
    return res;
  }

  /** Envía un formulario con archivos (multipart/form-data), como el editor de flujos. */
  async postFiles(url: string, form: Record<string, string>, files: Record<string, { filename: string; data: Buffer }>, opts: { cookie?: boolean } = {}) {
    const boundary = '----prueba' + Math.random().toString(16).slice(2);
    const parts: Buffer[] = [];
    const fields = { ...(this.csrf ? { _csrf: this.csrf } : {}), ...form };
    for (const [k, v] of Object.entries(fields)) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    for (const [k, f] of Object.entries(files)) {
      parts.push(
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"; filename="${f.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        f.data,
        Buffer.from('\r\n'),
      );
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    const res = await this.app.inject({
      method: 'POST',
      url,
      payload: Buffer.concat(parts),
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        host: 'localhost:80',
        ...(this.cookie && opts.cookie !== false ? { cookie: this.cookie } : {}),
      },
    });
    this.remember(res);
    return res;
  }

  async login(username: string, password = CLAVE) {
    const res = await this.post('/login', { usuario: username, clave: password });
    if (res.statusCode === 303) {
      const home = await this.get('/');
      if (home.statusCode === 303) await this.get(String(home.headers.location));
    }
    return res;
  }
}

/**
 * Bot completo (conexiones con WhatsApp falso y flujo de costura) + panel sobre la misma base.
 */
export async function panelWithBot(
  ids: string[] = ['ventas', 'otra'],
  opts: {
    demo?: boolean;
    /** ¿Hay clave de la IA en el servidor? (por defecto, sí) */
    serverKey?: boolean;
    cloudVerifier?: PanelOptions['cloudVerifier'];
    cloudSubscriber?: PanelOptions['cloudSubscriber'];
    updater?: PanelOptions['updater'];
  } = {},
) {
  const { dataDir, cleanup } = makeDataDir(ids);
  const bot = setupBot({ dataDir });
  for (const id of ids) createConnection(bot.db, id, id === 'ventas' ? 'Ventas costura' : id);
  for (const id of ids) await bot.manager.start(id);
  const live = {
    ...liveFromManager(
      bot.manager,
      (id) => {
        try {
          return bot.setupFor(id);
        } catch {
          return undefined;
        }
      },
      1,
      (id) => loadConnectionSetup({ flowsDir: FLOWS_DIR, dataDir }, id, flowOwnerOf(bot.db, id)),
    ),
    simulateScan: (id: string) => bot.adapter(id).simulateStatus('open'),
  };
  // IA de «Probar la IA» (simulada, aparte de la del bot para programarla en cada test).
  const tester = { intents: new FakeIntentClassifier(), replies: new FakeReplyWriter() };
  const aiKeys = new AiKeys({ db: bot.db, dataDir, serverKey: opts.serverKey ?? true });
  /** Respuestas de Anthropic al revisar una clave, en orden (por defecto, 'ok'), y claves aceptadas. */
  const keyCheck: { next: KeyCheck[] } = { next: [] };
  const checkedKeys: string[] = [];
  const metaAds = new FakeMetaAdsClient();
  const metaLogin = new FakeMetaLogin(metaAds.validToken);
  const fx = new FakeFxSource();
  const push = new FakePushSender();
  const app = await buildPanel({
    push,
    db: bot.db,
    log: silentLog,
    clock: bot.clock,
    live,
    dataDir,
    aiTester: tester,
    demo: opts.demo ?? false,
    metaAds,
    fx,
    metaLogin,
    aiKeys,
    aiKeyVerifier: async (key) => keyCheck.next.shift() ?? (checkedKeys.push(key), 'ok'),
    ...(opts.cloudVerifier ? { cloudVerifier: opts.cloudVerifier } : {}),
    ...(opts.cloudSubscriber ? { cloudSubscriber: opts.cloudSubscriber } : {}),
    ...(opts.updater ? { updater: opts.updater } : {}),
  });
  return {
    ...bot,
    app,
    live,
    dataDir,
    tester,
    aiKeys,
    keyCheck,
    checkedKeys,
    metaAds,
    fx,
    metaLogin,
    push,
    async close() {
      await app.close();
      await bot.manager.stopAll();
      cleanup();
    },
  };
}
