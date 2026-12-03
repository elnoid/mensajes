import argon2 from 'argon2';
import { z } from 'zod';

/**
 * Contraseñas del panel: argon2id con los parámetros por defecto de la librería
 * (64 MiB, 3 pasadas, 4 hilos). Nunca se guarda ni se registra la clave en texto.
 */
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;

export const UsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,32}$/, 'usuario: de 3 a 32 letras minúsculas, dígitos, punto, guion o guion bajo');

export const PasswordSchema = z
  .string()
  .min(MIN_PASSWORD, `la clave debe tener al menos ${MIN_PASSWORD} caracteres`)
  .max(MAX_PASSWORD, `la clave puede tener hasta ${MAX_PASSWORD} caracteres`);

export const DisplayNameSchema = z.string().trim().min(1, 'escribe tu nombre').max(80, 'nombre demasiado largo');

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

/** Hash de una clave al azar: se verifica contra él cuando el usuario no existe (mismo tiempo de respuesta). */
let dummyHash: Promise<string> | null = null;

export async function verifyPassword(hash: string | null, password: string): Promise<boolean> {
  dummyHash ??= hashPassword(`no-existe-${Math.random()}`);
  const target = hash ?? (await dummyHash);
  try {
    const ok = await argon2.verify(target, password);
    return hash !== null && ok;
  } catch {
    return false;
  }
}
