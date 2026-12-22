import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isOggOpus, toVoiceNote } from './audio.js';
import { type FlowDefinition, isWaitStep, type Step } from '../flows/schema.js';
import { hasWords, matchesTrigger } from '../flows/normalize.js';
import { humanize } from './board.js';
import { field } from './context.js';
import { firstLine } from './funnel.js';
import { fmtDuration } from './html.js';

/**
 * Editor de flujos como borrador: el formulario lleva el flujo completo (campo oculto `borrador`)
 * más los campos visibles. Cada botón (subir, duplicar, agregar…) aplica los campos y la acción
 * sobre el borrador y vuelve a mostrar el editor, sin guardar nada. «Revisar» valida el borrador
 * con el mismo FlowSchema del arranque y muestra los cambios antes de guardar una versión nueva.
 */

// ───────────────────────────── tiempos ─────────────────────────────

export type Unit = 'segundos' | 'minutos' | 'horas' | 'dias';
export const UNIT_LABEL: Record<Unit, string> = { segundos: 'segundos', minutos: 'minutos', horas: 'horas', dias: 'días' };
const UNIT_S: Record<Unit, number> = { segundos: 1, minutos: 60, horas: 3600, dias: 86_400 };
/** Unidades que ofrece cada selector de tiempo. */
export const PAUSE_UNITS: Unit[] = ['segundos', 'minutos'];
export const LONG_UNITS: Unit[] = ['minutos', 'horas', 'dias'];

/** 7200 s → 2 horas; 90 s → 1,5 minutos (si ninguna unidad calza exacta, la más chica). */
export function splitDuration(seconds: number, units: Unit[]): { n: number; unit: Unit } {
  for (const u of [...units].reverse()) {
    if (seconds >= UNIT_S[u] && seconds % UNIT_S[u] === 0) return { n: seconds / UNIT_S[u], unit: u };
  }
  const u = units[0]!;
  return { n: +(seconds / UNIT_S[u]).toFixed(2), unit: u };
}

function readDuration(body: unknown, name: string, units: Unit[]): number | null {
  const raw = field(body, name).trim().replace(',', '.');
  const n = Number(raw);
  const unit = field(body, `${name}:unidad`) as Unit;
  if (raw === '' || !Number.isFinite(n) || n < 0 || !units.includes(unit)) return null;
  return n * UNIT_S[unit];
}

/** Normaliza un texto escrito en el navegador: saltos de línea de Windows y espacios al inicio o final. */
export function cleanText(s: string): string {
  return s.replace(/\r\n?/g, '\n').trim();
}

// ───────────────────────────── lectura del borrador ─────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SEND = new Set(['text', 'voice', 'image', 'document']);

function okStep(s: unknown): boolean {
  if (!isObj(s) || typeof s.id !== 'string') return false;
  if (typeof s.wait_reply_s === 'number') {
    return Array.isArray(s.reminders) && s.reminders.every((r) => isObj(r) && typeof r.id === 'string' && typeof r.text === 'string');
  }
  return typeof s.send === 'string' && SEND.has(s.send);
}

/** Lee el borrador del formulario; si no tiene la forma de un flujo, null (se vuelve a la versión guardada). */
export function parseDraft(json: string): FlowDefinition | null {
  let d: unknown;
  try {
    d = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObj(d) || !isObj(d.texts) || !isObj(d.sequences) || !Array.isArray(d.triggers) || typeof d.start !== 'string') return null;
  if (!Object.values(d.texts).every((t) => typeof t === 'string')) return null;
  for (const seq of Object.values(d.sequences)) {
    if (!isObj(seq) || !Array.isArray(seq.steps) || !seq.steps.every(okStep)) return null;
    seq.followups ??= [];
    if (!Array.isArray(seq.followups) || !seq.followups.every((f) => isObj(f) && typeof f.id === 'string' && typeof f.text === 'string')) {
      return null;
    }
  }
  if (!(d.start in d.sequences)) return null;
  if (d.exit_words !== undefined && !(Array.isArray(d.exit_words) && d.exit_words.every((w) => typeof w === 'string'))) return null;
  d.intents = isObj(d.intents) ? d.intents : {};
  return d as FlowDefinition;
}

// ───────────────────────────── nombres legibles ─────────────────────────────

export const STEP_KIND: Record<string, string> = {
  text: 'Mensaje',
  voice: 'Nota de voz',
  image: 'Imagen',
  document: 'PDF',
  wait: 'Esperar respuesta',
};

