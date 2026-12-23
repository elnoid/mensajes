import { z } from 'zod';
import { localParts } from '../core/time.js';
import { ClaudeService } from './claude.js';
import { KeywordIntentClassifier } from './simple.js';
import type { ChatLine, Intent, IntentClassifier, IntentInput } from './types.js';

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

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export function describeLocalNow(now: Date, timeZone: string): string {
  const p = localParts(now, timeZone);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${DAY_NAMES[p.weekday]} ${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}`;
}
