import { z } from 'zod';
import { localParts, zonedToUtc } from '../core/time.js';
import { ClaudeService } from './claude.js';
import { KeywordIntentClassifier, SimpleWhenParser } from './simple.js';
import type { ChatLine, Intent, IntentClassifier, IntentInput, WhenInput, WhenParser, WhenResult } from './types.js';

export const INTENT_SYSTEM = `Clasificas el ÚLTIMO mensaje de una clienta en un chat de WhatsApp de un emprendimiento chileno que le entrega material o productos y le pide un pago o aporte por transferencia.
En este punto la clienta ya recibió el material y los datos para transferir.

Intenciones posibles:
- ya_pague: dice que ya transfirió, aportó o pagó, o que lo acaba de hacer, aunque no mande el comprobante. Ej.: "listo, ya te transferí", "hecho!", "ya hice el aporte de 5 lucas", "te deposité recién".
- pago_mas_tarde: quiere aportar pero más adelante, pide plazo, dice cuándo o pide que se lo recuerden. Ej.: "a fin de mes", "cuando me paguen", "mañana te transfiero", "ahora no puedo pero después sí", "el viernes", "recuérdame mañana".
- no_me_interesa: no va a aportar, no le interesa o pide que no le escriban más. Ej.: "no gracias", "no voy a aportar", "no me escriban más".
- otro: cualquier otra cosa: preguntas, agradecimientos, comentarios, saludos, dudas sobre el material o sobre cómo transferir. Ej.: "gracias!! qué lindo", "¿el material viene en PDF?", "¿a qué cuenta era?".

Usa los mensajes anteriores solo para entender el último. Si dudas entre una intención y "otro", elige "otro".`;

const IntentSchema = z.object({ intent: z.enum(['ya_pague', 'pago_mas_tarde', 'no_me_interesa', 'otro']) });

export function formatHistory(lines: ChatLine[]): string {
  return lines
    .map((l) => `${l.from === 'clienta' ? 'Clienta' : l.auto ? 'Negocio (mensaje automático)' : 'Negocio'}: ${l.text}`)
    .join('\n');
}

/** Mensajes de la clienta posteriores a la última respuesta personal (los automáticos no cuentan). */
export function unansweredLines(lines: ChatLine[]): ChatLine[] {
  let lastPersonal = -1;
  lines.forEach((l, i) => {
    if (l.from === 'negocio' && !l.auto) lastPersonal = i;
  });
  return lines.slice(lastPersonal + 1).filter((l) => l.from === 'clienta');
}

/** Intención con Claude; si la IA no responde, usa las palabras clave. */
export class ClaudeIntentClassifier implements IntentClassifier {
  private readonly fallback = new KeywordIntentClassifier();

  constructor(private readonly ai: ClaudeService) {}

  async classify(input: IntentInput): Promise<Intent> {
    const context = input.recent?.length ? `Mensajes anteriores:\n${formatHistory(input.recent)}\n\n` : '';
    const out = await this.ai.run(
      { connectionId: input.connectionId, contactId: input.contactId },
      {
        kind: 'intent',
        system: INTENT_SYSTEM,
        content: `${context}Último mensaje de la clienta:\n${input.text}`,
        schema: IntentSchema,
        effort: 'low',
        maxTokens: 2000,
      },
    );
    return out?.intent ?? this.fallback.classify(input);
  }
}

export const WHEN_SYSTEM = `Interpretas cuándo quiere una clienta chilena que le recuerden hacer un aporte por transferencia.
Te doy la fecha y hora actuales en Chile y su mensaje. Devuelve la fecha (YYYY-MM-DD) y la hora (HH:MM, 24 h) en hora de Chile.

Reglas:
- "mañana" es el día siguiente; "pasado mañana", dos días después; un día de la semana es el próximo con ese nombre (si hoy es ese día, el de la semana siguiente).
- explicit_time = true solo si dice una hora concreta ("a las 6", "a las 18:30") o un plazo exacto ("en 2 horas", "en media hora"). En ese caso calcula la hora exacta. "a las 6" sin "de la mañana" significa 18:00.
- Si no dice hora, explicit_time = false y elige: mañana 10:00, "después de almuerzo"/"en la tarde" 16:00, "en la noche" 20:00, sin indicación 10:00.
- "fin de mes" es el último día del mes actual (o del siguiente si hoy ya es el último).
- "cuando me paguen", "el 5", "a principio de mes": usa la fecha más probable en Chile (sueldos suelen pagarse el último día hábil del mes; "el 5" es el próximo día 5).
- understood = false solo si el mensaje no indica ningún momento.`;

const WhenSchema = z.object({
  understood: z.boolean(),
  date: z.string().nullable(),
  time: z.string().nullable(),
  explicit_time: z.boolean(),
});

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export function describeLocalNow(now: Date, timeZone: string): string {
  const p = localParts(now, timeZone);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${DAY_NAMES[p.weekday]} ${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}`;
}

/** Fecha con Claude; si la IA no responde, usa el intérprete simple. */
export class ClaudeWhenParser implements WhenParser {
  private readonly fallback = new SimpleWhenParser();

  constructor(private readonly ai: ClaudeService) {}

  async parse(input: WhenInput): Promise<WhenResult | null> {
    const out = await this.ai.run(
      { connectionId: input.connectionId ?? '', contactId: input.contactId ?? null },
      {
        kind: 'when',
        system: WHEN_SYSTEM,
        content: `Ahora en Chile: ${describeLocalNow(input.now, input.timeZone)}\nMensaje de la clienta: ${input.text}`,
        schema: WhenSchema,
        effort: 'low',
        maxTokens: 2000,
      },
    );
    if (!out) return this.fallback.parse(input);
    if (!out.understood || !out.date) return null;
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(out.date);
    const t = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(out.time ?? '10:00') ?? /^(10):(00)$/.exec('10:00')!;
    if (!d) return this.fallback.parse(input);
    const at = zonedToUtc(Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2]), input.timeZone);
    return { at, explicitTime: out.explicit_time && out.time !== null };
  }
}