export const INTENT_TEXT: Record<string, Record<string, string>> = {
  ya_pague: { reply: 'Si dice que ya pagó: respuesta' },
  pago_mas_tarde: {
    reply: 'Si pide que le recuerden pagar (o, sin IA, si pagará más tarde): respuesta',
    reminder: 'Si pide que le recuerden pagar: recordatorio a la hora que pidió',
    confirm: 'Si pide que le recuerden pagar: confirmación del recordatorio',
  },
  no_me_interesa: { reply: 'Si dice que no le interesa: respuesta' },
};

/** Secuencias en orden: primero la de inicio, luego las demás. */
export function orderedSequences(def: FlowDefinition): string[] {
  return [def.start, ...Object.keys(def.sequences).filter((s) => s !== def.start)];
}

export function sequenceTitle(def: FlowDefinition, seq: string): string {
  if (seq === def.start) return 'Secuencia principal';
  if (def.receipt?.valid.sequence === seq) return 'Cuando paga';
  return humanize(seq);
}

export const stepKind = (s: Step): string => (isWaitStep(s) ? 'wait' : s.send);

/** Dónde está cada paso, recordatorio, seguimiento y texto, en palabras: "Secuencia principal, paso 3 «¡Hola!…»". */
export function places(def: FlowDefinition): Map<string, string> {
  const out = new Map<string, string>();
  const quote = (key: string | undefined) => {
    const l = key ? firstLine(def.texts[key], 40) : '';
    return l ? ` «${l}»` : '';
  };
  for (const seq of orderedSequences(def)) {
    const title = sequenceTitle(def, seq);
    const s = def.sequences[seq]!;
    s.steps.forEach((step, i) => {
      const where = `${title}, paso ${i + 1}`;
      if (isWaitStep(step)) {
        out.set(step.id, `${where} (esperar respuesta)`);
        step.reminders.forEach((r, j) => {
          const p = `${where}, recordatorio ${j + 1}${quote(r.text)}`;
          out.set(r.id, p);
          if (!out.has(`texto:${r.text}`)) out.set(`texto:${r.text}`, p);
        });
      } else {
        const key = step.send === 'text' ? step.text : step.send === 'image' ? step.caption : undefined;
        const p = `${where}${step.send === 'text' ? '' : ` (${STEP_KIND[step.send]!.toLowerCase()})`}${quote(key)}`;
        out.set(step.id, p);
        if (key && !out.has(`texto:${key}`)) out.set(`texto:${key}`, p);
      }
    });
    s.followups.forEach((f, i) => {
      const p = `${title}, seguimiento ${i + 1}${quote(f.text)}`;
      out.set(f.id, p);
      if (!out.has(`texto:${f.text}`)) out.set(`texto:${f.text}`, p);
    });
  }
  for (const [intent, action] of Object.entries(def.intents)) {
    if (!action) continue;
    for (const k of ['reply', 'reminder', 'confirm'] as const) {
      const key = action[k];
      if (key && !out.has(`texto:${key}`)) out.set(`texto:${key}`, INTENT_TEXT[intent]?.[k] ?? `${humanize(intent)} (${k})`);
    }
  }
  for (const key of Object.keys(def.texts)) if (!out.has(`texto:${key}`)) out.set(`texto:${key}`, `Texto sin usar «${firstLine(def.texts[key], 40)}»`);
  return out;
}

// ───────────────────────────── campos del formulario ─────────────────────────────

const has = (body: unknown, name: string): boolean => isObj(body) && Object.prototype.hasOwnProperty.call(body, name);

/** Aplica al borrador lo que se escribió en el formulario. Devuelve los problemas (no bloquean las acciones). */
/** Etiqueta de quien dijo que no en una espera. */
export const NO_TAG = 'dijo que no';

