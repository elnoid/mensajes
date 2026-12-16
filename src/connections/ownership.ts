import type { DB } from '../db/database.js';
import { flowOwnerOf, moveFlowsWithNumberDetail } from '../db/repos/flows.js';
import { type AssignResult, setConnectionOwner } from '../db/repos/panel-users.js';
import { adoptAccountFiles, adoptFlowBank } from '../flows/loader.js';

/**
 * Pasa un número a otra cuenta (o lo deja sin dueña), respetando el tope de la que lo recibe. Sus
 * flujos lo acompañan (ver moveFlowsWithNumber) y la cuenta nueva recibe una copia del banco y los
 * archivos que le falten (los datos de cuenta propios de cada flujo y el prompt de la IA de cada flujo viaja con el flujo), para que el bot siga
 * respondiendo igual en ese número.
 */
export function transferNumber(db: DB, dataDir: string, connectionId: string, owner: number | null): AssignResult & { flows?: string[] } {
  const before = flowOwnerOf(db, connectionId);
  return db.transaction(() => {
    const result = setConnectionOwner(db, connectionId, owner);
    if (!result.ok || before === owner) return result;
    const moved = moveFlowsWithNumberDetail(db, connectionId, before, owner);
    adoptAccountFiles(dataDir, before, owner);
    // Los datos de cuenta propios de cada flujo viajan con él (si llegó como flujo nuevo, no si se juntó con uno igual).
    for (const m of moved) if (!m.merged) adoptFlowBank(dataDir, before, m.from, owner, m.to);
    return { ...result, flows: moved.map((m) => m.to) };
  })();
}
