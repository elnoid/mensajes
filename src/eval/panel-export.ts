import { zonedToUtc } from '../core/time.js';
import type { ExportChat, ExportMessage } from './whatsapp-export.js';

/**
 * Lee los chats exportados desde el panel de esta herramienta («Chats» → Exportar, CSV o JSON).
 * A diferencia de la exportación de WhatsApp, aquí se sabe quién envió cada mensaje: los del
 * flujo y del sistema quedan como automáticos; los de la IA y los escritos desde el teléfono, no.
 */

/** Nombre con que aparecen los mensajes enviados (el negocio) en los chats del panel. */
export const PANEL_BUSINESS = 'Negocio';

const MEDIA: Record<string, string> = {
  image: '[imagen]',
  audio: '[nota de voz]',
  video: '[video]',
  sticker: '[sticker]',
  call: '[llamada]',
  other: '[archivo]',
};

/** Texto del mensaje como lo ve el bot ("[imagen] pie de foto", "[documento: x.pdf]"…). */
export function describePanelMessage(type: string, body: string | null | undefined): string {
  const b = (body ?? '').trim();
  if (type === 'text' || !type) return b;
  if (type === 'document') return b ? `[documento: ${b}]` : '[documento]';
  const label = MEDIA[type] ?? '[archivo]';
  return b ? `${label} ${b}` : label;
}

/** «enviado_por» del JSON (contact, flow…) o del CSV (Clienta, Flujo…) → automático o no. */
function isAuto(sentBy: string): boolean {
  return /^(flow|system|flujo|sistema)$/i.test(sentBy.trim());
}

type Raw = { contact: string; incoming: boolean; sentBy: string; type: string; body: string; at: Date };

function toChat(file: string, rows: Raw[]): ExportChat {
  const messages: ExportMessage[] = rows
    .map((r) => ({
      sender: r.incoming ? r.contact : PANEL_BUSINESS,
      text: describePanelMessage(r.type, r.body),
      at: r.at,
      ...(r.incoming ? {} : { auto: isAuto(r.sentBy) }),
    }))
    .filter((m) => m.text !== '');
  return { file, business: PANEL_BUSINESS, messages };
}

const contactLabel = (name: string | null | undefined, phone: string | null | undefined) =>
  (name ?? '').trim() || (phone ?? '').trim() || 'Clienta';

/** Exportación JSON del panel: un chat por contacto. */
export function parsePanelJson(content: string, file: string): ExportChat[] {
  const data = JSON.parse(content.replace(/^\ufeff/, '')) as {
    chats?: {
      numero?: string;
      contacto?: { nombre?: string | null; telefono?: string | null };
      mensajes?: { fecha?: string; direccion?: string; enviado_por?: string; tipo?: string; texto?: string | null }[];
    }[];
  };
  if (!Array.isArray(data.chats)) throw new Error('no es una exportación JSON del panel (falta "chats")');
  return data.chats.map((c, i) => {
    const contact = contactLabel(c.contacto?.nombre, c.contacto?.telefono);
    const rows: Raw[] = (c.mensajes ?? [])
      .filter((m) => m.fecha && !Number.isNaN(new Date(m.fecha).getTime()))
      .map((m) => ({
        contact,
        incoming: m.direccion === 'recibido',
        sentBy: m.enviado_por ?? '',
        type: m.tipo ?? 'text',
        body: m.texto ?? '',
        at: new Date(m.fecha!),
      }));
    return toChat(`${file} · ${c.numero ? `${c.numero} · ` : ''}${contact} (${i + 1})`, rows);
  });
}

/** Filas de un CSV con ";" (comillas dobladas, saltos de línea dentro de comillas). */
export function parseCsvRows(content: string, sep = ';'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = content.replace(/^\ufeff/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ''));
}

/** El panel antepone ' a las celdas que empiezan con =, +, -, @ (para que Excel no las tome como fórmulas). */
const unguard = (s: string) => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);

/** Exportación CSV del panel: una fila por mensaje; se agrupa por número y teléfono. */
export function parsePanelCsv(content: string, file: string, timeZone = 'America/Santiago'): ExportChat[] {
  const [header, ...rows] = parseCsvRows(content);
  const col = (name: string) => header?.indexOf(name) ?? -1;
  const need = ['fecha', 'nombre', 'telefono', 'direccion', 'enviado_por', 'tipo', 'texto'];
  if (!header || need.some((n) => col(n) < 0)) throw new Error('no es una exportación CSV del panel (faltan columnas)');
  const iNum = col('numero');
  const groups = new Map<string, { contact: string; numero: string; rows: Raw[] }>();
  for (const r of rows) {
    const get = (n: string) => unguard(r[col(n)] ?? '');
    const d = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})$/.exec(get('fecha').trim());
    if (!d) continue;
    const at = zonedToUtc(Number(d[3]), Number(d[2]), Number(d[1]), Number(d[4]), Number(d[5]), timeZone);
    const numero = iNum >= 0 ? (r[iNum] ?? '') : '';
    const phone = get('telefono');
    const contact = contactLabel(get('nombre'), phone);
    const key = `${numero}|${phone || contact}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { contact, numero, rows: [] }));
    g.rows.push({
      contact: g.contact,
      incoming: get('direccion') === 'recibido',
      sentBy: get('enviado_por'),
      type: get('tipo'),
      body: get('texto'),
      at,
    });
  }
  return [...groups.values()].map((g) => toChat(`${file} · ${g.numero ? `${g.numero} · ` : ''}${g.contact}`, g.rows));
}