export function applyFields(def: FlowDefinition, body: unknown): string[] {
  const problems: string[] = [];
  const where = places(def);
  if (has(body, 'disparadores')) {
    def.triggers = cleanText(field(body, 'disparadores'))
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean);
  }
  if (has(body, 'salida')) {
    const words = cleanText(field(body, 'salida'))
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean);
    if (words.length > 0) def.exit_words = words;
    else delete def.exit_words;
  }
  if (has(body, 'estado')) {
    if (field(body, 'estado') === 'apagado') def.enabled = false;
    else delete def.enabled;
  }
  for (const key of Object.keys(def.texts)) if (has(body, `texto:${key}`)) def.texts[key] = cleanText(field(body, `texto:${key}`));
  // Plantilla de Meta de cada texto (API oficial, fuera de la ventana de 24 h): nombre vacío = sin plantilla.
  for (const key of Object.keys(def.texts)) {
    if (!has(body, `plantilla_campo:${key}`)) continue;
    const name = cleanText(field(body, `plantilla:${key}`)).trim();
    if (!name) {
      if (def.templates) delete def.templates[key];
      continue;
    }
    const language = cleanText(field(body, `idioma:${key}`)).trim() || 'es';
    const params = cleanText(field(body, `valores:${key}`))
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean);
    (def.templates ??= {})[key] = { name, language, params };
  }
  if (def.templates && Object.keys(def.templates).length === 0) delete def.templates;

  const time = (name: string, id: string, units: Unit[], set: (s: number) => void) => {
    if (!has(body, name)) return;
    const s = readDuration(body, name, units);
    if (s === null) problems.push(`${where.get(id) ?? 'Un tiempo'}: escribe un número.`);
    else set(s);
  };
  for (const seq of Object.values(def.sequences)) {
    for (const step of seq.steps) {
      if (isWaitStep(step)) {
        time(`espera:${step.id}`, step.id, LONG_UNITS, (s) => (step.wait_reply_s = Math.round(s)));
        const t = field(body, `alvencer:${step.id}`);
        if (t === 'continue' || t === 'end') step.on_timeout = t;
        if (has(body, `sino_campo:${step.id}`)) {
          if (field(body, `sino:${step.id}`) === '1') step.on_no = { tag: step.on_no?.tag ?? NO_TAG };
          else delete step.on_no;
        }
        for (const r of step.reminders) time(`demora:${r.id}`, r.id, LONG_UNITS, (s) => (r.delay_min = s / 60));
      } else {
        time(`pausa:${step.id}`, step.id, PAUSE_UNITS, (s) => (step.pause_s = s));
        if (step.send !== 'text' && has(body, `archivo:${step.id}`)) step.file = field(body, `archivo:${step.id}`).trim();
        if (step.send === 'document' && has(body, `nombre:${step.id}`)) step.filename = field(body, `nombre:${step.id}`).trim();
      }
    }
    for (const f of seq.followups) time(`demora:${f.id}`, f.id, LONG_UNITS, (s) => (f.delay_min = s / 60));
    // Orden cambiado en la página sin recargar (flechas): "pos:<id>" trae la posición de cada paso.
    const pos = seq.steps.map((st) => Number(field(body, `pos:${st.id}`)));
    if (
      seq.steps.length > 1 &&
      seq.steps.every((st) => has(body, `pos:${st.id}`)) &&
      pos.every((p) => Number.isInteger(p)) &&
      new Set(pos).size === pos.length
    ) {
      seq.steps = seq.steps.map((st, i) => ({ st, p: pos[i]! })).sort((a, b) => a.p - b.p).map((x) => x.st);
    }
  }
  return problems;
}

/** Al revisar: las imágenes con el texto de abajo vacío se envían sin texto (se quita el texto vacío). */
export function dropEmptyCaptions(def: FlowDefinition): void {
  for (const seq of Object.values(def.sequences)) {
    for (const step of seq.steps) {
      if (isWaitStep(step) || step.send !== 'image' || !step.caption) continue;
      const key = step.caption;
      if ((def.texts[key] ?? '').trim()) continue;
      delete step.caption;
      dropOrphans(def, [key]);
    }
  }
}

/** Revisiones con mensajes claros antes del esquema (que habla de rutas técnicas). */
export function friendlyProblems(def: FlowDefinition): string[] {
  const out: string[] = [];
  const where = places(def);
  if (def.triggers.length === 0) out.push('Escribe al menos una frase que inicie el flujo.');
  for (const w of def.exit_words ?? []) {
    if (!hasWords(w)) out.push(`Salida del flujo: «${w}» necesita letras o números.`);
    else if (matchesTrigger(w, def.triggers)) out.push(`Salida del flujo: «${w}» también inicia el flujo. Usa otra palabra.`);
  }
  for (const [key, text] of Object.entries(def.texts)) {
    if (!text.trim()) out.push(`${where.get(`texto:${key}`) ?? 'Un mensaje'}: el mensaje está vacío.`);
  }
  for (const seq of Object.values(def.sequences)) {
    for (const step of seq.steps) {
      const w = where.get(step.id) ?? 'Un paso';
      if (isWaitStep(step)) {
        if (step.wait_reply_s < 60 || step.wait_reply_s > 30 * 86_400) out.push(`${w}: la espera debe ser de 1 minuto a 30 días.`);
        for (const r of step.reminders) {
          const rw = where.get(r.id) ?? 'Un recordatorio';
          if (r.delay_min < 1) out.push(`${rw}: debe ser de al menos 1 minuto.`);
          else if (r.delay_min * 60 >= step.wait_reply_s) out.push(`${rw}: tiene que llegar antes de que termine la espera (${fmtDuration(step.wait_reply_s)}).`);
        }
      } else {
        if (step.pause_s > 3600) out.push(`${w}: la pausa antes de enviar puede ser de hasta 1 hora.`);
        if (step.send !== 'text' && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(step.file)) out.push(`${w}: elige un archivo.`);
        if (step.send === 'document' && !step.filename) out.push(`${w}: escribe el nombre que verá la clienta.`);
      }
    }
    for (const f of seq.followups) {
      if (f.delay_min < 1 || f.delay_min > 30 * 24 * 60) out.push(`${where.get(f.id) ?? 'Un seguimiento'}: debe ser de 1 minuto a 30 días.`);
    }
  }
  for (const [key, t] of Object.entries(def.templates ?? {})) {
    const w = where.get(`texto:${key}`) ?? 'Un mensaje';
    if (!/^[a-z0-9_]+$/.test(t.name)) out.push(`${w}: el nombre de la plantilla de Meta lleva solo minúsculas, números y _ (como en el Administrador de WhatsApp).`);
    if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(t.language)) out.push(`${w}: el idioma de la plantilla se escribe como es, es_CL o es_MX.`);
  }
  return out;
}

