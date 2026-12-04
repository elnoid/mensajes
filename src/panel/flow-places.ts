import { type ConnectionRow, ownerConnections } from '../db/repos/connections.js';
import { activeFlowsForConnection, type FlowOwner } from '../db/repos/flows.js';
import type { DB } from '../db/database.js';
import { normalizeText } from '../flows/normalize.js';
import type { FlowDefinition } from '../flows/schema.js';
import { flowTitle } from './flow-editor.js';

/**
 * «Dónde funciona»: en qué números de la cuenta corre cada flujo, y la revisión de frases de inicio
 * repetidas entre flujos encendidos de un mismo número (el bot elegiría uno solo y el otro nunca
 * arrancaría).
 */

/** Dos frases chocan si son iguales o una contiene a la otra (el bot busca la frase dentro del mensaje). */
export function triggersClash(a: string, b: string): boolean {
  const x = normalizeText(a);
  const y = normalizeText(b);
  return x.length > 0 && y.length > 0 && (x.includes(y) || y.includes(x));
}

/**
 * Problemas si el flujo `name` (con la definición `def`) funcionara en `targets`: por cada número,
 * otro flujo encendido de la cuenta con una frase igual o contenida. Un flujo apagado no choca.
 */
export function triggerConflicts(db: DB, owner: FlowOwner, name: string, def: FlowDefinition, targets: string[]): string[] {
  if (def.enabled === false || targets.length === 0) return [];
  const numbers = new Map(ownerConnections(db, owner).map((c) => [c.id, c]));
  const problems: string[] = [];
  for (const conn of targets) {
    const number = numbers.get(conn);
    if (!number) continue;
    for (const other of activeFlowsForConnection(db, conn)) {
      if (other.name === name) continue;
      const otherDef = JSON.parse(other.definition_json) as FlowDefinition;
      if (otherDef.enabled === false) continue;
      for (const t of def.triggers) {
        const hit = otherDef.triggers.find((o) => triggersClash(t, o));
        if (!hit) continue;
        const same = normalizeText(t) === normalizeText(hit);
        problems.push(
          same
            ? `La frase «${t}» ya inicia el flujo «${flowTitle(other.name, otherDef)}» en ${number.name}. Cambia la frase o desmarca ese número.`
            : `La frase «${t}» se cruza con «${hit}», que inicia el flujo «${flowTitle(other.name, otherDef)}» en ${number.name}: un mensaje con las dos activaría solo uno. Cambia la frase o desmarca ese número.`,
        );
      }
    }
  }
  return [...new Set(problems)];
}

/** Números vigentes de la cuenta dueña del flujo, en el orden en que se muestran. */
export function flowNumbers(db: DB, owner: FlowOwner): ConnectionRow[] {
  return ownerConnections(db, owner);
}
