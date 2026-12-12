import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { zonedToUtc } from '../core/time.js';
import { parsePanelCsv, parsePanelJson } from './panel-export.js';

/**
 * Lee los chats exportados desde WhatsApp («Más > Exportar chat», sin archivos o con archivos): el
 * `.txt` de Android o el `_chat.txt` dentro del `.zip` de iPhone. Solo texto: la media llega como
 * "[imagen]", "[nota de voz]", etc., igual que la ve la IA en el bot.
 */
/** `auto`: se sabe si lo mandó el flujo (exportación del panel); si falta, se deduce por el texto. */
export type ExportMessage = { sender: string; text: string; at: Date; auto?: boolean };
/** `business`: quién es el negocio en este chat, cuando se sabe (exportación del panel). */
export type ExportChat = { file: string; messages: ExportMessage[]; business?: string };

// Android: "12/11/24, 14:05 - Ana: hola" · iPhone: "[12/11/24, 14:05:33] Ana: hola" (también con "p. m.").
const LINE =
  /^\[?(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap])\.?\s?m\.?)?\]?\s*(?:-\s+)?(.*)$/i;
const INVISIBLE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const SYSTEM =
  /cifrados de extremo a extremo|end-to-end encrypted|cambió tu código de seguridad|security code changed|es un contacto|creó el grupo|se unió|mensajes temporales/i;

/** Mensajes de media y eliminados, como los describe el bot ("[imagen]", "[nota de voz]"…). */
export function describeExportText(text: string): string {
  const t = text.trim();
  const attached = /^<?(?:adjunto|attached):\s*(.+?)>?$/i.exec(t) ?? /^(.+?)\s+\((?:archivo adjunto|file attached)\)$/i.exec(t);
  const file = attached?.[1]?.trim() ?? '';
  const name = file || t;
  if (/sticker omitido|sticker omitted|STK-|-STICKER-/i.test(name)) return '[sticker]';
  if (/imagen omitida|image omitted|-PHOTO-|^IMG-|\.(jpe?g|png|heic)$/i.test(name)) return '[imagen]';
  if (/audio omitido|audio omitted|-AUDIO-|^PTT-|^AUD-|\.(opus|ogg|m4a|mp3|aac)$/i.test(name)) return '[nota de voz]';
  if (/video omitido|video omitted|-VIDEO-|^VID-|\.(mp4|mov|3gp)$/i.test(name)) return '[video]';
  if (/documento omitido|document omitted/i.test(name)) return '[documento]';
  if (/\.(pdf|docx?|xlsx?)$/i.test(name)) return `[documento: ${name.replace(/^\d{8}-/, '')}]`;
  if (/^<?(multimedia omitido|media omitted)>?$/i.test(t)) return '[archivo]';
  if (/^(se eliminó este mensaje|este mensaje fue eliminado|eliminaste este mensaje|this message was deleted)\.?$/i.test(t)) {
    return '[mensaje eliminado]';
  }
  return t;
}

/** Fecha y hora local del chat → instante (día primero, como en Chile; si el primero pasa de 12, también). */
function toDate(m: RegExpExecArray, timeZone: string): Date {
  let day = Number(m[1]);
  let month = Number(m[2]);
  if (month > 12 && day <= 12) [day, month] = [month, day];
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  let hour = Number(m[4]);
  const ampm = m[7]?.toLowerCase();
  if (ampm === 'p' && hour < 12) hour += 12;
  if (ampm === 'a' && hour === 12) hour = 0;
  return zonedToUtc(year, month, day, hour, Number(m[5]), timeZone);
}

export function parseWhatsAppExport(content: string, file: string, timeZone = 'America/Santiago'): ExportChat {
  const messages: ExportMessage[] = [];
  let current: ExportMessage | null = null;
  for (const rawLine of content.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.replace(INVISIBLE, '').replace(/\u202f|\u00a0/g, ' ');
    const m = LINE.exec(line);
    const rest = m?.[8] ?? '';
    const colon = rest.indexOf(': ');
    if (m && colon > 0) {
      const sender = rest.slice(0, colon).trim();
      const text = rest.slice(colon + 2);
      current = SYSTEM.test(text) ? null : { sender, text, at: toDate(m, timeZone) };
      if (current) messages.push(current);
    } else if (m) {
      current = null; // aviso del sistema sin remitente
    } else if (current) {
      current.text += `\n${line}`;
    }
  }
  for (const msg of messages) msg.text = describeExportText(msg.text);
  return { file, messages: messages.filter((x) => x.text.length > 0) };
}

/** Archivos de texto dentro de un .zip (lector mínimo: sin cifrado, deflate o sin comprimir). */
export function zipTextEntries(buf: Buffer): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  // Directorio central: tamaños confiables aunque el zip use descriptores de datos.
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; i++) {
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!/\.txt$/i.test(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + compressed);
    if (method === 0) out.push({ name, text: data.toString('utf8') });
    else if (method === 8) out.push({ name, text: inflateRawSync(data).toString('utf8') });
  }
  return out;
}

/**
 * Todos los chats exportados de una carpeta (también en subcarpetas): de WhatsApp (.txt y .zip)
 * y del panel de esta herramienta (.csv y .json). Los archivos que no se entienden se avisan en `skipped`.
 */
export function readExportFolder(
  dir: string,
  timeZone = 'America/Santiago',
  skipped: string[] = [],
): ExportChat[] {
  const chats: ExportChat[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const full = path.join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.txt$/i.test(name)) chats.push(parseWhatsAppExport(readFileSync(full, 'utf8'), path.relative(dir, full), timeZone));
      else if (/\.zip$/i.test(name)) {
        for (const e of zipTextEntries(readFileSync(full))) {
          chats.push(parseWhatsAppExport(e.text, `${path.relative(dir, full)}/${e.name}`, timeZone));
        }
      } else if (/\.(csv|json)$/i.test(name)) {
        const rel = path.relative(dir, full);
        try {
          const text = readFileSync(full, 'utf8');
          chats.push(...(/\.json$/i.test(name) ? parsePanelJson(text, rel) : parsePanelCsv(text, rel, timeZone)));
        } catch (e) {
          skipped.push(`${rel}: ${(e as Error).message}`);
        }
      }
    }
  };
  walk(dir);
  return chats.filter((c) => c.messages.length > 0);
}