// ───────────────────────────── acciones ─────────────────────────────

type Located =
  | { kind: 'step'; seq: string; list: Step[]; index: number }
  | { kind: 'reminder'; seq: string; list: { id: string; text: string; delay_min: number }[]; index: number }
  | { kind: 'followup'; seq: string; list: { id: string; text: string; delay_min: number }[]; index: number };

function locate(def: FlowDefinition, id: string): Located | null {
  for (const [seq, s] of Object.entries(def.sequences)) {
    for (const [i, step] of s.steps.entries()) {
      if (step.id === id) return { kind: 'step', seq, list: s.steps, index: i };
      if (isWaitStep(step)) {
        const j = step.reminders.findIndex((r) => r.id === id);
        if (j >= 0) return { kind: 'reminder', seq, list: step.reminders, index: j };
      }
    }
    const j = s.followups.findIndex((f) => f.id === id);
    if (j >= 0) return { kind: 'followup', seq, list: s.followups, index: j };
  }
  return null;
}

function usedIds(def: FlowDefinition): Set<string> {
  const ids = new Set(Object.keys(def.texts));
  for (const s of Object.values(def.sequences)) {
    for (const step of s.steps) {
      ids.add(step.id);
      if (isWaitStep(step)) for (const r of step.reminders) ids.add(r.id);
    }
    for (const f of s.followups) ids.add(f.id);
  }
  return ids;
}

function newId(def: FlowDefinition, base: string): string {
  const ids = usedIds(def);
  for (let n = 1; ; n++) if (!ids.has(`${base}_${n}`)) return `${base}_${n}`;
}

/** Textos a los que apunta un paso, recordatorio o seguimiento. */
function textKeysOf(item: unknown): string[] {
  if (!isObj(item)) return [];
  const keys: string[] = [];
  if (typeof item.text === 'string') keys.push(item.text);
  if (typeof item.caption === 'string') keys.push(item.caption);
  if (Array.isArray(item.reminders)) for (const r of item.reminders) keys.push(...textKeysOf(r));
  return keys;
}

function referencedTexts(def: FlowDefinition): Set<string> {
  const keys = new Set<string>();
  for (const s of Object.values(def.sequences)) {
    for (const step of s.steps) for (const k of textKeysOf(step)) keys.add(k);
    for (const f of s.followups) keys.add(f.text);
  }
  for (const a of Object.values(def.intents)) for (const k of [a?.reply, a?.reminder, a?.confirm]) if (k) keys.add(k);
  return keys;
}

/** Borra los textos que solo usaba lo que se quitó (los textos sueltos que ya existían se respetan). */
function dropOrphans(def: FlowDefinition, keys: string[]): void {
  const used = referencedTexts(def);
  for (const k of keys) {
    if (used.has(k)) continue;
    delete def.texts[k];
    if (def.templates) delete def.templates[k];
  }
  if (def.templates && Object.keys(def.templates).length === 0) delete def.templates;
}

export type MediaFiles = { voice: string[]; image: string[]; document: string[] };

const MEDIA_EXT: Record<keyof MediaFiles, RegExp> = {
  voice: /\.(ogg|opus|mp3|m4a|aac)$/i,
  image: /\.(jpe?g|png|webp)$/i,
  document: /\.(pdf|docx?|xlsx?|pptx?|zip|txt)$/i,
};

