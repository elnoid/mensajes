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

/** Respuestas que son un «no» claro (ya normalizadas y sin signos): «no», «no gracias», «ahora no», «no me interesa»… */
const CLEAR_NO = [
  /^(no+|nop|nope|nel)( (gracias|muchas gracias|grax|por ahora|por el momento|de momento|todavia|aun|quiero|me interesa|estoy interesada|puedo|ahora|mejor|ya no|nada|para nada))*$/,
  /^(ahora|mejor|todavia|aun|por ahora|de momento|por el momento) no( (gracias|muchas gracias))?$/,
  /^(gracias )?(pero )?no (me interesa|quiero|gracias)( gracias)?$/,
];

/** El texto sin signos ni emojis, normalizado: "¡No, gracias! 🙏" → "no gracias". */
function bareText(text: string): string {
  return normalizeText(text).replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * true si el mensaje completo es una de las palabras de salida, sin importar mayúsculas, tildes ni signos:
 * «¡Salir!» sale; «quiero salir adelante» no.
 */
export function isExitWord(text: string | undefined, words: string[]): boolean {
  const bare = text ? bareText(text) : '';
  return bare !== '' && words.some((w) => bareText(w) === bare);
}

/** true si la frase tiene letras o números (una de solo signos o emojis nunca calzaría). */
export const hasWords = (text: string): boolean => bareText(text) !== '';

/** true si la respuesta es un «no» claro. */
export function isClearNo(text: string | undefined): boolean {
  if (!text) return false;
  const bare = bareText(text);
  return CLEAR_NO.some((re) => re.test(bare));
}

/** true si podría ser un «no» (empieza con «no» pero no es claro): se le pregunta a la IA. */
export function mightBeNo(text: string | undefined): boolean {
  if (!text || isClearNo(text)) return false;
  return /^no\b/.test(bareText(text));
}

/**
 * true si pide que se lo recuerden («recuérdame el viernes», «¿me lo recuerdas?»): solo entonces el flujo
 * agenda un recordatorio cuando la IA responde el «más tarde». «¿Me recuerdas la cuenta?» no lo es.
 */
export function asksForReminder(text: string | undefined): boolean {
  if (!text) return false;
  const bare = bareText(text);
  if (/\bno me (lo )?(recuerd|recorda|hagas acordar)/.test(bare)) return false;
  return /\b(me (lo )?(recuerd\w+|hac\w+ acordar)|(me (lo )?)?(puedes|podrias|pueden|podrian) recordar\w*|recuerd[ae]n?me(lo)?|recordar(me|melo)|acuerdame|hazme acordar)\b(?! (la cuenta|los datos|tus datos|sus datos|tu |su |cual|el numero|el monto))/.test(bare);
}
