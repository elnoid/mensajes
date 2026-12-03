import { chmod, mkdir } from 'node:fs/promises';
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
  isWABusinessPlatform,
  makeCacheableSignalKeyStore,
  makeWASocket,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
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
  type IncomingMessage,
  type MessageType,
  type OutgoingMedia,
  type WhatsAppAdapter,
} from '../adapter.js';
import { type ContactRef, hasIdentity, mergeRefs, parseJid, sameContact } from '../jid.js';

const IGNORED_CONTENT = new Set([
  'protocolMessage',
  'reactionMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
]);

const MAX_BACKOFF_MS = 60_000;
/** Ids de mensajes enviados por el bot que aún esperan su eco en messages.upsert. */
const MAX_OWN_SENT = 2000;
/** Mensajes con imagen o documento que se guardan para poder descargarlos (comprobantes). */
const MAX_MEDIA = 300;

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
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly ownSent = new Set<string>();
  private readonly mediaById = new Map<string, WAMessage>();
  /** Plataforma del teléfono vinculado ("smba"/"smbi" = WhatsApp Business), de las credenciales. */
  private platform: string | undefined;

  constructor(private readonly opts: BaileysAdapterOptions) {
    this.connectionId = opts.connectionId;
    this.log = opts.logger.child({ connectionId: opts.connectionId });
    this.emitter = new AdapterEmitter((err, event) => this.log.error({ err, event }, 'error en handler'));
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

  self(): ContactRef | null {
    const user = this.socket?.user;
    if (!user) return null;
    const ref = mergeRefs(parseJid(user.lid), parseJid(user.id), parseJid(user.phoneNumber));
    return hasIdentity(ref) ? ref : null;
  }

  async sendText(chatId: string, text: string): Promise<string> {
    return this.sendContent(chatId, { text });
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

  private async sendContent(chatId: string, content: Parameters<WASocket['sendMessage']>[1]): Promise<string> {
    if (!this.socket) throw new Error('Conexión no iniciada');
    // El id se genera antes de enviar para reconocer el eco del propio envío y no confundirlo
    // con un mensaje escrito a mano desde el teléfono.
    const id = generateMessageIDV2(this.socket.user?.id);
    this.rememberOwn(id);
    const sent = await this.socket.sendMessage(chatId, content, { messageId: id });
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

  isBusiness(): boolean | null {
    return this.platform ? isWABusinessPlatform(this.platform) : null;
  }

  async setChatLabel(chatId: string, labelId: string, on: boolean): Promise<void> {
    if (!this.socket) throw new Error('Conexión no iniciada');
    // Va por la sincronización de la cuenta (como WhatsApp Web): si el teléfono todavía no
    // mandó la clave, Baileys lanza "App state key not present!".
    if (on) await this.socket.addChatLabel(chatId, labelId);
    else await this.socket.removeChatLabel(chatId, labelId);
  }

  async rejectCall(call: IncomingCall): Promise<void> {
    if (!this.socket) throw new Error('Conexión no iniciada');
    await this.socket.rejectCall(call.id, call.from);
  }

  private async connect(): Promise<void> {
    await this.emitter.emit('status', this.attempts === 0 ? 'connecting' : 'reconnecting');
    const { state, saveCreds } = await useMultiFileAuthState(this.opts.authDir);
    const baileysLog = this.log.child({ lib: 'baileys' }, { level: 'warn' });

    let version: [number, number, number] | undefined;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch {
      version = undefined; // se usa la versión incluida en la librería
    }

    const socket = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLog) },
      logger: baileysLog,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldIgnoreJid: (jid) => Boolean(isJidGroup(jid) || isJidBroadcast(jid) || isJidStatusBroadcast(jid)),
      getMessage: async () => undefined,
    });
    this.socket = socket;

    this.platform = state.creds.platform;
    socket.ev.on('creds.update', (update) => {
      if (update.platform) this.platform = update.platform;
      return saveCreds();
    });

    socket.ev.on('labels.edit', (label) => {
      this.log.debug({ id: label.id, predefinedId: label.predefinedId, deleted: label.deleted }, 'diagnóstico: labels.edit');
      void this.emitter.emit('label', {
        id: label.id,
        name: label.name ?? '',
        ...(label.predefinedId ? { predefinedId: label.predefinedId } : {}),
        deleted: Boolean(label.deleted),
      });
    });

    socket.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) void this.emitter.emit('qr', qr);
      if (connection === 'open') {
        this.attempts = 0;
        this.log.info('conectado');
        void this.emitter.emit('status', 'open');
      }
      if (connection === 'close') {
        if (this.socket === socket) this.socket = null;
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output
          ?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          this.log.error('sesión cerrada desde el teléfono: borra la carpeta auth_state de esta conexión y escanea un QR nuevo');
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
        if (raw.key.fromMe && id && this.ownSent.delete(id)) continue; // eco de un envío del bot
        const msg = this.toIncoming(raw, type === 'append');
        if (msg) void this.emitter.emit('message', msg);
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
        break;
      case 'videoMessage':
        type = 'video';
        text = content.videoMessage?.caption ?? undefined;
        break;
      case 'stickerMessage':
        type = 'sticker';
        break;
    }

    if (type === 'image' || type === 'document') this.rememberMedia(id, raw);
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
    };
  }
}
