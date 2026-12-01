import { localDayAt, localParts } from '../core/time.js';
import { normalizeText } from '../flows/normalize.js';
import type {
  Intent,
  IntentClassifier,
  IntentInput,
  ReceiptReader,
  ReceiptVerdict,
  ReplyResult,
  ReplyWriter,
  WhenInput,
  WhenParser,
  WhenResult,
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

const DAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];

/**
 * Intérprete de fechas simple en español (provisorio hasta la iteración 4):
 * "en 2 horas", "en 30 minutos", "a las 18", "mañana a las 10:30", "pasado mañana", "el viernes",
 * "en la tarde", "en la noche", "fin de mes". Sin hora explícita usa 10:00.
 */
export class SimpleWhenParser implements WhenParser {
  async parse({ text, now, timeZone }: WhenInput): Promise<WhenResult | null> {
    const t = normalizeText(text);

    const rel = /en (\d{1,3}|una|un|media) (hora|horas|minuto|minutos|min)\b/.exec(t);
    if (rel) {
      const n = rel[1] === 'una' || rel[1] === 'un' ? 1 : rel[1] === 'media' ? 0.5 : Number(rel[1]);
      const ms = rel[2]!.startsWith('h') ? n * 3600_000 : n * 60_000;
      return { at: new Date(now.getTime() + ms), explicitTime: true };
    }

    const local = localParts(now, timeZone);
    let addDays: number | null = null;
    const withoutPartOfDay = t.replace(/(en|por|de) la manana/g, ' ');
    if (/pasado manana/.test(t)) addDays = 2;
    else if (/\bmanana\b/.test(withoutPartOfDay)) addDays = 1;
    else if (/\bhoy\b/.test(t)) addDays = 0;
    const day = DAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(t));
    if (addDays === null && day >= 0) addDays = ((day - local.weekday + 7) % 7) || 7;
    if (addDays === null && /fin de mes/.test(t)) {
      const last = new Date(Date.UTC(local.year, local.month, 0)).getUTCDate();
      addDays = last - local.day;
    }

    let hour: number | null = null;
    let minute = 0;
    const clock = /a las (\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|hrs|horas)?/.exec(t);
    if (clock) {
      hour = Number(clock[1]);
      minute = clock[2] ? Number(clock[2]) : 0;
      if (clock[3] === 'pm' && hour < 12) hour += 12;
      else if (!clock[3] && hour >= 1 && hour <= 7) hour += 12; // "a las 6" → 18:00
      if (hour > 23 || minute > 59) hour = null;
    }
    let partOfDay: number | null = null;
    if (/(en|por) la tarde/.test(t)) partOfDay = 16;
    else if (/(en|por) la noche|esta noche/.test(t)) partOfDay = 20;
    else if (/(en|por) la manana/.test(t)) partOfDay = 10;

    if (addDays === null && hour === null && partOfDay === null) return null;
    const h = hour ?? partOfDay ?? 10;
    let at = localDayAt(now, addDays ?? 0, h, minute, timeZone);
    if (addDays === null && at.getTime() <= now.getTime()) at = localDayAt(now, 1, h, minute, timeZone);
    return { at, explicitTime: hour !== null };
  }
}

/** Sin IA no se responden mensajes fuera del flujo: quedan guardados. */
export class NoReplyWriter implements ReplyWriter {
  async write(): Promise<ReplyResult | null> {
    return null;
  }
}