/** Archivos de la carpeta de media de la conexión, por tipo (vacío si no se puede leer). */
export function listMedia(dir: string | undefined): MediaFiles {
  let files: string[];
  try {
    files = dir ? readdirSync(dir).filter((f) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f)).sort() : [];
  } catch {
    files = [];
  }
  return {
    voice: files.filter((f) => MEDIA_EXT.voice.test(f)),
    image: files.filter((f) => MEDIA_EXT.image.test(f)),
    document: files.filter((f) => MEDIA_EXT.document.test(f)),
  };
}

// ───────────────────────────── subir archivos ─────────────────────────────

/** Tope por archivo: WhatsApp acepta hasta 16 MB en imágenes y notas de voz. */
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;

/** Qué se puede subir en cada tipo de mensaje (extensión y cómo empieza el archivo por dentro). */
const UPLOAD_RULES: Record<keyof MediaFiles, { ext: RegExp; accept: string; label: string; magic: (d: Buffer) => boolean }> = {
  voice: {
    ext: /\.(ogg|opus)$/i,
    accept: '.mp3,.m4a,.wav,.aac,.ogg,.opus,audio/*',
    label: 'Las notas de voz tienen que ser .mp3, .m4a, .wav, .aac, .ogg u .opus.',
    magic: isOggOpus,
  },
  image: {
    ext: /\.(jpe?g|png|webp)$/i,
    accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    label: 'Las imágenes tienen que ser .jpg, .png o .webp.',
    magic: (d) =>
      (d[0] === 0xff && d[1] === 0xd8) ||
      (d[0] === 0x89 && d.subarray(1, 4).toString('latin1') === 'PNG') ||
      (d.subarray(0, 4).toString('latin1') === 'RIFF' && d.subarray(8, 12).toString('latin1') === 'WEBP'),
  },
  document: {
    ext: /\.pdf$/i,
    accept: '.pdf,application/pdf',
    label: 'Los documentos tienen que ser PDF.',
    magic: (d) => d.subarray(0, 5).toString('latin1') === '%PDF-',
  },
};

export const uploadAccept = (kind: keyof MediaFiles): string => UPLOAD_RULES[kind].accept;

/** "Mi Guía Nº 2.PDF" → "mi-guia-n-2.pdf": sin tildes, espacios ni carpetas. */
export function safeFileName(original: string): string {
  const base = path.basename(original.replace(/\\/g, '/'));
  const ext = path.extname(base).toLowerCase().replace(/[^a-z0-9.]/g, '');
  const stem = base
    .slice(0, base.length - path.extname(base).length)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${stem || 'archivo'}${ext}`;
}

/**
 * Guarda un archivo subido en la carpeta de media de la conexión. Revisa la extensión y el contenido;
 * si ya hay otro archivo con ese nombre, agrega -2, -3… (uno idéntico se reutiliza).
 */
export function storeUpload(dir: string, kind: keyof MediaFiles, original: string, data: Buffer): { file?: string; problem?: string } {
  const rule = UPLOAD_RULES[kind];
  const name = safeFileName(original);
  if (data.length > MAX_UPLOAD_BYTES) return { problem: `«${original}» pesa más de 16 MB.` };
  if (!rule.ext.test(name) || !rule.magic(data)) return { problem: `«${original}»: ${rule.label}` };
  mkdirSync(dir, { recursive: true });
  const ext = path.extname(name);
  const stem = name.slice(0, -ext.length);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${stem}-${n}${ext}`;
    const full = path.join(dir, candidate);
    if (!existsSync(full)) {
      writeFileSync(full, data);
      return { file: candidate };
    }
    if (readFileSync(full).equals(data)) return { file: candidate };
  }
}

/**
 * Aplica al borrador los archivos subidos (campo "subir:<id del paso>"). Los audios que no son
 * nota de voz de WhatsApp (mp3, m4a…) se convierten a OGG Opus antes de guardarlos.
 */
