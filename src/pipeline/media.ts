import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getMessageByWaId, setMessageMediaPath } from '../db/repos/messages.js';
import type { IncomingMessage } from '../whatsapp/adapter.js';
import type { ConnectionRuntime } from './runtime.js';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'video/mp4': 'mp4',
};

function extensionFor(mimetype: string): string {
  return EXTENSIONS[mimetype.split(';')[0]!.trim().toLowerCase()] ?? 'bin';
}

/** Descarga un archivo recibido, lo guarda en data/media/<número>/recibidos/ y lo anota en messages. */
export async function saveIncomingMedia(
  rt: ConnectionRuntime,
  receivedDir: string,
  msg: IncomingMessage,
): Promise<{ data: Buffer; mimetype: string } | null> {
  const data = await rt.adapter.downloadMedia(msg).catch(() => null);
  if (!data) return null;
  const mimetype = msg.mimetype ?? (msg.type === 'image' ? 'image/jpeg' : 'application/octet-stream');
  if (receivedDir) {
    try {
      await mkdir(receivedDir, { recursive: true });
      const file = path.join(receivedDir, `${msg.id.replace(/[^A-Za-z0-9_-]/g, '_')}.${extensionFor(mimetype)}`);
      await writeFile(file, data);
      setMessageMediaPath(rt.db, rt.connectionId, msg.id, file);
    } catch (err) {
      rt.log.warn({ err, messageId: msg.id }, 'no se pudo guardar el archivo recibido');
    }
  }
  return { data, mimetype };
}

/** Guarda el archivo de cualquier mensaje para verlo en «Chats», si el flujo no lo guardó ya como comprobante. */
export async function keepIncomingMedia(rt: ConnectionRuntime, receivedDir: string, msg: IncomingMessage): Promise<void> {
  if (!receivedDir || msg.type === 'text' || msg.type === 'other') return;
  const row = getMessageByWaId(rt.db, rt.connectionId, msg.id);
  if (row && !row.media_path) await saveIncomingMedia(rt, receivedDir, msg);
}
