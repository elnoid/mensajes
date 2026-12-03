import { type DB, nowIso } from '../database.js';

export type WaLabelRow = {
  connection_id: string;
  label_id: string;
  name: string;
  predefined_id: string | null;
  deleted: number;
  updated_at: string;
};

/** Guarda (o actualiza) una etiqueta de WhatsApp Business recibida del teléfono. */
export function upsertWaLabel(
  db: DB,
  connectionId: string,
  label: { id: string; name: string; predefinedId?: string; deleted: boolean },
  at: Date,
): void {
  db.prepare(
    `INSERT INTO wa_labels (connection_id, label_id, name, predefined_id, deleted, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (connection_id, label_id) DO UPDATE SET
       name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE wa_labels.name END,
       predefined_id = COALESCE(excluded.predefined_id, wa_labels.predefined_id),
       deleted = excluded.deleted, updated_at = excluded.updated_at`,
  ).run(connectionId, label.id, label.name, label.predefinedId ?? null, label.deleted ? 1 : 0, nowIso(at));
}

export function listWaLabels(db: DB, connectionId: string): WaLabelRow[] {
  return db
    .prepare('SELECT * FROM wa_labels WHERE connection_id = ? AND deleted = 0 ORDER BY name')
    .all(connectionId) as WaLabelRow[];
}

/** "Pagado ", "pagado" y "PAGADO" son la misma etiqueta; también sin tildes. */
export function normalizeLabelName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Etiquetas que WhatsApp Business trae hechas. Pueden llegar sin nombre o con el nombre en otro
 * idioma, así que también se reconocen por su número predefinido (a confirmar con un teléfono real).
 */
const PREDEFINED_NAMES: Record<string, string[]> = {
  '1': ['cliente nuevo', 'new customer'],
  '2': ['pedido nuevo', 'new order'],
  '3': ['pago pendiente', 'pending payment'],
  '4': ['pagado', 'paid'],
  '5': ['pedido finalizado', 'order complete'],
};

/** Busca por nombre una etiqueta vigente; si no hay, una predefinida equivalente. */
export function findWaLabel(db: DB, connectionId: string, name: string): WaLabelRow | null {
  const wanted = normalizeLabelName(name);
  const labels = listWaLabels(db, connectionId);
  const byName = labels.find((l) => normalizeLabelName(l.name) === wanted);
  if (byName) return byName;
  return labels.find((l) => l.predefined_id && PREDEFINED_NAMES[l.predefined_id]?.includes(wanted)) ?? null;
}
