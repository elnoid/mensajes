import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from '../../core/logger.js';
import {
  AdapterEmitter,
  type AdapterEvents,
  type ChatPresence,
  type Handler,
  type IncomingCall,
  type IncomingMessage,
  type LabelResult,
  MAX_DOWNLOAD_BYTES,
  type MessageType,
  type OutgoingMedia,
  type OutgoingTemplate,
  type WhatsAppAdapter,
} from '../adapter.js';
import { type ContactRef, parseJid } from '../jid.js';
import type { CloudCredentials } from './credentials.js';
import { type CloudMessage, CloudMessageSchema, type CloudValue, type CloudWebhookHub } from './webhook.js';

/**
 * WhatsApp por la API oficial (Cloud API de Meta): sin QR ni dispositivo vinculado. Envía por HTTPS a
 * graph.facebook.com y recibe por el webhook del panel (`/meta/webhook`), que el hub reparte por número.
 *
 * Diferencias con el QR: no hay chat «Yo» (los avisos no se pueden mandar a uno mismo), ni etiquetas
 * de WhatsApp Business, ni rechazo de llamadas; «escribiendo…» marca además el mensaje como leído.
 */

export const DEFAULT_GRAPH_VERSION = 'v24.0';
const GRAPH = 'https://graph.facebook.com';
const MAX_BACKOFF_MS = 5 * 60_000;
/** Un mensaje que Meta entrega con más de este atraso se trata como «llegó con el bot apagado». */
const LATE_AFTER_MS = 2 * 60_000;
/** La media subida a Meta dura 30 días; se reusa por menos para no mandar un id vencido. */
const MEDIA_REUSE_MS = 20 * 24 * 3600_000;
const MAX_REMEMBERED = 500;

export type CloudAdapterOptions = {
  connectionId: string;
  credentials: CloudCredentials;
  hub: CloudWebhookHub;
  logger: Logger;
  graphVersion?: string;
  /** Para los tests: nunca se llama a la API real en ellos. */
  fetch?: typeof fetch;
  now?: () => Date;
};

export class CloudApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | undefined,
  ) {
    super(message);
    this.name = 'CloudApiError';
  }

  /** Token vencido, revocado o sin permiso. */
  get unauthorized(): boolean {
    return this.status === 401 || this.code === 190;
  }
}

/** Errores frecuentes de Meta, explicados. */
const ERROR_HINTS: Record<number, string> = {
  131047: 'pasaron más de 24 horas desde el último mensaje de la clienta: solo se puede escribir con una plantilla aprobada',
  132001: 'la plantilla no existe con ese nombre e idioma (o aún no está aprobada)',
  132000: 'la cantidad de valores no coincide con las variables {{1}}, {{2}}… de la plantilla',
  131026: 'el número de la clienta no puede recibir el mensaje (no tiene WhatsApp o no aceptó las condiciones)',
};

/** Meta identifica a las clientas por su número (wa_id): «569…». */
function phoneOf(chatId: string): string {
  const ref = parseJid(chatId);
  if (ref.phone) return ref.phone;
  if (/^\d{8,15}$/.test(chatId)) return chatId;
  throw new Error(`La API oficial necesita el número de la clienta (chat ${chatId})`);
}

const TYPE_OF: Record<string, MessageType> = {
  text: 'text',
  image: 'image',
  document: 'document',
  audio: 'audio',
  video: 'video',
  sticker: 'sticker',
  button: 'text',
  interactive: 'text',
};
/** Avisos sin contenido para el bot. */
const IGNORED = new Set(['reaction', 'system', 'ephemeral', 'request_welcome', 'errors']);

