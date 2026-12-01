/**
 * Interfaz única hacia WhatsApp. El resto del sistema nunca importa Baileys directamente:
 * así el flujo se prueba con el adaptador falso sin tocar un número real.
 */

export type MessageType = 'text' | 'image' | 'document' | 'audio' | 'video' | 'sticker' | 'other';

export type IncomingMessage = {
  connectionId: string;
  /** Id del mensaje en WhatsApp (único por conexión). */
  id: string;
  /** Chat al que se responde. */
  chatId: string;
  /** Identificador alternativo del chat (número de teléfono cuando chatId es un LID). */
  chatIdAlt?: string;
  fromMe: boolean;
  type: MessageType;
  text?: string;
  pushName?: string;
  timestamp: Date;
};

export type IncomingCall = {
  connectionId: string;
  id: string;
  from: string;
  isVideo: boolean;
  isGroup: boolean;
  date: Date;
};

export type ConnectionStatus = 'connecting' | 'qr' | 'open' | 'reconnecting' | 'logged_out' | 'stopped';

export type AdapterEvents = {
  message: IncomingMessage;
  call: IncomingCall;
  /** Texto del QR para emparejar (se muestra en terminal o panel, nunca se guarda). */
  qr: string;
  status: ConnectionStatus;
};

export type Handler<T> = (payload: T) => void | Promise<void>;

export interface WhatsAppAdapter {
  readonly connectionId: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Envía texto y devuelve el id del mensaje enviado. */
  sendText(chatId: string, text: string): Promise<string>;
  rejectCall(call: IncomingCall): Promise<void>;
  on<E extends keyof AdapterEvents>(event: E, handler: Handler<AdapterEvents[E]>): void;
}

/** Emisor tipado mínimo compartido por los adaptadores. Los errores de un handler no tumban al resto. */
export class AdapterEmitter {
  private handlers: { [E in keyof AdapterEvents]?: Handler<AdapterEvents[E]>[] } = {};

  constructor(private readonly onError: (err: unknown, event: string) => void) {}

  on<E extends keyof AdapterEvents>(event: E, handler: Handler<AdapterEvents[E]>): void {
    const list = (this.handlers[event] ??= []) as Handler<AdapterEvents[E]>[];
    list.push(handler);
  }

  async emit<E extends keyof AdapterEvents>(event: E, payload: AdapterEvents[E]): Promise<void> {
    const list = (this.handlers[event] ?? []) as Handler<AdapterEvents[E]>[];
    for (const handler of list) {
      try {
        await handler(payload);
      } catch (err) {
        this.onError(err, event);
      }
    }
  }
}
