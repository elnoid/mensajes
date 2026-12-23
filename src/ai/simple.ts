import { normalizeText } from '../flows/normalize.js';
import type {
  Intent,
  IntentClassifier,
  IntentInput,
  ReceiptReader,
  ReceiptVerdict,
  ReplyPlan,
  ReplyResult,
  ReplyWriter,
} from './types.js';

/**
 * Clasificador por palabras clave (provisorio hasta la IA de la iteración 4).
 * Compara el texto normalizado (sin tildes ni mayúsculas).
 */
const KEYWORDS: [Intent, string[]][] = [
  ['no_me_interesa', ['no me interesa', 'no estoy interesada', 'no estoy interesado', 'no gracias']],
  [
    'ya_pague',
    ['ya pague', 'ya transferi', 'ya hice la transferencia', 'ya hice el aporte', 'ya aporte', 'ya deposite', 'ya te transferi'],
  ],
  ['pago_mas_tarde', ['mas tarde', 'despues', 'luego', 'otro dia', 'fin de mes', 'cuando me paguen', 'manana']],
];

export class KeywordIntentClassifier implements IntentClassifier {
  async classify({ text }: IntentInput): Promise<Intent> {
    const t = normalizeText(text);
    for (const [intent, words] of KEYWORDS) if (words.some((w) => t.includes(w))) return intent;
    return 'otro';
  }
}

/** Lector de comprobantes sin IA: devuelve siempre el mismo veredicto ("dudoso" por seguridad). */
export class FixedReceiptReader implements ReceiptReader {
  constructor(private readonly status: ReceiptVerdict['status'] = 'doubtful') {}

  async read(): Promise<ReceiptVerdict> {
    return { status: this.status, reason: 'lectura automática no disponible (iteración 4)' };
  }
}

/** Sin IA no se responden mensajes fuera del flujo: quedan guardados. */
export class NoReplyWriter implements ReplyWriter {
  async plan(): Promise<ReplyPlan | null> {
    return null;
  }

  async write(): Promise<ReplyResult | null> {
    return null;
  }
}
