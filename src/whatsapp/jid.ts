/**
 * Identificadores de WhatsApp. Un contacto puede llegar como LID (`123@lid`) y/o como
 * número (`569...@s.whatsapp.net`). Guardamos solo la parte de usuario, sin dispositivo.
 */

export type ContactRef = { lid?: string; phone?: string };

/** Extrae lid o teléfono de un JID. Grupos, estados y otros dominios devuelven {}. */
export function parseJid(jid: string | null | undefined): ContactRef {
  if (!jid) return {};
  const at = jid.indexOf('@');
  if (at <= 0) return {};
  const user = jid.slice(0, at).split(':')[0]!;
  const domain = jid.slice(at + 1);
  if (!/^\d+$/.test(user)) return {};
  if (domain === 'lid' || domain === 'hosted.lid') return { lid: user };
  if (domain === 's.whatsapp.net' || domain === 'c.us' || domain === 'hosted') return { phone: user };
  return {};
}

export function mergeRefs(...refs: ContactRef[]): ContactRef {
  const out: ContactRef = {};
  for (const r of refs) {
    if (!out.lid && r.lid) out.lid = r.lid;
    if (!out.phone && r.phone) out.phone = r.phone;
  }
  return out;
}

export function hasIdentity(ref: ContactRef): boolean {
  return Boolean(ref.lid || ref.phone);
}

export function sameContact(a: ContactRef | null | undefined, b: ContactRef | null | undefined): boolean {
  if (!a || !b) return false;
  return Boolean((a.lid && a.lid === b.lid) || (a.phone && a.phone === b.phone));
}

/** JID para enviar a un contacto (se prefiere LID, que es como WhatsApp entrega los chats). */
export function chatJidFor(ref: ContactRef): string {
  if (ref.lid) return `${ref.lid}@lid`;
  if (ref.phone) return `${ref.phone}@s.whatsapp.net`;
  throw new Error('Contacto sin identificador');
}

/**
 * JID del chat "Yo" (contigo mismo) para avisos y respuestas a comandos. Se prefiere el teléfono:
 * escribirse a uno mismo por número es la forma probada; el LID queda como respaldo.
 */
export function selfChatJid(self: ContactRef): string {
  if (self.phone) return `${self.phone}@s.whatsapp.net`;
  return chatJidFor(self);
}

/**
 * Teléfono escrito para vincular, con código de país. Un celular chileno sin él ("9 1234 5678") se completa
 * con 56; cualquier otro número sin código de país no se puede adivinar.
 */
export function linkPhone(input: string): string | null {
  const phone = normalizePhone(input)?.replace(/^00/, '') ?? null;
  if (phone && /^9\d{8}$/.test(phone)) return `56${phone}`;
  return phone && phone.length >= 10 && !phone.startsWith('0') ? phone : null;
}

/** "+56 9 1234-5678" → "56912345678". Devuelve null si no parece un número. */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[^\d]/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}
