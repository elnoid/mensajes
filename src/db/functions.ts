import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';

/** Funciones SQL que usan las migraciones. Como ellas, no se cambian una vez publicadas. */
export function registerMigrationFunctions(db: Database.Database): void {
  db.function('sha256', { deterministic: true }, (text) => createHash('sha256').update(String(text)).digest('hex'));
  db.function('sin_recordatorio', { deterministic: true }, (json) => withoutPaymentReminder(String(json)));
}

type OldDefinition = {
  texts?: Record<string, string>;
  templates?: Record<string, unknown>;
  sequences?: unknown;
  intents?: Record<string, Record<string, unknown> | undefined>;
};

/**
 * Migración 18: quita del flujo la pregunta «¿cuándo te lo recuerdo?», su confirmación y el recordatorio, con sus
 * textos y plantillas si nada más los usa. Lo demás queda igual y en el mismo orden (el hash debe calzar con el del
 * archivo del flujo sin recordatorio, para no reemplazar lo editado en el panel).
 */
function withoutPaymentReminder(json: string): string {
  const def = JSON.parse(json) as OldDefinition;
  const later = def.intents?.pago_mas_tarde;
  if (!later || !('reminder' in later || 'confirm' in later)) return json;
  const removed = [later.reminder, later.confirm];
  // La respuesta era la pregunta «¿cuándo?» solo si había recordatorio.
  if ('reminder' in later) {
    removed.push(later.reply);
    delete later.reply;
  }
  delete later.reminder;
  delete later.confirm;
  const rest = JSON.stringify([def.sequences, def.intents]);
  for (const key of removed) {
    if (typeof key !== 'string' || rest.includes(JSON.stringify(key))) continue;
    delete def.texts?.[key];
    delete def.templates?.[key];
  }
  if (def.templates && Object.keys(def.templates).length === 0) delete def.templates;
  return JSON.stringify(def);
}
