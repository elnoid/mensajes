import type { DB } from '../db/database.js';
import { adoptGeneralAiContext } from '../db/repos/ai-contexts.js';
import { flowOwnerOf, moveFlowsWithNumber } from '../db/repos/flows.js';
import { type AssignResult, setConnectionOwner } from '../db/repos/panel-users.js';
import { adoptAccountFiles } from '../flows/loader.js';

/**
 * Pasa un número a otra cuenta (o lo deja sin dueña), respetando el tope de la que lo recibe. Sus
 * flujos lo acompañan (ver moveFlowsWithNumber) y la cuenta nueva recibe una copia del banco y los
 * archivos que le falten, y el contexto general de la IA si no tiene uno, para que el bot siga
 * respondiendo igual en ese número.
 */
export function transferNumber(db: DB, dataDir: string, connectionId: string, owner: number | null): AssignResult & { flows?: string[] } {
  const before = flowOwnerOf(db, connectionId);
  return db.transaction(() => {
    const result = setConnectionOwner(db, connectionId, owner);
    if (!result.ok || before === owner) return result;
    const flows = moveFlowsWithNumber(db, connectionId, before, owner);
    adoptAccountFiles(dataDir, before, owner);
    adoptGeneralAiContext(db, before, owner);
    return { ...result, flows };
  })();
}
