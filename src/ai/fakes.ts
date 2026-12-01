import { normalizeText } from '../flows/normalize.js';
import type {
  Intent,
  IntentClassifier,
  IntentInput,
  ReceiptInput,
  ReceiptReader,
  ReceiptVerdict,
  WhenInput,
  WhenParser,
  WhenResult,
} from './types.js';

/** Clasificador programable para tests: texto exacto (normalizado) → intención; si no, "otro". */
export class FakeIntentClassifier implements IntentClassifier {
  readonly calls: IntentInput[] = [];
  constructor(readonly rules: Record<string, Intent> = {}) {}

  async classify(input: IntentInput): Promise<Intent> {
    this.calls.push(input);
    const t = normalizeText(input.text);
    for (const [text, intent] of Object.entries(this.rules)) if (normalizeText(text) === t) return intent;
    return 'otro';
  }
}

/** Lector de comprobantes programable: devuelve los veredictos de `next` en orden. */
export class FakeReceiptReader implements ReceiptReader {
  readonly calls: ReceiptInput[] = [];
  readonly next: ReceiptVerdict[] = [];

  async read(input: ReceiptInput): Promise<ReceiptVerdict> {
    this.calls.push(input);
    return this.next.shift() ?? { status: 'doubtful' };
  }
}

/** Intérprete de fechas programable: devuelve los resultados de `next` en orden. */
export class FakeWhenParser implements WhenParser {
  readonly calls: WhenInput[] = [];
  readonly next: (WhenResult | null)[] = [];

  async parse(input: WhenInput): Promise<WhenResult | null> {
    this.calls.push(input);
    return this.next.length > 0 ? this.next.shift()! : null;
  }
}
