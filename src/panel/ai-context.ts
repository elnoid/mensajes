import { costUsd } from '../ai/claude.js';
import { REPLY_RULES } from '../ai/claude-replies.js';
import { PLACEHOLDER } from '../flows/loader.js';

/**
 * Revisión de un contexto de la IA antes de guardarlo (página «IA» y editor de flujos): límites,
 * variables, diferencias con la versión activa y costo aproximado por respuesta.
 */
export const MAX_CONTEXT_CHARS = 20_000;

const VARIABLE = /\{\{\s*([a-z0-9_]+)\s*\}\}/g;

export function contextVariables(text: string): string[] {
  return [...new Set([...text.matchAll(VARIABLE)].map((m) => m[1]!))];
}

/** Limpia lo que llega del formulario: saltos de línea de Windows y espacios al final. */
export function cleanContext(text: string): string {
  return text.replace(/\r\n?/g, '\n').trimEnd();
}

export type ContextCheck = { problems: string[]; warnings: string[] };

/**
 * `variables`: las de la cuenta (null si el número no está corriendo y no se pudieron leer).
 * `before`: texto de la versión activa (para avisar si deja de usar {{banco}}).
 */
export function checkContext(text: string, before: string | null, variables: Record<string, string> | null): ContextCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!text.trim()) problems.push('Escribe el contexto: sin él la IA no responde.');
  if (text.length > MAX_CONTEXT_CHARS) {
    problems.push(`Es muy largo: ${text.length.toLocaleString('es-CL')} caracteres (máximo ${MAX_CONTEXT_CHARS.toLocaleString('es-CL')}).`);
  }
  const used = contextVariables(text);
  if (variables) {
    for (const v of used) {
      if (variables[v] === undefined) problems.push(`Usa {{${v}}}, pero tu cuenta no tiene ese dato.`);
      else if (variables[v]!.includes(PLACEHOLDER)) problems.push(`Usa {{${v}}}, pero ese dato todavía dice «${PLACEHOLDER}».`);
    }
  } else if (used.length > 0) {
    warnings.push('Este número no está corriendo: no se pudo revisar que existan los datos entre llaves.');
  }
  if (before !== null && contextVariables(before).includes('banco') && !used.includes('banco')) {
    warnings.push('Dejó de usar {{banco}}: la IA ya no tendrá los datos para transferir.');
  }
  return { problems, warnings };
}

export type DiffLine = { kind: 'igual' | 'mas' | 'menos'; text: string };

/** Diferencias línea por línea (subsecuencia común más larga). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'igual', text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: 'menos', text: a[i++]! });
    else out.push({ kind: 'mas', text: b[j++]! });
  }
  while (i < n) out.push({ kind: 'menos', text: a[i++]! });
  while (j < m) out.push({ kind: 'mas', text: b[j++]! });
  return out;
}

/** Tokens aproximados de un texto en español (unos 3,5 caracteres por token). */
const tokens = (chars: number) => Math.ceil(chars / 3.5);
/** Conversación (20 mensajes), hora, nombre y situación que acompañan cada respuesta. */
const CONVERSATION_TOKENS = 900;
const OUTPUT_TOKENS = 300;

/** Costo aproximado (US$) de una respuesta de la IA con un contexto de este largo. */
export function estimateReplyCost(contextChars: number): number {
  return costUsd({
    inputTokens: tokens(REPLY_RULES.length + contextChars) + CONVERSATION_TOKENS,
    outputTokens: OUTPUT_TOKENS,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
}

export function fmtUsd(n: number, decimals = 4): string {
  return `US$ ${n.toLocaleString('es-CL', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}
