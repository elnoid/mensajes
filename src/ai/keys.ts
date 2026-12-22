import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { DB } from '../db/database.js';
import { flowOwnerOf, type FlowOwner } from '../db/repos/flows.js';
import { getPanelUser } from '../db/repos/panel-users.js';
import { accountDir } from '../flows/loader.js';
import type { ClaudeClient } from './claude.js';

/**
 * Clave de Anthropic de cada cuenta, en data/cuentas/<cuenta>/anthropic.json (permisos 600). Nunca en
 * git, en la base ni en logs, y no acompaña a un número que pasa a otra cuenta. La clave del servidor
 * (ANTHROPIC_API_KEY en .env) la usan solo los administradores y los números sin dueña.
 */
const FILE = 'anthropic.json';
const KeySchema = z.object({ clave: z.string().min(10), conectadaEl: z.string() });
export type AiKey = z.infer<typeof KeySchema>;

/** Claves normales de la API; las de administración (sk-ant-admin…) no sirven para usar la IA. */
export function looksLikeApiKey(raw: string): boolean {
  return /^sk-ant-[\w-]{10,300}$/.test(raw) && !raw.startsWith('sk-ant-admin');
}

/** "…a1b2": los últimos 4 caracteres, para reconocer la clave sin mostrarla. */
export function keyHint(key: string): string {
  return `…${key.slice(-4)}`;
}

/** Qué dijo Anthropic de una clave: `error` es que no se pudo saber (sin conexión, límite, etc.). */
export type KeyCheck = 'ok' | 'invalida' | 'sin_modelo' | 'error';
export type AiKeyVerifier = (key: string) => Promise<KeyCheck>;

/** Con qué clave funciona la IA de una cuenta: la suya, la del servidor o ninguna. */
export type AiKeySource = 'propia' | 'servidor' | null;

export class AiKeys {
  constructor(private readonly opts: { db: DB; dataDir: string; serverKey: boolean }) {}

  private file(owner: number): string {
    return path.join(accountDir(this.opts.dataDir, owner), FILE);
  }

  /** ¿Puede esta cuenta usar la clave del servidor? */
  usesServerKey(owner: FlowOwner): boolean {
    return owner === null || getPanelUser(this.opts.db, owner)?.is_admin === 1;
  }

  read(owner: FlowOwner): AiKey | null {
    if (owner === null || !existsSync(this.file(owner))) return null;
    try {
      const parsed = KeySchema.safeParse(JSON.parse(readFileSync(this.file(owner), 'utf8')));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  save(owner: number, key: string, now: Date): void {
    const file = this.file(owner);
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ clave: key, conectadaEl: now.toISOString() }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, file);
  }

  remove(owner: number): void {
    rmSync(this.file(owner), { force: true });
  }

  source(owner: FlowOwner): AiKeySource {
    if (this.read(owner)) return 'propia';
    return this.opts.serverKey && this.usesServerKey(owner) ? 'servidor' : null;
  }

  /** ¿Hay con qué pagar la IA de este número? */
  readyFor(connectionId: string): boolean {
    return this.source(flowOwnerOf(this.opts.db, connectionId)) !== null;
  }
}

/**
 * Cliente de Claude de cada número, con la clave de su dueña. Si la clave propia falla no se usa la
 * del servidor: cada cuenta paga solo lo suyo.
 */
export function clientForNumber(
  db: DB,
  keys: AiKeys,
  make: (apiKey: string | null) => ClaudeClient,
): (connectionId: string) => ClaudeClient | null {
  let server: ClaudeClient | null = null;
  const own = new Map<number, { key: string; client: ClaudeClient }>();
  return (connectionId) => {
    const owner = flowOwnerOf(db, connectionId);
    const source = keys.source(owner);
    if (source === 'servidor') return (server ??= make(null));
    const key = owner === null ? null : keys.read(owner)?.clave;
    if (owner === null || !key) return null;
    const cached = own.get(owner);
    if (cached?.key === key) return cached.client;
    const client = make(key);
    own.set(owner, { key, client });
    return client;
  };
}
