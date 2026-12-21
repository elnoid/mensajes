import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * Credenciales de un número conectado por la API oficial: `data/conexiones/<id>/meta.json`
 * (permisos 600). Como el banco, nunca van en git ni en la base de datos.
 *
 *   { "phone_number_id": "1234567890", "token": "EAAG…", "waba_id": "987654321" }
 *
 * Si el archivo existe, el número se conecta por la API oficial; si no, por QR.
 */
const CredentialsSchema = z.object({
  phone_number_id: z.string().regex(/^\d{5,30}$/, 'phone_number_id: solo dígitos (el «Identificador del número de teléfono» de Meta)'),
  token: z.string().min(20, 'token: falta el token permanente del usuario del sistema'),
  waba_id: z.string().regex(/^\d{5,30}$/).optional(),
});

export type CloudCredentials = { phoneNumberId: string; token: string; wabaId?: string };

export function cloudCredentialsPath(dataDir: string, connectionId: string): string {
  return path.join(dataDir, 'conexiones', connectionId, 'meta.json');
}

/** null si el número no usa la API oficial. Lanza con un mensaje claro si el archivo está mal. */
export function readCloudCredentials(dataDir: string, connectionId: string): CloudCredentials | null {
  const file = cloudCredentialsPath(dataDir, connectionId);
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file}: no es un JSON válido`);
  }
  const parsed = CredentialsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${file}: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) {
    throw new Error(`${file}: tiene el token y lo pueden leer otros usuarios; corre: chmod 600 ${file}`);
  }
  return {
    phoneNumberId: parsed.data.phone_number_id,
    token: parsed.data.token,
    ...(parsed.data.waba_id ? { wabaId: parsed.data.waba_id } : {}),
  };
}

/** Valida lo que se escribe en el panel (mismas reglas que meta.json). */
export function parseCloudCredentials(input: { phoneNumberId: string; token: string; wabaId?: string }):
  | { ok: true; credentials: CloudCredentials }
  | { ok: false; problems: string[] } {
  const parsed = CredentialsSchema.safeParse({
    phone_number_id: input.phoneNumberId.trim(),
    token: input.token.trim(),
    ...(input.wabaId?.trim() ? { waba_id: input.wabaId.trim() } : {}),
  });
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => i.message) };
  return {
    ok: true,
    credentials: {
      phoneNumberId: parsed.data.phone_number_id,
      token: parsed.data.token,
      ...(parsed.data.waba_id ? { wabaId: parsed.data.waba_id } : {}),
    },
  };
}

/** Guarda meta.json con permisos 600 (se escribe aparte y se renombra: nunca queda a medias). */
export function saveCloudCredentials(dataDir: string, connectionId: string, c: CloudCredentials): void {
  const file = cloudCredentialsPath(dataDir, connectionId);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const body = { phone_number_id: c.phoneNumberId, token: c.token, ...(c.wabaId ? { waba_id: c.wabaId } : {}) };
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** Borra el token guardado: el número vuelve a conectarse por QR. */
export function removeCloudCredentials(dataDir: string, connectionId: string): void {
  rmSync(cloudCredentialsPath(dataDir, connectionId), { force: true });
}

/** Para el panel: si el número va por la API, sus datos (sin lanzar si meta.json está mal). */
export function cloudInfo(dataDir: string, connectionId: string): { cloud: false } | { cloud: true; credentials: CloudCredentials | null; problem?: string } {
  if (!existsSync(cloudCredentialsPath(dataDir, connectionId))) return { cloud: false };
  try {
    return { cloud: true, credentials: readCloudCredentials(dataDir, connectionId) };
  } catch (err) {
    return { cloud: true, credentials: null, problem: err instanceof Error ? err.message : String(err) };
  }
}
