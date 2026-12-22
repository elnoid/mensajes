import {
  AdapterEmitter,
  type AdapterEvents,
  type ChatPresence,
  type ConnectionStatus,
  type DeliveryStatus,
  type Handler,
  type IncomingCall,
  type IncomingMessage,
  type LabelResult,
  type OutgoingMedia,
  type OutgoingTemplate,
  type WhatsAppAdapter,
} from '../adapter.js';
import { chatJidFor, type ContactRef, sameContact } from '../jid.js';
import { findLabel, labelDisplayName, nextLabelId, type WaLabel } from '../labels.js';

/** Contador global: los ids no se repiten aunque se creen varios adaptadores (reinicios en tests). */
let globalSeq = 0;

/** Envío registrado. `kind` es 'text' o el tipo de media; `file` es el nombre del archivo en disco. */
export type SentMessage = {
  chatId: string;
  id: string;
  kind: 'text' | 'template' | OutgoingMedia['kind'];
  /** Plantilla enviada (kind 'template'). */
  template?: OutgoingTemplate;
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
  /** Etiquetas de WhatsApp Business del número (como las ve la app). */
  readonly labels: WaLabel[] = [];
  /** Etiquetas puestas a cada chat (chatId → ids de etiqueta). */
  readonly chatLabels = new Map<string, string[]>();
  /** true: se comporta como la API oficial (ventana de 24 h, plantillas, sin chat «Yo»). */
  official = false;
  /** Si es true, el número no es de WhatsApp Business y no se puede etiquetar. */
  noBusiness = false;
  private readonly media = new Map<string, Buffer>();
  /** Si se asigna, los envíos fallan con este error (para probar reintentos). */
  failNextSends = 0;
  readonly rejectedCalls: IncomingCall[] = [];
  readonly errors: unknown[] = [];
  status: ConnectionStatus = 'stopped';
  /** Veces que se desvinculó (logout). */
  loggedOut = 0;
  private qrSeq = 0;
  private readonly emitter = new AdapterEmitter((err) => this.errors.push(err));

  constructor(
    readonly connectionId: string,
    private readonly selfRef: ContactRef = { lid: '900000000000001', phone: '56900000001' },
    private readonly now: () => Date = () => new Date(),
    /** 'qr': al iniciar pide escanear (como un número nuevo); por defecto se conecta de inmediato. */
    private readonly startWith: 'open' | 'qr' = 'open',
  ) {}

  on<E extends keyof AdapterEvents>(event: E, handler: Handler<AdapterEvents[E]>): void {
    this.emitter.on(event, handler);
  }

  self(): ContactRef | null {
    return this.status === 'open' ? this.selfRef : null;
  }

  async start(): Promise<void> {
    if (this.startWith === 'qr') await this.simulateQr(this.nextQr());
    else await this.setStatus('open');
  }

  async stop(): Promise<void> {
    await this.setStatus('stopped');
  }

  async logout(): Promise<void> {
    this.loggedOut += 1;
    await this.setStatus('stopped');
  }

  /** Teléfonos para los que se pidió un código de vinculación. */
  readonly pairingRequests: string[] = [];

  async requestPairingCode(phone: string): Promise<string> {
    if (this.status !== 'qr') throw new Error('no espera una vinculación');
    this.pairingRequests.push(phone);
    return `DEMO${String(this.pairingRequests.length).padStart(4, '0')}`;
  }

  /** Texto de un QR de mentira (cambia cada vez, como el de WhatsApp). */
  nextQr(): string {
    this.qrSeq += 1;
    return `QR-DE-PRUEBA-${this.connectionId}-${this.qrSeq}-NO-ES-REAL`;
  }

  async sendText(chatId: string, text: string): Promise<string> {
    return this.record({ chatId, kind: 'text', text });
  }

  async sendTemplate(chatId: string, template: OutgoingTemplate): Promise<string> {
    if (!this.official) throw new Error('las plantillas son solo de la API oficial');
    return this.record({ chatId, kind: 'template', text: template.name, template });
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

  async labelChat(chatId: string, label: string): Promise<LabelResult> {
    if (this.noBusiness) return { ok: false, reason: 'el número no es de WhatsApp Business' };
    let found = findLabel(this.labels, label);
    const created = !found;
    if (!found) {
      found = { id: nextLabelId(this.labels), name: labelDisplayName(label), deleted: false };
      this.labels.push(found);
    }
    const list = this.chatLabels.get(chatId) ?? [];
    if (!list.includes(found.id)) list.push(found.id);
    this.chatLabels.set(chatId, list);
    return { ok: true, labelId: found.id, created };
  }

  /** Nombres de las etiquetas de WhatsApp que tiene un chat. */
  labelsOf(chatId: string): string[] {
    return (this.chatLabels.get(chatId) ?? []).map((id) => this.labels.find((l) => l.id === id)?.name ?? id);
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

  /** Simula el aviso de entrega de un mensaje enviado. */
  async simulateDelivery(id: string, status: DeliveryStatus, detail?: string): Promise<void> {
    await this.emitter.emit('delivery', { id, status, ...(detail ? { detail } : {}) });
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
