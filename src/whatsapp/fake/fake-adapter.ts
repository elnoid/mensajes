import {
  AdapterEmitter,
  type AdapterEvents,
  type ConnectionStatus,
  type Handler,
  type IncomingCall,
  type IncomingMessage,
  type WhatsAppAdapter,
} from '../adapter.js';
import { chatJidFor, type ContactRef, sameContact } from '../jid.js';

/** Contador global: los ids no se repiten aunque se creen varios adaptadores (reinicios en tests). */
let globalSeq = 0;

export type SentMessage = { chatId: string; text: string; id: string };

type SimulatedMessage = Partial<Omit<IncomingMessage, 'isSelfChat'>> & { contact: ContactRef };
type SimulatedCall = Partial<IncomingCall> & { contact: ContactRef };

/** Adaptador en memoria para tests: simula mensajes y llamadas entrantes y registra lo enviado. */
export class FakeAdapter implements WhatsAppAdapter {
  readonly sent: SentMessage[] = [];
  readonly rejectedCalls: IncomingCall[] = [];
  readonly errors: unknown[] = [];
  status: ConnectionStatus = 'stopped';
  private readonly emitter = new AdapterEmitter((err) => this.errors.push(err));

  constructor(
    readonly connectionId: string,
    private readonly selfRef: ContactRef = { lid: '900000000000001', phone: '56900000001' },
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
    const id = `fake-out-${++globalSeq}`;
    this.sent.push({ chatId, text, id });
    return id;
  }

  async rejectCall(call: IncomingCall): Promise<void> {
    this.rejectedCalls.push(call);
  }

  /** Simula un mensaje. Devuelve el mensaje emitido (útil para reenviarlo y probar duplicados). */
  async simulateMessage(partial: SimulatedMessage): Promise<IncomingMessage> {
    const msg: IncomingMessage = {
      connectionId: this.connectionId,
      id: `fake-in-${++globalSeq}`,
      chatId: chatJidFor(partial.contact),
      fromMe: false,
      offline: false,
      type: 'text',
      timestamp: new Date(),
      ...partial,
      isSelfChat: sameContact(partial.contact, this.selfRef),
    };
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
      date: new Date(),
      ...partial,
    });
  }

  private async setStatus(status: ConnectionStatus): Promise<void> {
    this.status = status;
    await this.emitter.emit('status', status);
  }
}
