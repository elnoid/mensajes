import { normalizeText } from '../flows/normalize.js';
import type { ReceiptData, ReceiptVerdict } from './types.js';

/**
 * Decide si un comprobante es válido comparando lo que leyó la IA con los datos de la cuenta
 * (texto de banco.txt). La IA solo transcribe; la decisión es determinista y está aquí.
 */

const RUT_RE = /(\d{1,2}\.?\d{3}\.?\d{3})\s*-\s*([\dkK])/g;
const STOPWORDS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'spa', 'ltda', 'eirl', 'cuenta', 'banco']);

/** "12.345.678-k" → "12345678K". */
export function normalizeRut(rut: string): string | null {
  const m = /^(\d{1,2}\.?\d{3}\.?\d{3})\s*-?\s*([\dkK])$/.exec(rut.trim());
  return m ? `${m[1]!.replace(/\./g, '')}${m[2]!.toUpperCase()}` : null;
}

export function rutsIn(text: string): string[] {
  return [...text.matchAll(RUT_RE)].map((m) => `${m[1]!.replace(/\./g, '')}${m[2]!.toUpperCase()}`);
}

function words(text: string): string[] {
  return normalizeText(text)
    .replace(/[^a-z0-9ñ ]/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

/** El titular del comprobante coincide si al menos 2 de sus palabras (o todas, si tiene menos) están en la cuenta. */
export function nameMatches(receiptName: string, account: string): boolean {
  const accountWords = new Set(words(account));
  const nameWords = words(receiptName).map((w) => w.replace(/\*+$/, ''));
  if (nameWords.length === 0) return false;
  // Los comprobantes suelen truncar nombres ("PER***"): basta el comienzo de la palabra.
  const hits = nameWords.filter((w) => [...accountWords].some((a) => a.startsWith(w)));
  return hits.length >= Math.min(2, nameWords.length);
}

/** Bancos y billeteras de Chile, con las formas en que aparecen. El orden importa ("estado de chile" es BancoEstado). */
const BANKS: [string, string[]][] = [
  ['estado', ['bancoestado', 'banco estado', 'banco del estado', 'cuentarut', 'cuenta rut']],
  ['santander', ['santander']],
  ['bci', ['bci', 'credito e inversiones', 'mach']],
  ['scotiabank', ['scotiabank', 'scotia']],
  ['itau', ['itau']],
  ['security', ['security']],
  ['falabella', ['falabella']],
  ['ripley', ['ripley']],
  ['bice', ['bice']],
  ['consorcio', ['consorcio']],
  ['internacional', ['internacional']],
  ['coopeuch', ['coopeuch']],
  ['mercadopago', ['mercado pago', 'mercadopago']],
  ['tenpo', ['tenpo']],
  ['tapp', ['tapp']],
  ['chile', ['banco de chile', 'bancochile', 'banco chile', 'edwards']],
];

export function bankKey(text: string): string | null {
  const t = normalizeText(text).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ');
  for (const [key, forms] of BANKS) if (forms.some((f) => t.includes(f))) return key;
  return null;
}

/** El banco del comprobante coincide con el de la cuenta ("BANCO DEL ESTADO DE CHILE" = "BancoEstado"). */
export function bankMatches(receiptBank: string, account: string): boolean {
  const a = bankKey(receiptBank);
  return a !== null && a === bankKey(account);
}

export function evaluateReceipt(data: ReceiptData, account: string): ReceiptVerdict {
  const base = { data, amount: data.amount, operationNumber: data.operationNumber?.trim() || null };
  if (!data.isReceipt) return { ...base, status: 'not_receipt', reason: 'no parece un comprobante' };
  if (data.successful === false) return { ...base, status: 'doubtful', reason: 'la transferencia no aparece como exitosa' };
  if (data.amount === null || !(data.amount > 0)) return { ...base, status: 'doubtful', reason: 'monto no legible o igual a 0' };

  const accountRuts = rutsIn(account);
  const receiptRut = data.recipientRut ? normalizeRut(data.recipientRut) : null;
  if (receiptRut && accountRuts.length > 0) {
    if (accountRuts.includes(receiptRut)) return { ...base, status: 'valid', recipientMatch: 'rut' };
    return { ...base, status: 'doubtful', reason: `RUT del destinatario distinto (${data.recipientRut})` };
  }

  const nameOk = data.recipientName ? nameMatches(data.recipientName, account) : false;
  const bankOk = data.recipientBank ? bankMatches(data.recipientBank, account) : false;
  if (nameOk && bankOk) return { ...base, status: 'valid', recipientMatch: 'titular_banco' };
  const missing = [!nameOk && 'titular', !bankOk && 'banco'].filter(Boolean).join(' y ');
  return { ...base, status: 'doubtful', reason: `sin RUT visible y no coincide ${missing}` };
}
