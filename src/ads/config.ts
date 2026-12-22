import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * Conexión de una cuenta del panel con su cuenta publicitaria de Meta, en
 * data/cuentas/<cuenta>/meta.json (solo la dueña del archivo puede leerlo). Nunca en git ni en la base.
 */
const MetaConfigSchema = z.object({
  cuenta: z.string().regex(/^act_\d+$/),
  token: z.string().min(10),
  nombre: z.string(),
  moneda: z.string(),
  zona: z.string(),
  /** Pesos por unidad de la moneda al conectar (1 si está en pesos): solo se usa si no hay ningún valor guardado (`fx.ts`). */
  pesosPorUnidad: z.number().positive(),
  conectadaEl: z.string(),
});
export type MetaConfig = z.infer<typeof MetaConfigSchema>;

const FILE = 'meta.json';

export function readMetaConfig(accountDirPath: string): MetaConfig | null {
  const file = path.join(accountDirPath, FILE);
  if (!existsSync(file)) return null;
  try {
    const parsed = MetaConfigSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveMetaConfig(accountDirPath: string, cfg: MetaConfig): void {
  mkdirSync(accountDirPath, { recursive: true });
  const file = path.join(accountDirPath, FILE);
  writeFileSync(file, `${JSON.stringify(MetaConfigSchema.parse(cfg), null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function removeMetaConfig(accountDirPath: string): void {
  rmSync(path.join(accountDirPath, FILE), { force: true });
}

/** "…a1b2": los últimos 4 caracteres, para reconocer el token sin mostrarlo. */
export function tokenHint(token: string): string {
  return `…${token.slice(-4)}`;
}

/**
 * Token recién entregado por «Conectar con Facebook», mientras la persona elige la cuenta
 * publicitaria (data/cuentas/<cuenta>/meta-pendiente.json, permisos 600). Vence a los 30 minutos.
 */
const PENDING_FILE = 'meta-pendiente.json';
export const PENDING_MAX_AGE_MS = 30 * 60_000;
const PendingSchema = z.object({ token: z.string().min(10), creadoEl: z.string() });

export function savePendingToken(accountDirPath: string, token: string, now: Date): void {
  mkdirSync(accountDirPath, { recursive: true });
  const file = path.join(accountDirPath, PENDING_FILE);
  writeFileSync(file, `${JSON.stringify({ token, creadoEl: now.toISOString() })}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** El token pendiente si sigue vigente (si venció, se borra y devuelve null). */
export function readPendingToken(accountDirPath: string, now: Date): string | null {
  const file = path.join(accountDirPath, PENDING_FILE);
  if (!existsSync(file)) return null;
  try {
    const p = PendingSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    const age = now.getTime() - Date.parse(p.creadoEl);
    if (age >= 0 && age < PENDING_MAX_AGE_MS) return p.token;
  } catch {
    // archivo dañado: se descarta
  }
  removePendingToken(accountDirPath);
  return null;
}

export function removePendingToken(accountDirPath: string): void {
  rmSync(path.join(accountDirPath, PENDING_FILE), { force: true });
}
