import {
  AdapterEmitter,
  type AdapterEvents,
  type ChatPresence,
  type ConnectionStatus,
  type Handler,
  type IncomingCall,
  type IncomingMessage,
  type OutgoingMedia,
  type WaLabel,
  type WhatsAppAdapter,
} from '../adapter.js';
import { chatJidFor, type ContactRef, sameContact } from '../jid.js';

/** Contador global: los ids no se repiten aunque se creen varios adaptadores (reinicios en tests). */
let globalSeq = 0;

/** Envío registrado. `kind` es 'text' o el tipo de media; `file` es el nombre del archivo en disco. */
export type SentMessage = {
  chatId: string;
  id: string;
  kind: 'text' | OutgoingMedia['kind'];
  text?: string;
  file?: string;
  fileName?: string;
  mimetype?: string;
  at: Date;
};

export type PresenceUpdate = { chatId: string; presence: ChatPresence; at: Date };

type SimulatedMessage = Partial<Omit<IncomingMessage, 'isSelfChat'>> & {
  contact: ContactRef;
  /** Contenido del archivo (imagen o PDF) que devolverá downloadMedia. */
  media?: Buffer;
};
type SimulatedCall = Partial<IncomingCall> & { contact: ContactRef };

/** Adaptador en memoria para tests: simula mensajes y llamadas entrantes y registra lo enviado. */
export class FakeAdapter implements WhatsAppAdapter {
  readonly sent: SentMessage[] = [];
  readonly presences: PresenceUpdate[] = [];
  private readonly media = new Map<string, Buffer>();
  /** Si se asigna, los envíos fallan con este error (para probar reintentos). */
  failNextSends = 0;
  readonly rejectedCalls: IncomingCall[] = [];
  readonly errors: unknown[] = [];
  status: ConnectionStatus = 'stopped';
  /** ¿Es WhatsApp Business? (null: desconocido). */
  business: boolean | null = true;
  /** Etiquetas que existen en el "teléfono", por id. */
  readonly labels = new Map<string, WaLabel>();
  /** Etiquetas puestas en cada chat (chatId → ids). */
  readonly chatLabels = new Map<string, Set<string>>();
  /** Llamadas a setChatLabel, incluidas las fallidas. */
  readonly labelCalls: { chatId: string; labelId: string; on: boolean; ok: boolean }[] = [];
  /** Las próximas N llamadas a setChatLabel fallan con este error. */
  failNextLabels = 0;
  labelError = 'App state key not present!';
  private readonly emitter = new AdapterEmitter((err) => this.errors.push(err));

  constructor(
    readonly connectionId: string,
    private readonly selfRef: ContactRef = { lid: '900000000000001', phone: '56900000001' },
    private readonly now: () => Date = () => new Date(),
  ) {}

  on<E extends keyof AdapterEvents>(event: E, handler: Handler<AdapterEvents[E]>): void {
    this.emitter.on(event, handler);
  }

  self(): ContactRef | null {
    return this.status === 'open' ? this.selfRef : null;
  }

  async start(): Promise<void> {
    await this.setStatus('open');
  }

  async stop(): Promise<void> {
    await this.setStatus('stopped');
  }

  async sendText(chatId: string, text: string): Promise<string> {
    return this.record({ chatId, kind: 'text', text });
  }

  async sendMedia(chatId: string, media: OutgoingMedia): Promise<string> {
    return this.record({
      chatId,
      kind: media.kind,
      file: media.path.split(/[/\\]/).pop()!,
      ...(media.kind === 'image' && media.caption ? { text: media.caption } : {}),
      ...(media.kind === 'document' ? { fileName: media.fileName, mimetype: media.mimetype ?? 'application/pdf' } : {}),
      ...(media.kind === 'voice' ? { mimetype: 'audio/ogg; codecs=opus' } : {}),
    });
  }

  async sendPresence(chatId: string, presence: ChatPresence): Promise<void> {
    this.presences.push({ chatId, presence, at: this.now() });
  }

  isBusiness(): boolean | null {
    return this.business;
  }

  async setChatLabel(chatId: string, labelId: string, on: boolean): Promise<void> {
    if (this.failNextLabels > 0) {
      this.failNextLabels -= 1;
      this.labelCalls.push({ chatId, labelId, on, ok: false });
      throw new Error(this.labelError);
    }
    this.labelCalls.push({ chatId, labelId, on, ok: true });
    const set = this.chatLabels.get(chatId) ?? new Set<string>();
    if (on) set.add(labelId);
    else set.delete(labelId);
    this.chatLabels.set(chatId, set);
  }

  /** Simula que en el teléfono se crea, cambia o borra una etiqueta (como el aviso de Baileys). */
  async simulateLabel(label: Omit<WaLabel, 'deleted'> & { deleted?: boolean }): Promise<void> {
    const full: WaLabel = { deleted: false, ...label };
    this.labels.set(full.id, full);
    await this.emitter.emit('label', full);
  }

  private record(m: Omit<SentMessage, 'id' | 'at'>): string {
    if (this.failNextSends > 0) {
      this.failNextSends -= 1;
      throw new Error('envío falso fallido');
    }
    const id = `fake-out-${++globalSeq}`;
    this.sent.push({ ...m, id, at: this.now() });
    return id;
  }

  async downloadMedia(msg: IncomingMessage): Promise<Buffer | null> {
    return this.media.get(msg.id) ?? null;
  }

  async rejectCall(call: IncomingCall): Promise<void> {
    this.rejectedCalls.push(call);
  }

  /** Simula un mensaje. Devuelve el mensaje emitido (útil para reenviarlo y probar duplicados). */
  async simulateMessage(simulated: SimulatedMessage): Promise<IncomingMessage> {
    const { media, ...partial } = simulated;
    const msg: IncomingMessage = {
      connectionId: this.connectionId,
      id: `fake-in-${++globalSeq}`,
      chatId: chatJidFor(partial.contact),
      fromMe: false,
      offline: false,
      type: 'text',
      timestamp: this.now(),
      ...partial,
      isSelfChat: sameContact(partial.contact, this.selfRef),
    };
    if (media) this.media.set(msg.id, media);
    await this.emitter.emit('message', msg);
    return msg;
  }

  async emitMessage(msg: IncomingMessage): Promise<void> {
    await this.emitter.emit('message', msg);
  }

  async simulateCall(partial: SimulatedCall): Promise<void> {
    await this.emitter.emit('call', {
      connectionId: this.connectionId,
      id: `fake-call-${++globalSeq}`,
      from: chatJidFor(partial.contact),
      isVideo: false,
      isGroup: false,
      date: this.now(),
      ...partial,
    });
  }

  /** Simula que WhatsApp pide escanear un QR (desconectado hasta que se "escanea" con simulateStatus('open')). */
  async simulateQr(qr: string): Promise<void> {
    await this.setStatus('qr');
    await this.emitter.emit('qr', qr);
  }

  async simulateStatus(status: ConnectionStatus): Promise<void> {
    await this.setStatus(status);
  }

  private async setStatus(status: ConnectionStatus): Promise<void> {
    this.status = status;
    await this.emitter.emit('status', status);
  }
}