export class CloudAdapter implements WhatsAppAdapter {
  readonly connectionId: string;
  readonly official = true;
  private readonly log: Logger;
  private readonly emitter: AdapterEmitter;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;
  private readonly version: string;
  private selfRef: ContactRef | null = null;
  private running = false;
  private attempts = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  /** Último mensaje recibido de cada chat (para «escribiendo…», que va asociado a un mensaje). */
  private readonly lastIncoming = new Map<string, string>();
  /** Id de la media de Meta de cada mensaje recibido con un archivo (para descargarlo). */
  private readonly mediaByMessage = new Map<string, string>();
  /** Archivos ya subidos a Meta: ruta → id de media. */
  private readonly uploaded = new Map<string, { id: string; key: string; at: number }>();
  private readonly onWebhook = (field: string, value: CloudValue): Promise<void> => this.handleWebhook(field, value);

  constructor(private readonly opts: CloudAdapterOptions) {
    this.connectionId = opts.connectionId;
    this.log = opts.logger.child({ connectionId: opts.connectionId, via: 'api-oficial' });
    this.emitter = new AdapterEmitter((err, event) => this.log.error({ err, event }, 'error en handler'));
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? (() => new Date());
    this.version = opts.graphVersion ?? DEFAULT_GRAPH_VERSION;
  }

  on<E extends keyof AdapterEvents>(event: E, handler: Handler<AdapterEvents[E]>): void {
    this.emitter.on(event, handler);
  }

  async start(): Promise<void> {
    this.running = true;
    this.opts.hub.register(this.opts.credentials.phoneNumberId, this.onWebhook);
    await this.emitter.emit('status', 'connecting');
    await this.check();
  }

