import type { ContactRow } from '../db/repos/contacts.js';

/** "56912345678" → "+56 9 1234 5678"; otros países: "+<dígitos>". */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '(sin número)';
  const cl = /^569(\d{4})(\d{4})$/.exec(phone);
  return cl ? `+56 9 ${cl[1]} ${cl[2]}` : `+${phone}`;
}

/** "Ana (+56 9 1111 1111)" para avisos y listas del chat "Yo". */
export function describeContact(c: Pick<ContactRow, 'name' | 'phone'>): string {
  return `${c.name?.trim() || 'Sin nombre'} (${formatPhone(c.phone)})`;
}
