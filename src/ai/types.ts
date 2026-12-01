/**
 * Interfaces de IA. En la iteración 3 hay implementaciones simples (palabras clave, reglas) y
 * falsas para tests; en la iteración 4 se reemplazan por Claude sin tocar el motor de flujo.
 */

export type Intent = 'ya_pague' | 'pago_mas_tarde' | 'no_me_interesa' | 'otro';

export type IntentInput = { connectionId: string; contactId: number; text: string };

export interface IntentClassifier {
  classify(input: IntentInput): Promise<Intent>;
}

export type ReceiptVerdict = {
  status: 'valid' | 'doubtful' | 'not_receipt';
  amount?: number;
  reason?: string;
};

export type ReceiptInput = { connectionId: string; contactId: number; messageId: string; caption?: string };

export interface ReceiptReader {
  read(input: ReceiptInput): Promise<ReceiptVerdict>;
}

/** Fecha pedida por la clienta. `explicitTime`: dijo una hora concreta ("a las 18", "en 2 horas"). */
export type WhenResult = { at: Date; explicitTime: boolean };

export type WhenInput = { text: string; now: Date; timeZone: string };

export interface WhenParser {
  parse(input: WhenInput): Promise<WhenResult | null>;
}

export type AiServices = { intents: IntentClassifier; receipts: ReceiptReader; when: WhenParser };
