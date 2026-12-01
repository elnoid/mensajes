import {
  AdapterEmitter,
  type AdapterEvents,
  type ConnectionStatus,
  type Handler,
  type IncomingCall,
  type IncomingMessage,
  type WhatsAppAdapter,
} from '../adapter.js';

export type SentMessage = { chatId: string; text: string; id: string };

/** Adaptador en memoria para tests: simula mensajes y llamadas entrantes y registra lo enviado. */
export class FakeAdapter implements WhatsAppAdapter {
  readonly sent: SentMessage[] = [];
  readonly rejectedCalls: IncomingCall[] = [];
  readonly errors: unknown[] = [];
  status: ConnectionStatus = 'stopped';
  private readonly emitter = new AdapterEmitter((err) => this.errors.push(err));
  private seq = 0;

  constructor(readonly connectionId: string) {}

  on<E extends keyof AdapterEvents>(event: E, handler: Handler<AdapterEvents[E]>): void {
    this.emitter.on(event, handler);
  }

  async start(): Promise<void> {
    await this.setStatus('open');
  }

  async stop(): Promise<void> {
    await this.setStatus('stopped');
  }

  async sendText(chatId: string, text: string): Promise<string> {
    const id = `fake-out-${++this.seq}`;
    this.sent.push({ chatId, text, id });
    return id;
  }

  async rejectCall(call: IncomingCall): Promise<void> {
    this.rejectedCalls.push(call);
  }

  async simulateMessage(partial: Partial<IncomingMessage> & Pick<IncomingMessage, 'chatId'>): Promise<void> {
    await this.emitter.emit('message', {
      connectionId: this.connectionId,
      id: `fake-in-${++this.seq}`,
      fromMe: false,
      type: 'text',
      timestamp: new Date(),
      ...partial,
    });
  }

  async simulateCall(partial: Partial<IncomingCall> & Pick<IncomingCall, 'from'>): Promise<void> {
    await this.emitter.emit('call', {
      connectionId: this.connectionId,
      id: `fake-call-${++this.seq}`,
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
