import { describe, expect, it } from 'vitest';
import { KeywordIntentClassifier } from '../../src/ai/simple.js';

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
