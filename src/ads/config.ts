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
  /** Pesos chilenos por unidad de la moneda de la cuenta publicitaria (1 si ya está en pesos). */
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
