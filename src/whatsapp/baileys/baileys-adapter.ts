import { chmod, mkdir, rm } from 'node:fs/promises';
import {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  generateMessageIDV2,
  getContentType,
  isJidBroadcast,
  isJidGroup,
  isJidStatusBroadcast,
  makeCacheableSignalKeyStore,
  makeWASocket,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
  type AuthenticationCreds,
  type WASocket,
} from 'baileys';
import { readFile } from 'node:fs/promises';
import type { Logger } from '../../core/logger.js';
import {
  AdapterEmitter,
  type AdapterEvents,
  type ChatPresence,
  type Handler,
  type IncomingCall,
  type AdReferral,
  type DeliveryStatus,
  type IncomingMessage,
  MAX_DOWNLOAD_BYTES,
  type MessageType,
  type OutgoingMedia,
  type QuotedMessage,
  type WhatsAppAdapter,
} from '../adapter.js';
import { type ContactRef, hasIdentity, mergeRefs, parseJid, sameContact } from '../jid.js';
import { PhoneRequests } from './phone-requests.js';

const IGNORED_CONTENT = new Set([
  'protocolMessage',
  'reactionMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
]);

/** Estado de entrega de Baileys (WebMessageInfo.Status): 0 error, 2 servidor, 3 teléfono, 4 leído, 5 escuchado. */
const DELIVERY: Record<number, DeliveryStatus> = { 0: 'failed', 2: 'sent', 3: 'delivered', 4: 'read', 5: 'read' };

const MAX_BACKOFF_MS = 60_000;
/** Ids de mensajes enviados por el bot que aún esperan su eco en messages.upsert. */
const MAX_OWN_SENT = 2000;
/** Mensajes con un archivo que se guardan para poder descargarlo. */
const MAX_MEDIA = 300;

/**
 * Se pidió un código de vinculación y nadie lo usó: Baileys ya guardó el teléfono en las credenciales, y al
 * reconectar intentaría entrar con una sesión que no existe (WhatsApp responde «sesión cerrada»).
 */
export function isUnusedPairing(creds: Pick<AuthenticationCreds, 'pairingCode' | 'account'>): boolean {
  return Boolean(creds.pairingCode) && !creds.account;
}

export type BaileysAdapterOptions = {
  connectionId: string;
  authDir: string;
  logger: Logger;
};

export class BaileysAdapter implements WhatsAppAdapter {
  readonly connectionId: string;
  private readonly log: Logger;
  private readonly emitter: AdapterEmitter;
  private socket: WASocket | null = null;
  private stopping = false;
  private attempts = 0;
  /** WhatsApp espera que se vincule un teléfono (ya mandó un QR en esta conexión). */
  private awaitingLink = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly ownSent = new Set<string>();
  private readonly mediaById = new Map<string, WAMessage>();
  /** Mensajes que no llegaron bien y habría que pedirle al teléfono. */
  private readonly phoneRequests: PhoneRequests;

  constructor(private readonly opts: BaileysAdapterOptions) {
    this.connectionId = opts.connectionId;
    this.log = opts.logger.child({ connectionId: opts.connectionId });
    this.emitter = new AdapterEmitter((err, event) => this.log.error({ err, event }, 'error en handler'));
    this.phoneRequests = new PhoneRequests((motivo, id) =>
      this.log.info({ motivo, id }, 'mensaje pedido al teléfono (puede mostrar «sincronización completada»)'),
    );
  }

  on<E extends keyof AdapterEvents>(event: E, handler: Handler<AdapterEvents[E]>): void {
    this.emitter.on(event, handler);
  }

  async start(): Promise<void> {
    this.stopping = false;
    await mkdir(this.opts.authDir, { recursive: true, mode: 0o700 });
    await chmod(this.opts.authDir, 0o700);
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.socket?.end(undefined);
    this.socket = null;
    await this.emitter.emit('status', 'stopped');
  }

