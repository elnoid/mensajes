/** Minúsculas, sin tildes ni diéresis, espacios colapsados. "¡Quiero  CÓSER!" → "¡quiero coser!". */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** true si el texto contiene alguno de los disparadores (comparación normalizada). */
export function matchesTrigger(text: string | undefined, triggers: string[]): boolean {
  if (!text) return false;
  const normalized = normalizeText(text);
  return triggers.some((t) => normalized.includes(normalizeText(t)));
}