  /** Revisa el token y el número con Meta. Con un error de red reintenta; con el token malo, se detiene. */
  private async check(): Promise<void> {
    try {
      const info = (await this.graph('GET', `${this.opts.credentials.phoneNumberId}?fields=display_phone_number,verified_name`)) as {
        display_phone_number?: string;
      };
      const digits = (info.display_phone_number ?? '').replace(/\D/g, '');
      this.selfRef = digits ? { phone: digits } : null;
      this.attempts = 0;
      this.log.info({ numero: info.display_phone_number }, 'conectado por la API oficial');
      await this.emitter.emit('status', 'open');
    } catch (err) {
      if (!this.running) return;
      if (err instanceof CloudApiError && err.unauthorized) {
        this.log.error({ err: err.message }, 'Meta rechazó el token: revisa data/conexiones/<id>/meta.json');
        await this.emitter.emit('status', 'logged_out');
        return;
      }
      this.attempts += 1;
      const delay = Math.min(5000 * 2 ** (this.attempts - 1), MAX_BACKOFF_MS);
      this.log.warn({ err: err instanceof Error ? err.message : String(err), delay }, 'no se pudo hablar con Meta, reintentando');
      await this.emitter.emit('status', 'reconnecting');
      this.retryTimer = setTimeout(() => void this.check(), delay);
      this.retryTimer.unref();
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.opts.hub.unregister(this.opts.credentials.phoneNumberId, this.onWebhook);
    await this.emitter.emit('status', 'stopped');
  }

  /** No hay sesión que cerrar: se deja de usar el número en este proceso (el token sigue en meta.json). */
  async logout(): Promise<void> {
    await this.stop();
  }

  self(): ContactRef | null {
    return this.selfRef;
  }

  async sendText(chatId: string, text: string): Promise<string> {
    return this.sendMessage(chatId, { type: 'text', text: { body: text, preview_url: false } });
  }

  async sendTemplate(chatId: string, template: OutgoingTemplate): Promise<string> {
    const components = template.params.length
      ? [{ type: 'body', parameters: template.params.map((text) => ({ type: 'text', text })) }]
      : undefined;
    return this.sendMessage(chatId, {
      type: 'template',
      template: { name: template.name, language: { code: template.language }, ...(components ? { components } : {}) },
    });
  }

  async sendMedia(chatId: string, media: OutgoingMedia): Promise<string> {
    switch (media.kind) {
      case 'voice': {
        const id = await this.upload(media.path, 'audio/ogg; codecs=opus');
        return this.sendMessage(chatId, { type: 'audio', audio: { id, voice: true } });
      }
      case 'image': {
        const id = await this.upload(media.path, mimeOfImage(media.path));
        return this.sendMessage(chatId, { type: 'image', image: { id, ...(media.caption ? { caption: media.caption } : {}) } });
      }
      case 'document': {
        const id = await this.upload(media.path, media.mimetype ?? 'application/pdf');
        return this.sendMessage(chatId, { type: 'document', document: { id, filename: media.fileName } });
      }
    }
  }

  /** «escribiendo…»: en la API va junto con marcar como leído el último mensaje de la clienta. */
  async sendPresence(chatId: string, presence: ChatPresence): Promise<void> {
    if (presence === 'paused') return;
    let phone: string;
    try {
      phone = phoneOf(chatId);
    } catch {
      return;
    }
    const messageId = this.lastIncoming.get(phone);
    if (!messageId) return;
    try {
      await this.graph('POST', `${this.opts.credentials.phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
        typing_indicator: { type: 'text' },
      });
    } catch (err) {
      this.log.debug({ err: err instanceof Error ? err.message : String(err) }, 'no se pudo mostrar «escribiendo…»');
    }
  }

  /** La API no permite rechazar llamadas: suenan en el teléfono (con coexistencia) o se pierden. */
  async rejectCall(_call: IncomingCall): Promise<void> {}

  async labelChat(_chatId: string, _label: string): Promise<LabelResult> {
    return { ok: false, reason: 'la API oficial de WhatsApp no maneja etiquetas de WhatsApp Business' };
  }

  async downloadMedia(msg: IncomingMessage): Promise<Buffer | null> {
    const mediaId = this.mediaByMessage.get(msg.id);
    if (!mediaId) return null;
    try {
      const info = (await this.graph('GET', mediaId)) as { url?: string; file_size?: number };
      if (!info.url || (info.file_size ?? 0) > MAX_DOWNLOAD_BYTES) return null;
      const res = await this.fetchFn(info.url, {
        headers: { authorization: `Bearer ${this.opts.credentials.token}` },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`descarga ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      this.log.warn({ err: err instanceof Error ? err.message : String(err), id: msg.id }, 'no se pudo descargar el archivo recibido');
      return null;
    }
  }

  // ───────────────────────────── envío ─────────────────────────────

  private async sendMessage(chatId: string, content: Record<string, unknown>): Promise<string> {
    const to = phoneOf(chatId);
    if (this.selfRef?.phone && to === this.selfRef.phone) {
      throw new Error('La API oficial no tiene chat «Yo»: un número no puede escribirse a sí mismo');
    }
    const res = (await this.graph('POST', `${this.opts.credentials.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      ...content,
    })) as { messages?: { id?: string }[] };
    const id = res.messages?.[0]?.id;
    if (!id) throw new Error('Meta no devolvió el id del mensaje enviado');
    return id;
  }

  /** Sube un archivo a Meta (o reusa el id si ya se subió y no cambió). */
  private async upload(file: string, mimetype: string): Promise<string> {
    const info = await stat(file);
    const key = `${info.size}:${info.mtimeMs}`;
    const cached = this.uploaded.get(file);
    if (cached && cached.key === key && this.now().getTime() - cached.at < MEDIA_REUSE_MS) return cached.id;
    const data = await readFile(file);
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', mimetype);
    form.set('file', new Blob([data], { type: mimetype }), path.basename(file));
    const res = (await this.graph('POST', `${this.opts.credentials.phoneNumberId}/media`, form)) as { id?: string };
    if (!res.id) throw new Error('Meta no devolvió el id del archivo subido');
    this.uploaded.set(file, { id: res.id, key, at: this.now().getTime() });
    return res.id;
  }

  private async graph(method: 'GET' | 'POST', route: string, body?: Record<string, unknown> | FormData): Promise<unknown> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.opts.credentials.token}` };
    let payload: string | FormData | undefined;
    if (body instanceof FormData) payload = body;
    else if (body) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await this.fetchFn(`${GRAPH}/${this.version}/${route}`, {
      method,
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const error = (json as { error?: { message?: string; code?: number; error_data?: { details?: string } } } | null)?.error;
      const detail = error?.error_data?.details ? ` (${error.error_data.details})` : '';
      const hint = error?.code !== undefined ? ERROR_HINTS[error.code] : undefined;
      throw new CloudApiError(
        `Meta respondió ${res.status}: ${error?.message ?? text.slice(0, 200)}${detail}${hint ? ` — ${hint}` : ''}`,
        res.status,
        error?.code,
      );
    }
    return json ?? {};
  }

  // ───────────────────────────── recepción ─────────────────────────────

  private async handleWebhook(field: string, value: CloudValue): Promise<void> {
    if (field === 'messages') {
      for (const s of value.statuses ?? []) {
        const errors = s.errors?.map((e) => (e.code !== undefined && ERROR_HINTS[e.code]) || `${e.code ?? ''} ${e.title ?? e.message ?? ''}`.trim());
        if (s.status === 'failed') this.log.warn({ id: s.id, errores: errors }, 'Meta no pudo entregar un mensaje');
        if (s.id && (s.status === 'sent' || s.status === 'delivered' || s.status === 'read' || s.status === 'failed')) {
          await this.emitter.emit('delivery', { id: s.id, status: s.status, ...(errors?.[0] ? { detail: errors[0].slice(0, 300) } : {}) });
        }
      }
      for (const raw of value.messages ?? []) {
        const msg = this.toIncoming(raw, value, false);
        if (msg) await this.emitter.emit('message', msg);
      }
    } else if (field === 'smb_message_echoes') {
      // Coexistencia: lo que la dueña escribió desde la app del teléfono (el bot se pausa con ese chat).
      for (const raw of value.message_echoes ?? []) {
        const msg = this.toIncoming(raw, value, true);
        if (msg) await this.emitter.emit('message', msg);
      }
    }
  }

  private toIncoming(raw: unknown, value: CloudValue, fromMe: boolean): IncomingMessage | null {
    const parsed = CloudMessageSchema.safeParse(raw);
    if (!parsed.success) return null;
    const m: CloudMessage = parsed.data;
    if (IGNORED.has(m.type)) return null;
    const phone = (fromMe ? m.to : m.from)?.replace(/\D/g, '');
    if (!phone) {
      this.log.debug({ type: m.type }, 'mensaje sin número de la clienta: se ignora');
      return null;
    }
    const type = TYPE_OF[m.type] ?? 'other';
    let text: string | undefined;
    let mimetype: string | undefined;
    let fileName: string | undefined;
    switch (m.type) {
      case 'text':
        text = m.text?.body;
        break;
      case 'image':
        text = m.image?.caption;
        mimetype = m.image?.mime_type ?? 'image/jpeg';
        if (m.image) this.remember(this.mediaByMessage, m.id, m.image.id);
        break;
      case 'document':
        text = m.document?.caption;
        mimetype = m.document?.mime_type;
        fileName = m.document?.filename;
        if (m.document) this.remember(this.mediaByMessage, m.id, m.document.id);
        break;
      case 'video':
        text = m.video?.caption;
        mimetype = m.video?.mime_type;
        if (m.video) this.remember(this.mediaByMessage, m.id, m.video.id);
        break;
      case 'audio':
        mimetype = m.audio?.mime_type;
        if (m.audio) this.remember(this.mediaByMessage, m.id, m.audio.id);
        break;
      case 'sticker':
        mimetype = m.sticker?.mime_type;
        if (m.sticker) this.remember(this.mediaByMessage, m.id, m.sticker.id);
        break;
      case 'button':
        text = m.button?.text;
        break;
      case 'interactive':
        text = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title;
        break;
    }
    if (!fromMe) this.remember(this.lastIncoming, phone, m.id);
    const seconds = Number(m.timestamp ?? 0);
    const timestamp = seconds > 0 ? new Date(seconds * 1000) : this.now();
    const pushName = fromMe ? undefined : value.contacts?.find((c) => c.wa_id === phone)?.profile?.name;
    return {
      connectionId: this.connectionId,
      id: m.id,
      chatId: `${phone}@s.whatsapp.net`,
      contact: { phone },
      isSelfChat: false,
      offline: this.now().getTime() - timestamp.getTime() > LATE_AFTER_MS,
      fromMe,
      type,
      ...(text ? { text } : {}),
      ...(mimetype ? { mimetype } : {}),
      ...(fileName ? { fileName } : {}),
      ...(pushName ? { pushName } : {}),
      timestamp,
    };
  }

  private remember(map: Map<string, string>, key: string, value: string): void {
    map.delete(key);
    map.set(key, value);
    if (map.size > MAX_REMEMBERED) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }
}

function mimeOfImage(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

export type CloudCheck = { ok: true; phone: string; name: string | null } | { ok: false; reason: string };

/** Revisa con Meta un token y un número antes de guardarlos (panel). Nunca lanza. */
export async function verifyCloudCredentials(
  credentials: CloudCredentials,
  opts: { graphVersion?: string; fetch?: typeof fetch } = {},
): Promise<CloudCheck> {
  const fetchFn = opts.fetch ?? fetch;
  try {
    const res = await fetchFn(
      `${GRAPH}/${opts.graphVersion ?? DEFAULT_GRAPH_VERSION}/${credentials.phoneNumberId}?fields=display_phone_number,verified_name`,
      { headers: { authorization: `Bearer ${credentials.token}` }, signal: AbortSignal.timeout(20_000) },
    );
    const json = (await res.json().catch(() => ({}))) as {
      display_phone_number?: string;
      verified_name?: string;
      error?: { message?: string; code?: number };
    };
    if (!res.ok) {
      if (res.status === 401 || json.error?.code === 190) return { ok: false, reason: 'Meta rechazó el token (vencido, mal copiado o sin permisos de WhatsApp).' };
      if (json.error?.code === 100 || res.status === 404 || res.status === 400) {
        return { ok: false, reason: 'Ese identificador no corresponde a un número que este token pueda usar. Revisa el «Identificador del número de teléfono».' };
      }
      return { ok: false, reason: `Meta respondió ${res.status}${json.error?.message ? `: ${json.error.message}` : ''}.` };
    }
    const phone = (json.display_phone_number ?? '').replace(/\D/g, '');
    if (!phone) return { ok: false, reason: 'Meta no devolvió el número de teléfono.' };
    return { ok: true, phone, name: json.verified_name ?? null };
  } catch (err) {
    return { ok: false, reason: `No se pudo hablar con Meta (${err instanceof Error ? err.message : String(err)}). Intenta de nuevo.` };
  }
}

export type CloudSubscribe = { ok: true } | { ok: false; reason: string };

/**
 * Suscribe la app de Meta a la cuenta de WhatsApp Business (WABA) del número: sin esto Meta no manda
 * los mensajes de las clientas al webhook. Se puede repetir sin problema.
 */
export async function subscribeCloudApp(
  credentials: CloudCredentials,
  opts: { graphVersion?: string; fetch?: typeof fetch } = {},
): Promise<CloudSubscribe> {
  if (!credentials.wabaId) return { ok: false, reason: 'Falta el identificador de la cuenta de WhatsApp Business.' };
  const fetchFn = opts.fetch ?? fetch;
  try {
    const res = await fetchFn(`${GRAPH}/${opts.graphVersion ?? DEFAULT_GRAPH_VERSION}/${credentials.wabaId}/subscribed_apps`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credentials.token}` },
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string } };
    if (res.ok && json.success !== false) return { ok: true };
    return { ok: false, reason: `Meta respondió ${res.status}${json.error?.message ? `: ${json.error.message}` : ''}.` };
  } catch (err) {
    return { ok: false, reason: `No se pudo hablar con Meta (${err instanceof Error ? err.message : String(err)}).` };
  }
}
