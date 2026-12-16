/**
 * Etiquetas de WhatsApp Business (las de colores de la app: «Nuevo cliente», «Pagado»…). Aquí solo la
 * lógica pura para elegir la etiqueta; el adaptador de Baileys las lee y las aplica.
 */

export type WaLabel = { id: string; name: string; deleted: boolean };

/** Nombre comparable: sin mayúsculas, tildes, espacios de más ni plural; «pagada» y «pagado» son lo mismo. */
export function labelKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/s$/, '')
    .replace(/[ao]$/, 'o');
}

/** La etiqueta vigente con ese nombre (o equivalente), si existe. */
export function findLabel(labels: Iterable<WaLabel>, name: string): WaLabel | undefined {
  const key = labelKey(name);
  for (const l of labels) if (!l.deleted && labelKey(l.name) === key) return l;
  return undefined;
}

/** Id para una etiqueta nueva: el siguiente número a los que ya hay (WhatsApp usa números como id). */
export function nextLabelId(labels: Iterable<WaLabel>): string {
  let max = 0;
  for (const l of labels) {
    const n = Number(l.id);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return String(max + 1);
}

/** Nombre con que se crea: la primera letra en mayúscula («pagado» → «Pagado»). */
export function labelDisplayName(name: string): string {
  const t = name.trim();
  return t.charAt(0).toLocaleUpperCase('es') + t.slice(1);
}
