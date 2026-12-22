import type { ContactRef } from './jid.js';

export type { ContactRef };

/**
 * Interfaz única hacia WhatsApp. El resto del sistema nunca importa Baileys directamente:
 * así el flujo se prueba con el adaptador falso sin tocar un número real.
 */

export type MessageType = 'text' | 'image' | 'document' | 'audio' | 'video' | 'sticker' | 'other';

/**
 * Anuncio de origen de un mensaje (Click to WhatsApp): la clienta tocó «Enviar mensaje» en un anuncio
 * de Facebook o Instagram. `id` es el id del anuncio en Meta (el mismo que da Meta Ads por anuncio).
 */
export type AdReferral = { id: string; title?: string; url?: string; clid?: string };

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
  /** Tipo de archivo de imágenes, documentos, audios y videos (p. ej. image/jpeg, application/pdf). */
  mimetype?: string;
  /** Nombre visible de un documento. */
  fileName?: string;
  pushName?: string;
  timestamp: Date;
  /** Anuncio del que viene el mensaje (solo el primero de una conversación iniciada desde un anuncio). */
  ad?: AdReferral;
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

/**
 * Plantilla aprobada por Meta (API oficial): lo único que se puede enviar pasadas 24 h del último mensaje
 * de la clienta. `params` son los valores de {{1}}, {{2}}… del cuerpo de la plantilla, en orden.
 */
export type OutgoingTemplate = { name: string; language: string; params: string[] };

/** Ventana de atención de la API oficial: se escribe libremente hasta 24 h después del último mensaje de la clienta. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Entrega de un mensaje enviado, según WhatsApp. */
export type DeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';

/** Tope de un archivo recibido: más grande no se descarga (queda solo su descripción en el chat). */
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

/** Presencia visible en el chat: "escribiendo…", "grabando audio…" o nada. */
export type ChatPresence = 'composing' | 'recording' | 'paused';

/** Resultado de etiquetar un chat en WhatsApp. */
export type LabelResult = { ok: true; labelId: string; created: boolean } | { ok: false; reason: string };

export type ConnectionStatus = 'connecting' | 'qr' | 'open' | 'reconnecting' | 'logged_out' | 'stopped';

export type AdapterEvents = {
  message: IncomingMessage;
  call: IncomingCall;
  /** Texto del QR para emparejar (se muestra en terminal o panel, nunca se guarda). */
  qr: string;
  status: ConnectionStatus;
  /** Cambió la entrega de un mensaje enviado (`detail`: motivo si falló). */
  delivery: { id: string; status: DeliveryStatus; detail?: string };
};

export type Handler<T> = (payload: T) => void | Promise<void>;

export interface WhatsAppAdapter {
  readonly connectionId: string;
  /**
   * true en la API oficial de Meta: sin chat «Yo» (los avisos van solo al panel) y con ventana de 24 h
   * (fuera de ella solo se envían plantillas con `sendTemplate`). Ausente o false: QR, sin esos límites.
   */
  readonly official?: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  /**
   * Desvincula este dispositivo del teléfono (cierra la sesión de WhatsApp) y borra las credenciales
   * locales. Sirve también cuando la sesión ya se cerró desde el teléfono. Termina con estado 'stopped';
   * al volver a iniciar se pide un QR nuevo.
   */
  logout(): Promise<void>;
  /**
   * Pide el código de 8 caracteres para vincular `phone` (con código de país, solo dígitos) escribiéndolo en
   * el teléfono, sin escanear el QR. Solo mientras WhatsApp espera la vinculación (estado 'qr'); el código deja
   * de servir cuando cambia el estado. La API oficial no lo tiene.
   */
  requestPairingCode?(phone: string): Promise<string>;
  /** Identidad del número conectado (null antes de conectar). */
  self(): ContactRef | null;
  /** Envía texto y devuelve el id del mensaje enviado. */
  sendText(chatId: string, text: string): Promise<string>;
  /** Envía nota de voz (OGG Opus, ptt), imagen o documento y devuelve el id del mensaje. */
  sendMedia(chatId: string, media: OutgoingMedia): Promise<string>;
  /** Envía una plantilla aprobada (solo la API oficial). */
  sendTemplate?(chatId: string, template: OutgoingTemplate): Promise<string>;
  /** Muestra "escribiendo…"/"grabando audio…" en el chat. Los errores no deben cortar el flujo. */
  sendPresence(chatId: string, presence: ChatPresence): Promise<void>;
  rejectCall(call: IncomingCall): Promise<void>;
  /**
   * Pone al chat una etiqueta de WhatsApp Business (p. ej. «Pagado»); si no existe con ese nombre, la
   * crea. Solo funciona en números de WhatsApp Business: si no se puede, devuelve el motivo sin lanzar.
   */
  labelChat(chatId: string, label: string): Promise<LabelResult>;
  /** Descarga el archivo de un mensaje recibido hace poco (null si no se puede o pesa más de MAX_DOWNLOAD_BYTES). */
  downloadMedia(msg: IncomingMessage): Promise<Buffer | null>;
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
