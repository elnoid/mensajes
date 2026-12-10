/**
 * Interfaces de IA. Implementaciones: Claude (iteración 4), simples sin IA (respaldo) y falsas (tests).
 * El motor de flujo solo conoce estas interfaces.
 */

export type Intent = 'ya_pague' | 'pago_mas_tarde' | 'no_me_interesa' | 'otro';

/** Una línea de la conversación, para dar contexto. */
export type ChatLine = {
  from: 'clienta' | 'negocio';
  text: string;
  at: Date;
  /** Mensaje automático del flujo (no es una respuesta personal a lo que preguntó la clienta). */
  auto?: boolean;
};

export type IntentInput = {
  connectionId: string;
  /** null = prueba del panel («Probar la IA»), sin clienta real. */
  contactId: number | null;
  text: string;
  /** Mensajes anteriores (los más recientes al final), para entender el último. */
  recent?: ChatLine[];
};

export interface IntentClassifier {
  classify(input: IntentInput): Promise<Intent>;
}

/** Cómo se validó el destinatario: por RUT, o por titular + banco cuando el comprobante no muestra RUT. */
export type RecipientMatch = 'rut' | 'titular_banco';

export type ReceiptData = {
  isReceipt: boolean;
  successful: boolean | null;
  recipientName: string | null;
  recipientRut: string | null;
  recipientBank: string | null;
  recipientAccount: string | null;
  amount: number | null;
  date: string | null;
  operationNumber: string | null;
};

export type ReceiptVerdict = {
  status: 'valid' | 'doubtful' | 'not_receipt';
  amount?: number | null;
  reason?: string;
  recipientMatch?: RecipientMatch;
  operationNumber?: string | null;
  /** Datos leídos del comprobante (se guardan en payments). */
  data?: ReceiptData;
};

export type ReceiptInput = {
  connectionId: string;
  contactId: number;
  messageId: string;
  caption?: string;
  /** Imagen o PDF recibido. */
  media?: { data: Buffer; mimetype: string };
  /** Datos de la cuenta que debe recibir la transferencia (texto de banco.txt). */
  account: string;
};

export interface ReceiptReader {
  read(input: ReceiptInput): Promise<ReceiptVerdict>;
}

/** Fecha pedida por la clienta. `explicitTime`: dijo una hora concreta ("a las 18", "en 2 horas"). */
export type WhenResult = { at: Date; explicitTime: boolean };

export type WhenInput = { connectionId?: string; contactId?: number | null; text: string; now: Date; timeZone: string };

export interface WhenParser {
  parse(input: WhenInput): Promise<WhenResult | null>;
}

export type ReplyInput = {
  connectionId: string;
  /** null = prueba del panel («Probar la IA»), sin clienta real. */
  contactId: number | null;
  /** Prompt de la conexión (prompts/<nombre>.md con variables ya resueltas). */
  prompt: string;
  contactName: string | null;
  /** En qué parte del flujo está la clienta, en palabras. */
  situation: string;
  history: ChatLine[];
  now: Date;
  timeZone: string;
};

export type ReplyResult = {
  /** false si no hace falta responder (p. ej. "ok", "gracias" ya respondido). */
  respond: boolean;
  reply: string;
  /** La IA no sabe responder bien: se avisa al chat "Yo". */
  needsHuman: boolean;
  humanReason: string | null;
};

export interface ReplyWriter {
  /** null si la IA no está disponible (error o rechazo). */
  write(input: ReplyInput): Promise<ReplyResult | null>;
}

export type AiServices = {
  intents: IntentClassifier;
  receipts: ReceiptReader;
  when: WhenParser;
  replies: ReplyWriter;
};