  async logout(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        await socket.logout();
      } catch (err) {
        // Sin conexión no se puede avisar al teléfono; igual se borran las credenciales locales.
        this.log.warn({ err }, 'no se pudo cerrar la sesión en WhatsApp');
      }
      socket.end(undefined);
    }
    await rm(this.opts.authDir, { recursive: true, force: true });
    this.log.info('sesión de WhatsApp cerrada y credenciales borradas');
    await this.emitter.emit('status', 'stopped');
  }

  async requestPairingCode(phone: string): Promise<string> {
    if (!this.socket || !this.awaitingLink) throw new Error('WhatsApp no está esperando una vinculación');
    return this.socket.requestPairingCode(phone);
  }

  self(): ContactRef | null {
    const user = this.socket?.user;
    if (!user) return null;
    const ref = mergeRefs(parseJid(user.lid), parseJid(user.id), parseJid(user.phoneNumber));
    return hasIdentity(ref) ? ref : null;
  }

  async sendText(chatId: string, text: string, quote?: QuotedMessage): Promise<string> {
    // Baileys arma la cita con el mensaje original: basta su clave y su texto.
    const quoted: WAMessage | undefined = quote && {
      key: { remoteJid: chatId, id: quote.id, fromMe: false },
      message: { conversation: quote.text },
    };
    return this.sendContent(chatId, { text }, quoted);
  }

  async sendMedia(chatId: string, media: OutgoingMedia): Promise<string> {
    // Se lee el archivo completo (son pocos MB) para que un error de disco falle antes de enviar.
    const data = await readFile(media.path);
    switch (media.kind) {
      case 'voice':
        return this.sendContent(chatId, { audio: data, mimetype: 'audio/ogg; codecs=opus', ptt: true });
      case 'image':
        return this.sendContent(chatId, { image: data, ...(media.caption ? { caption: media.caption } : {}) });
      case 'document':
        return this.sendContent(chatId, {
          document: data,
          fileName: media.fileName,
          mimetype: media.mimetype ?? 'application/pdf',
        });
    }
  }

  async sendPresence(chatId: string, presence: ChatPresence): Promise<void> {
    if (!this.socket) return;
    try {
      await this.socket.sendPresenceUpdate(presence, chatId);
    } catch (err) {
      this.log.debug({ err }, 'no se pudo enviar presencia');
    }
  }

  private async sendContent(chatId: string, content: Parameters<WASocket['sendMessage']>[1], quoted?: WAMessage): Promise<string> {
    if (!this.socket) throw new Error('Conexión no iniciada');
    // El id se genera antes de enviar para reconocer el eco del propio envío y no confundirlo
    // con un mensaje escrito a mano desde el teléfono.
    const id = generateMessageIDV2(this.socket.user?.id);
    this.rememberOwn(id);
    const sent = await this.socket.sendMessage(chatId, content, { messageId: id, ...(quoted ? { quoted } : {}) });
    return sent?.key.id ?? id;
  }

  private rememberOwn(id: string): void {
    this.ownSent.add(id);
    if (this.ownSent.size > MAX_OWN_SENT) {
      const oldest = this.ownSent.values().next().value;
      if (oldest !== undefined) this.ownSent.delete(oldest);
    }
  }

  async downloadMedia(msg: IncomingMessage): Promise<Buffer | null> {
    const raw = this.mediaById.get(msg.id);
    if (!raw) return null;
    try {
      const socket = this.socket;
      return await downloadMediaMessage(
        raw,
        'buffer',
        {},
        socket ? { logger: this.log.child({ lib: 'baileys' }, { level: 'warn' }), reuploadRequest: socket.updateMediaMessage } : undefined,
      );
    } catch (err) {
      this.log.warn({ err, id: msg.id }, 'no se pudo descargar el archivo recibido');
      return null;
    }
  }

  private rememberMedia(id: string, raw: WAMessage): void {
    this.mediaById.set(id, raw);
    if (this.mediaById.size > MAX_MEDIA) {
      const oldest = this.mediaById.keys().next().value;
      if (oldest !== undefined) this.mediaById.delete(oldest);
    }
  }

  async rejectCall(call: IncomingCall): Promise<void> {
    if (!this.socket) throw new Error('Conexión no iniciada');
    await this.socket.rejectCall(call.id, call.from);
  }

  private async connect(): Promise<void> {
    await this.emitter.emit('status', this.attempts === 0 ? 'connecting' : 'reconnecting');
    this.awaitingLink = false;
    let auth = await useMultiFileAuthState(this.opts.authDir);
    if (isUnusedPairing(auth.state.creds)) {
      await rm(this.opts.authDir, { recursive: true, force: true });
      await mkdir(this.opts.authDir, { recursive: true, mode: 0o700 });
      auth = await useMultiFileAuthState(this.opts.authDir);
    }
    const { state, saveCreds } = auth;
    const baileysLog = this.log.child({ lib: 'baileys' }, { level: 'warn' });

    let version: [number, number, number] | undefined;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch {
      version = undefined; // se usa la versión incluida en la librería
    }

    const keys = makeCacheableSignalKeyStore(state.keys, baileysLog);
    const socket = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: state.creds, keys },
      logger: baileysLog,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldIgnoreJid: (jid) => Boolean(isJidGroup(jid) || isJidBroadcast(jid) || isJidStatusBroadcast(jid)),
      getMessage: async () => undefined,
      placeholderResendCache: this.phoneRequests,
    });
    this.socket = socket;

    socket.ev.on('creds.update', saveCreds);

    socket.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        if (!this.awaitingLink) {
          this.awaitingLink = true;
          this.attempts = 0; // llegó a WhatsApp: al vencer los QR vuelve pronto con otros
          void this.emitter.emit('status', 'qr');
        }
        void this.emitter.emit('qr', qr);
      }
      if (connection === 'open') {
        this.attempts = 0;
        this.log.info('conectado');
        void this.emitter.emit('status', 'open');
      }
      if (connection === 'close') {
        if (this.socket === socket) this.socket = null;
        this.awaitingLink = false;
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output
          ?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          if (this.stopping) return; // desvinculado a propósito desde el panel
          this.log.error('sesión cerrada desde el teléfono: en el panel, «Vincular de nuevo» muestra un QR nuevo');
          void this.emitter.emit('status', 'logged_out');
          return;
        }
        if (this.stopping) return;
        this.scheduleReconnect(code === DisconnectReason.restartRequired ? 0 : undefined, code);
      }
    });

    socket.ev.on('messages.upsert', ({ messages, type }) => {
      for (const raw of messages) {
        // Diagnóstico (LOG_LEVEL=debug): formato de JIDs, mensajes propios y offline. Sin contenido.
        this.log.debug(
          {
            upsertType: type,
            fromMe: raw.key.fromMe,
            remoteJid: raw.key.remoteJid,
            remoteJidAlt: raw.key.remoteJidAlt,
            contentType: getContentType(normalizeMessageContent(raw.message)),
            ts: Number(raw.messageTimestamp ?? 0),
          },
          'diagnóstico: messages.upsert',
        );
      }
      for (const raw of messages) {
        const id = raw.key.id;
        if (id && raw.message) this.phoneRequests.del(id); // llegó: no hay que pedirlo al teléfono
        if (raw.key.fromMe && id && this.ownSent.delete(id)) continue; // eco de un envío del bot
        const msg = this.toIncoming(raw, type === 'append');
        if (msg) void this.emitter.emit('message', msg);
      }
    });

    socket.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        const status = typeof update.status === 'number' ? DELIVERY[update.status] : undefined;
        if (key.fromMe && key.id && status) void this.emitter.emit('delivery', { id: key.id, status });
      }
    });

    socket.ev.on('call', (calls) => {
      for (const c of calls) {
        this.log.debug(
          { status: c.status, from: c.from, chatId: c.chatId, callerPn: c.callerPn, isVideo: c.isVideo },
          'diagnóstico: call',
        );
        if (c.status !== 'offer') continue;
        void this.emitter.emit('call', {
          connectionId: this.connectionId,
          id: c.id,
          from: c.from,
          contact: mergeRefs(parseJid(c.from), parseJid(c.callerPn)),
          isVideo: Boolean(c.isVideo),
          isGroup: Boolean(c.isGroup),
          date: c.date,
        });
      }
    });
  }

  private scheduleReconnect(delayMs: number | undefined, code: number | undefined): void {
    this.attempts += 1;
    const delay = delayMs ?? Math.min(1000 * 2 ** (this.attempts - 1), MAX_BACKOFF_MS);
    this.log.warn({ code, attempt: this.attempts, delay }, 'conexión cerrada, reintentando');
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch((err: unknown) => {
        this.log.error({ err }, 'fallo al reconectar');
        this.scheduleReconnect(undefined, undefined);
      });
    }, delay);
  }

  private toIncoming(raw: WAMessage, offline: boolean): IncomingMessage | null {
    const chatId = raw.key.remoteJid;
    const id = raw.key.id;
    const content = normalizeMessageContent(raw.message);
    if (!chatId || !id || !content) return null;
    const contact = mergeRefs(parseJid(chatId), parseJid(raw.key.remoteJidAlt));
    if (!hasIdentity(contact)) return null; // grupos, canales, estados
    const kind = getContentType(content);
    if (!kind || IGNORED_CONTENT.has(kind)) return null;

    let type: MessageType = 'other';
    let text: string | undefined;
    let mimetype: string | undefined;
    let fileName: string | undefined;
    switch (kind) {
      case 'conversation':
        type = 'text';
        text = content.conversation ?? undefined;
        break;
      case 'extendedTextMessage':
        type = 'text';
        text = content.extendedTextMessage?.text ?? undefined;
        break;
      case 'imageMessage':
        type = 'image';
        text = content.imageMessage?.caption ?? undefined;
        mimetype = content.imageMessage?.mimetype ?? 'image/jpeg';
        break;
      case 'documentMessage':
      case 'documentWithCaptionMessage': {
        type = 'document';
        const doc = content.documentMessage ?? content.documentWithCaptionMessage?.message?.documentMessage;
        mimetype = doc?.mimetype ?? undefined;
        fileName = doc?.fileName ?? undefined;
        text = doc?.caption ?? undefined;
        break;
      }
      case 'audioMessage':
        type = 'audio';
        mimetype = content.audioMessage?.mimetype ?? 'audio/ogg';
        break;
      case 'videoMessage':
        type = 'video';
        text = content.videoMessage?.caption ?? undefined;
        mimetype = content.videoMessage?.mimetype ?? 'video/mp4';
        break;
      case 'stickerMessage':
        type = 'sticker';
        mimetype = content.stickerMessage?.mimetype ?? 'image/webp';
        break;
    }

    const ad = adReferralFrom(content as Record<string, unknown>, kind);
    if (type !== 'text' && type !== 'other') {
      const inner = content.documentWithCaptionMessage?.message?.documentMessage ?? (content as Record<string, unknown>)[kind];
      const size = Number((inner as { fileLength?: unknown } | null | undefined)?.fileLength ?? 0);
      if (size <= MAX_DOWNLOAD_BYTES) this.rememberMedia(id, raw);
    }
    const ts = Number(raw.messageTimestamp ?? 0);
    return {
      connectionId: this.connectionId,
      id,
      chatId,
      ...(raw.key.remoteJidAlt ? { chatIdAlt: raw.key.remoteJidAlt } : {}),
      contact,
      isSelfChat: sameContact(contact, this.self()),
      offline,
      fromMe: Boolean(raw.key.fromMe),
      type,
      ...(text ? { text } : {}),
      ...(mimetype ? { mimetype } : {}),
      ...(fileName ? { fileName } : {}),
      ...(raw.pushName ? { pushName: raw.pushName } : {}),
      timestamp: ts > 0 ? new Date(ts * 1000) : new Date(),
      ...(ad ? { ad } : {}),
    };
  }
}

/**
 * Anuncio de origen de un mensaje: WhatsApp lo manda en `contextInfo.externalAdReply` del contenido
 * (sourceType «ad», sourceId = id del anuncio). null si el mensaje no viene de un anuncio.
 */
export function adReferralFrom(content: Record<string, unknown>, kind: string): AdReferral | null {
  const inner = content[kind] as { contextInfo?: { externalAdReply?: Record<string, unknown> | null } | null } | null | undefined;
  const ext = inner?.contextInfo?.externalAdReply;
  if (!ext) return null;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : undefined);
  const id = str(ext.sourceId);
  const sourceType = str(ext.sourceType)?.toLowerCase();
  if (!id || (sourceType && sourceType !== 'ad')) return null;
  const title = str(ext.title);
  const url = str(ext.sourceUrl);
  const clid = str(ext.ctwaClid);
  return { id, ...(title ? { title } : {}), ...(url ? { url } : {}), ...(clid ? { clid } : {}) };
}
