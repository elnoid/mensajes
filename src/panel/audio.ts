import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

/**
 * Convierte audios comunes (mp3, m4a, wav, aac, ogg sin opus) al formato de las notas de voz de
 * WhatsApp: OGG Opus, mono, 48 kHz. Usa el ffmpeg que trae el paquete `ffmpeg-static`.
 */

/** Extensiones que el panel convierte; .ogg/.opus ya en Opus se guardan tal cual. .webm es lo que graba Chrome en «Chats». */
const INPUT_FORMAT: Record<string, string> = { '.mp3': 'mp3', '.m4a': 'mov', '.mp4': 'mov', '.wav': 'wav', '.aac': 'aac', '.ogg': 'ogg', '.opus': 'ogg', '.webm': 'matroska' };

export const CONVERTIBLE_AUDIO = /\.(mp3|m4a|mp4|wav|aac|ogg|opus)$/i;

/** ¿Ya es una nota de voz lista para WhatsApp (OGG con Opus adentro)? */
export function isOggOpus(data: Buffer): boolean {
  return data.subarray(0, 4).toString('latin1') === 'OggS' && data.subarray(0, 200).includes('OpusHead');
}

function ffmpegPath(): string | null {
  try {
    const found = createRequire(import.meta.url)('ffmpeg-static') as unknown;
    return typeof found === 'string' ? found : null;
  } catch {
    return null;
  }
}

/** Convierte el audio a OGG Opus. Devuelve los bytes convertidos o un problema legible. */
export async function toVoiceNote(original: string, data: Buffer): Promise<{ data?: Buffer; problem?: string }> {
  const format = INPUT_FORMAT[path.extname(original).toLowerCase()];
  if (!format) return { problem: `«${original}»: las notas de voz tienen que ser .mp3, .m4a, .wav, .aac, .ogg u .opus.` };
  const bin = ffmpegPath();
  if (!bin) return { problem: `«${original}»: no se pudo convertir el audio (falta ffmpeg; corre npm install).` };
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nota-voz-'));
  const input = path.join(dir, 'entrada');
  const output = path.join(dir, 'salida.ogg');
  try {
    writeFileSync(input, data);
    // Solo archivos locales y el formato que dice la extensión: el archivo no puede pedir leer otras cosas.
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-protocol_whitelist', 'file', '-f', format, '-i', input,
      '-vn', '-map_metadata', '-1', '-ac', '1', '-ar', '48000',
      '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', '-t', '1800',
      '-f', 'ogg', output,
    ];
    await new Promise<void>((resolve, reject) => {
      execFile(bin, args, { timeout: 120_000, windowsHide: true }, (err) => (err ? reject(err) : resolve()));
    });
    const out = readFileSync(output);
    if (!isOggOpus(out)) throw new Error('salida inesperada');
    return { data: out };
  } catch {
    return { problem: `«${original}»: no se pudo convertir el audio. Revisa que el archivo se escuche bien.` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
