import type { AiKind } from '../db/repos/ai-calls.js';
import { normalizeText } from '../flows/normalize.js';
import type { ClaudeClient, ClaudeRequest, ClaudeResponse, ClaudeUsage } from './claude.js';
import type {
  Intent,
  IntentClassifier,
  IntentInput,
  ReceiptInput,
  ReceiptReader,
  ReceiptVerdict,
  ReplyInput,
  ReplyResult,
  ReplyWriter,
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

/** Cliente de Claude simulado: cada tipo de llamada responde con un manejador programable. */
type FakeHandler = (req: ClaudeRequest<unknown>) => unknown;

export class FakeClaudeClient implements ClaudeClient {
  readonly requests: ClaudeRequest<unknown>[] = [];
  /** Salida por tipo; 'refusal' simula un rechazo y un Error simula una falla de red/API. */
  readonly handlers: Partial<Record<AiKind, FakeHandler>> = {};
  usage: ClaudeUsage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };

  async parse<T>(req: ClaudeRequest<T>): Promise<ClaudeResponse<T>> {
    this.requests.push(req as ClaudeRequest<unknown>);
    const handler = this.handlers[req.kind];
    if (!handler) throw new Error(`FakeClaudeClient: sin manejador para "${req.kind}"`);
    const out = handler(req as ClaudeRequest<unknown>);
    if (out instanceof Error) throw out;
    if (out === 'refusal') return { output: null, stopReason: 'refusal', usage: this.usage, model: 'fake' };
    const parsed = req.schema.safeParse(out);
    return { output: parsed.success ? parsed.data : null, stopReason: 'end_turn', usage: this.usage, model: 'fake' };
  }
}

/** Redactor de respuestas programable: devuelve los resultados de `next` en orden (por defecto, no responder). */
export class FakeReplyWriter implements ReplyWriter {
  readonly calls: ReplyInput[] = [];
  readonly next: (ReplyResult | null)[] = [];

  async write(input: ReplyInput): Promise<ReplyResult | null> {
    this.calls.push(input);
    if (this.next.length > 0) return this.next.shift()!;
    return { respond: false, reply: '', needsHuman: false, humanReason: null };
  }
}