export async function applyUploads(
  def: FlowDefinition,
  uploads: Record<string, { filename: string; data: Buffer }>,
  dir: string,
): Promise<string[]> {
  const problems: string[] = [];
  for (const [name, up] of Object.entries(uploads)) {
    if (!name.startsWith('subir:') || up.data.length === 0) continue;
    const loc = locate(def, name.slice('subir:'.length));
    const step = loc?.kind === 'step' ? loc.list[loc.index] : undefined;
    if (!step || isWaitStep(step) || step.send === 'text') continue;
    let { filename, data } = up;
    if (step.send === 'voice' && !isOggOpus(data) && data.length <= MAX_UPLOAD_BYTES) {
      const c = await toVoiceNote(filename, data);
      if (!c.data) {
        problems.push(c.problem ?? `«${filename}»: no se pudo convertir el audio.`);
        continue;
      }
      filename = `${path.basename(filename.replace(/\\/g, '/'), path.extname(filename))}.ogg`;
      data = c.data;
    }
    const r = storeUpload(dir, step.send, filename, data);
    if (r.problem) problems.push(r.problem);
    if (!r.file) continue;
    step.file = r.file;
    if (step.send === 'document') step.filename = path.basename(up.filename.replace(/\\/g, '/')).trim() || r.file;
  }
  return problems;
}

export const NEW_TEXT = 'Escribe aquí tu mensaje ✍️';

/** Secuencia que se envía cuando llega un comprobante válido. */
export const PAID_SEQUENCE = 'si_paga';

/**
 * Aplica una acción del editor ("subir:<id>", "agregar:<secuencia>:<tipo>"…) sobre el borrador.
 * Devuelve un problema si no se pudo, o el id de lo que conviene mostrar (para volver a esa altura).
 */
export function applyAction(def: FlowDefinition, action: string, media: MediaFiles): { problem?: string; focus?: string } {
  const [verb = '', a = '', b = '', c = ''] = action.split(':');
  if (verb === 'subir' || verb === 'bajar' || verb === 'duplicar' || verb === 'borrar') {
    const loc = locate(def, a);
    if (!loc) return { problem: 'Ese mensaje ya no está en el borrador.' };
    const list = loc.list as unknown[];
    const i = loc.index;
    if (verb === 'subir' || verb === 'bajar') {
      const j = verb === 'subir' ? i - 1 : i + 1;
      if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
      return { focus: a };
    }
    if (verb === 'borrar') {
      if (loc.kind === 'step' && list.length === 1) return { problem: 'Cada secuencia necesita al menos un mensaje.', focus: a };
      const [removed] = list.splice(i, 1);
      dropOrphans(def, textKeysOf(removed));
      return { focus: `agregar-${loc.seq}` };
    }
    // duplicar: copia con id nuevo y textos propios (editar la copia no cambia el original)
    const copy = structuredClone(list[i]) as Record<string, unknown>;
    const id = newId(def, loc.kind === 'step' ? (isWaitStep(copy as Step) ? 'espera' : 'mensaje') : loc.kind === 'reminder' ? 'recordatorio' : 'seguimiento');
    copy.id = id;
    const cloneText = (key: string): string => {
      const k = newId(def, `texto_${id}`);
      def.texts[k] = def.texts[key] ?? NEW_TEXT;
      return k;
    };
    if (typeof copy.text === 'string') copy.text = cloneText(copy.text);
    if (typeof copy.caption === 'string') copy.caption = cloneText(copy.caption);
    list.splice(i + 1, 0, copy);
    if (Array.isArray(copy.reminders)) {
      for (const r of copy.reminders as { id: string; text: string }[]) {
        r.id = newId(def, 'recordatorio');
        r.text = cloneText(r.text);
      }
    }
    return { focus: id };
  }

  if (verb === 'agregar') {
    const seq = def.sequences[a];
    if (!seq) return { problem: 'Esa secuencia ya no está en el borrador.' };
    // "agregar:<secuencia>:<tipo>:<posición>" inserta antes del mensaje en esa posición; sin posición, al final.
    const at = /^\d+$/.test(c) ? Math.min(Number(c), seq.steps.length) : seq.steps.length;
    const put = (step: Step) => seq.steps.splice(at, 0, step);
    if (b === 'seguimiento') {
      const id = newId(def, 'seguimiento');
      def.texts[id] = NEW_TEXT;
      seq.followups.push({ id, text: id, delay_min: 60 });
      return { focus: id };
    }
    if (b === 'espera') {
      const id = newId(def, 'espera');
      put({ id, wait_reply_s: 600, on_timeout: 'continue', reminders: [], on_no: { tag: NO_TAG } });
      return { focus: id };
    }
    const id = newId(def, 'mensaje');
    if (b === 'texto') {
      def.texts[id] = NEW_TEXT;
      put({ id, send: 'text', text: id, pause_s: 2 });
    } else if (b === 'audio') {
      put({ id, send: 'voice', file: media.voice[0] ?? '', pause_s: 2 });
    } else if (b === 'imagen') {
      // La imagen llega con su cuadro de texto listo (vacío: si queda vacío, se envía sin texto).
      const caption = newId(def, `texto_${id}`);
      def.texts[caption] = '';
      put({ id, send: 'image', file: media.image[0] ?? '', caption, pause_s: 2 });
    } else if (b === 'pdf') {
      const file = media.document[0] ?? '';
      put({ id, send: 'document', file, filename: file, pause_s: 2 });
    } else {
      return { problem: 'No se reconoce ese tipo de mensaje.' };
    }
    return { focus: id };
  }

  if (verb === 'texto_imagen' || verb === 'sin_texto_imagen') {
    const loc = locate(def, a);
    const step = loc?.kind === 'step' ? loc.list[loc.index] : undefined;
    if (!step || isWaitStep(step) || step.send !== 'image') return { problem: 'Esa imagen ya no está en el borrador.' };
    if (verb === 'texto_imagen') {
      if (!step.caption) {
        const id = newId(def, `texto_${step.id}`);
        def.texts[id] = NEW_TEXT;
        step.caption = id;
      }
    } else if (step.caption) {
      const key = step.caption;
      delete step.caption;
      dropOrphans(def, [key]);
    }
    return { focus: step.id };
  }

  if (verb === 'recordatorio') {
    const loc = locate(def, a);
    const step = loc?.kind === 'step' ? loc.list[loc.index] : undefined;
    if (!step || !isWaitStep(step)) return { problem: 'Esa espera ya no está en el borrador.' };
    const id = newId(def, 'recordatorio');
    def.texts[id] = '¡Hola! 🤍 ¿Pudiste ver mi mensaje?';
    const half = Math.max(1, Math.floor(step.wait_reply_s / 120));
    step.reminders.push({ id, text: id, delay_min: Math.min(60, half) });
    return { focus: id };
  }

  if (verb === 'cuando_paga') {
    if (def.receipt) return { focus: `secuencia-${def.receipt.valid.sequence}` };
    const seqName = PAID_SEQUENCE in def.sequences ? newId(def, PAID_SEQUENCE) : PAID_SEQUENCE;
    const id = newId(def, 'gracias');
    def.texts[id] = '¡Gracias de corazón por tu aporte! 🤍';
    def.sequences[seqName] = { steps: [{ id, send: 'text', text: id, pause_s: 0 }], end: 'paid', followups: [] };
    def.receipt = { valid: { sequence: seqName, tag: 'pagado' }, doubtful: { tag: 'revisar', notify_self: true } };
    def.sequences[def.start]!.end = 'waiting_payment';
    return { focus: `secuencia-${seqName}` };
  }

  if (verb === 'quitar_secuencia') {
    const seq = def.sequences[a];
    if (!seq || a === def.start) return { problem: 'La secuencia principal no se puede quitar.' };
    delete def.sequences[a];
    dropOrphans(def, [...seq.steps.flatMap(textKeysOf), ...seq.followups.map((f) => f.text)]);
    if (def.receipt?.valid.sequence === a) {
      delete def.receipt;
      def.sequences[def.start]!.end = 'completed';
    }
    return {};
  }

  return {};
}

