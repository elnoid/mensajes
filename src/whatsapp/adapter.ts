import type { ContactRef } from './jid.js';

export type { ContactRef };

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
  /** Contacto del chat (LID y/o teléfono). Vacío si no es un chat individual. */
  contact: ContactRef;
  /** Chat contigo mismo ("Yo"): canal de comandos y avisos. */
  isSelfChat: boolean;
  /** Mensaje entregado al reconectar (llegó mientras el bot estaba desconectado). */
  offline: boolean;
  /** true si lo escribió el dueño del número desde otro dispositivo. Los envíos del bot no se emiten. */
  fromMe: boolean;
  type: MessageType;
  text?: string;
  /** Tipo de archivo de imágenes y documentos (p. ej. image/jpeg, application/pdf). */
  mimetype?: string;
  /** Nombre visible de un documento. */
  fileName?: string;
  pushName?: string;
  timestamp: Date;
};

export type IncomingCall = {
  connectionId: string;
  id: string;
  from: string;
  contact: ContactRef;
  isVideo: boolean;
  isGroup: boolean;
  date: Date;
};

/** Archivo a enviar. `path` es una ruta local (data/media/<connection_id>/...). */
export type OutgoingMedia =
  | { kind: 'voice'; path: string }
  | { kind: 'image'; path: string; caption?: string }
  | { kind: 'document'; path: string; fileName: string; mimetype?: string };

/** Presencia visible en el chat: "escribiendo…", "grabando audio…" o nada. */
export type ChatPresence = 'composing' | 'recording' | 'paused';

export type ConnectionStatus = 'connecting' | 'qr' | 'open' | 'reconnecting' | 'logged_out' | 'stopped';

/**
 * Etiqueta de WhatsApp Business ("Pagado", "Pedido nuevo"…). Se identifica por `id`; el nombre
 * lo pone quien la crea en el teléfono. Las predefinidas traen `predefinedId`.
 */
export type WaLabel = { id: string; name: string; predefinedId?: string; deleted: boolean };

export type AdapterEvents = {
  message: IncomingMessage;
  call: IncomingCall;
  /** Texto del QR para emparejar (se muestra en terminal o panel, nunca se guarda). */
  qr: string;
  status: ConnectionStatus;
  /**
   * Una etiqueta de WhatsApp Business creada, cambiada o borrada. Llegan todas al vincular el
   * teléfono y después solo los cambios: quien escucha debe guardarlas.
   */
  label: WaLabel;
};

export type Handler<T> = (payload: T) => void | Promise<void>;

export interface WhatsAppAdapter {
  readonly connectionId: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Identidad del número conectado (null antes de conectar). */
  self(): ContactRef | null;
  /** Envía texto y devuelve el id del mensaje enviado. */
  sendText(chatId: string, text: string): Promise<string>;
  /** Envía nota de voz (OGG Opus, ptt), imagen o documento y devuelve el id del mensaje. */
  sendMedia(chatId: string, media: OutgoingMedia): Promise<string>;
  /** Muestra "escribiendo…"/"grabando audio…" en el chat. Los errores no deben cortar el flujo. */
  sendPresence(chatId: string, presence: ChatPresence): Promise<void>;
  rejectCall(call: IncomingCall): Promise<void>;
  /** Descarga la imagen o documento de un mensaje recibido hace poco (null si no se puede). */
  downloadMedia(msg: IncomingMessage): Promise<Buffer | null>;
  /** true si el número usa WhatsApp Business; null si aún no se sabe (sin vincular). */
  isBusiness(): boolean | null;
  /**
   * Pone (`on`) o quita una etiqueta de WhatsApp Business en un chat. Puede fallar (sin clave de
   * sincronización, red): quien llama decide qué hacer; nunca debe cortar el flujo.
   */
  setChatLabel(chatId: string, labelId: string, on: boolean): Promise<void>;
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
