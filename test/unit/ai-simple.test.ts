import { describe, expect, it } from 'vitest';
import { KeywordIntentClassifier, SimpleWhenParser } from '../../src/ai/simple.js';

const input = (text: string) => ({ connectionId: 'c1', contactId: 1, text });

describe('clasificador por palabras clave (provisorio)', () => {
  const c = new KeywordIntentClassifier();
  it.each([
    ['Ya pagué 😊', 'ya_pague'],
    ['ya te transferí recién', 'ya_pague'],
    ['Lo hago más tarde', 'pago_mas_tarde'],
    ['mañana te transfiero', 'pago_mas_tarde'],
    ['No me interesa, gracias', 'no_me_interesa'],
    ['me encantó el libro', 'otro'],
  ])('"%s" → %s', async (text, intent) => {
    expect(await c.classify(input(text))).toBe(intent);
  });
});

describe('intérprete de fechas simple (provisorio)', () => {
  const p = new SimpleWhenParser();
  const now = new Date('2026-12-01T15:00:00Z'); // martes 1-dic 12:00 en Santiago
  const parse = (text: string) => p.parse({ text, now, timeZone: 'America/Santiago' });

  it.each([
    ['en 2 horas', '2026-12-01T17:00:00.000Z', true],
    ['en media hora', '2026-12-01T15:30:00.000Z', true],
    ['a las 18', '2026-12-01T21:00:00.000Z', true],
    ['a las 6', '2026-12-01T21:00:00.000Z', true],
    ['a las 10', '2026-12-02T13:00:00.000Z', true], // ya pasó hoy → mañana
    ['mañana', '2026-12-02T13:00:00.000Z', false],
    ['mañana a las 18:30', '2026-12-02T21:30:00.000Z', true],
    ['mañana en la tarde', '2026-12-02T19:00:00.000Z', false],
    ['hoy en la noche', '2026-12-01T23:00:00.000Z', false],
    ['pasado mañana', '2026-12-03T13:00:00.000Z', false],
    ['el viernes', '2026-12-04T13:00:00.000Z', false],
    ['el martes', '2026-12-08T13:00:00.000Z', false],
    ['a fin de mes', '2026-12-31T13:00:00.000Z', false],
  ])('"%s" → %s', async (text, iso, explicitTime) => {
    expect(await parse(text)).toEqual({ at: new Date(iso), explicitTime });
  });

  it('devuelve null si no entiende', async () => {
    expect(await parse('no sé, veremos')).toBeNull();
  });
});