// ───────────────────────────── crear un flujo ─────────────────────────────

/** "Clases de Tejido" → "clases_de_tejido" (el nombre interno del flujo). */
export function flowSlug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

/** Flujo nuevo: un saludo, apagado hasta que lo enciendan (así no responde a nadie por accidente). */
export function newFlow(slug: string, title: string, trigger: string): FlowDefinition {
  return {
    name: slug,
    description: title,
    enabled: false,
    triggers: [trigger],
    exit_words: ['salir'],
    start: 'inicio',
    texts: { bienvenida: '¡Hola! 👋 Gracias por escribirnos.' },
    sequences: { inicio: { steps: [{ id: 'bienvenida', send: 'text', text: 'bienvenida', pause_s: 0 }], end: 'completed', followups: [] } },
    intents: {},
  };
}

/** Nombre visible de un flujo: la descripción corta si la tiene, si no el nombre interno legible. */
export function flowTitle(name: string, def: FlowDefinition | null): string {
  const d = def?.description?.trim();
  return d && d.length <= 40 && !d.includes('\n') ? d : humanize(name);
}

// ───────────────────────────── avisos y diferencias ─────────────────────────────

/** Variables {{x}} de un texto. */
function vars(text: string): Set<string> {
  return new Set([...text.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/g)].map((m) => m[1]!));
}

/** Avisos (no bloquean): un texto dejó de usar una variable, p. ej. {{banco}}. */
export function flowWarnings(before: FlowDefinition, after: FlowDefinition): string[] {
  const out: string[] = [];
  const where = places(after);
  for (const [key, text] of Object.entries(before.texts)) {
    const now = after.texts[key];
    if (now === undefined) continue;
    const after_ = vars(now);
    for (const v of vars(text)) if (!after_.has(v)) out.push(`${where.get(`texto:${key}`) ?? 'Un mensaje'} ya no incluye {{${v}}}.`);
  }
  if (after.triggers.length < before.triggers.length) out.push('Quitaste frases de inicio: esos mensajes ya no inician el flujo.');
  if (before.enabled !== false && after.enabled === false) out.push('El flujo quedará apagado: no iniciará con nadie nuevo.');
  return out;
}

export type DiffRow = { label: string; before: string | null; after: string | null };

/** Lo que muestra la revisión, en palabras: frases, estado, orden de cada secuencia, textos y tiempos. */
function describe(def: FlowDefinition): Map<string, { label: string; value: string }> {
  const out = new Map<string, { label: string; value: string }>();
  const where = places(def);
  out.set('disparadores', { label: 'Frases que inician el flujo', value: def.triggers.join('\n') });
  if (def.exit_words?.length) out.set('salida', { label: 'Palabras de salida', value: def.exit_words.join('\n') });
  out.set('estado', { label: 'Estado', value: def.enabled === false ? 'Apagado' : 'Encendido' });
  for (const seq of orderedSequences(def)) {
    const s = def.sequences[seq]!;
    const title = sequenceTitle(def, seq);
    const order = s.steps.map((step) => {
      if (isWaitStep(step)) return '⏳ Esperar respuesta';
      const key = step.send === 'text' ? step.text : step.send === 'image' ? step.caption : undefined;
      const name = key ? firstLine(def.texts[key], 40) : step.send === 'document' ? step.filename : step.send === 'text' ? '' : step.file;
      return `${STEP_KIND[step.send]}: ${name}`;
    });
    out.set(`orden:${seq}`, { label: `Mensajes de «${title}»`, value: order.join('\n') });
    for (const step of s.steps) {
      const w = where.get(step.id)!;
      if (isWaitStep(step)) {
        out.set(`espera:${step.id}`, {
          label: `Espera · ${w}`,
          value:
            `${fmtDuration(step.wait_reply_s)}; si no responde: ${step.on_timeout === 'end' ? 'termina el flujo' : 'sigue'}` +
            `; si dice que no: ${step.on_no ? 'se corta el flujo' : 'sigue'}`,
        });
        for (const r of step.reminders) out.set(`demora:${r.id}`, { label: `Cuándo · ${where.get(r.id)!}`, value: fmtDuration(r.delay_min * 60) });
      } else {
        out.set(`pausa:${step.id}`, { label: `Pausa antes · ${w}`, value: fmtDuration(step.pause_s) });
        if (step.send !== 'text') out.set(`archivo:${step.id}`, { label: `Archivo · ${w}`, value: step.file });
        if (step.send === 'document') out.set(`nombre:${step.id}`, { label: `Nombre del PDF · ${w}`, value: step.filename });
      }
    }
    for (const f of s.followups) out.set(`demora:${f.id}`, { label: `Cuándo · ${where.get(f.id)!}`, value: `${fmtDuration(f.delay_min * 60)} después` });
  }
  for (const [key, text] of Object.entries(def.texts)) out.set(`texto:${key}`, { label: `Texto · ${where.get(`texto:${key}`)!}`, value: text });
  return out;
}

function flatten(value: unknown, prefix: string, out: Map<string, string>): void {
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) out.set(prefix, value.join('\n'));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else out.set(prefix, String(value));
}

/** Diferencias entre dos versiones, para revisar antes de guardar. */
export function diffFlows(before: FlowDefinition, after: FlowDefinition): DiffRow[] {
  const a = describe(before);
  const b = describe(after);
  const rows: DiffRow[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key);
    const y = b.get(key);
    if (x?.value !== y?.value) rows.push({ label: (y ?? x)!.label, before: x?.value ?? null, after: y?.value ?? null });
  }
  // Lo que el editor no muestra (intenciones, etiquetas, descripción…): cambios hechos en el modo avanzado.
  const fa = new Map<string, string>();
  const fb = new Map<string, string>();
  flatten(before, '', fa);
  flatten(after, '', fb);
  const covered = /^(texts|sequences|triggers|exit_words|enabled)(\.|$)/;
  for (const key of new Set([...fa.keys(), ...fb.keys()])) {
    if (covered.test(key)) continue;
    const x = fa.get(key) ?? null;
    const y = fb.get(key) ?? null;
    if (x !== y) rows.push({ label: `Ajuste avanzado: ${key}`, before: x, after: y });
  }
  return rows;
}
