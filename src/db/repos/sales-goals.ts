import { type DB, nowIso } from '../database.js';
import type { FlowOwner } from './flows.js';

/**
 * Meta del día de cada cuenta (`sales_goals`, una fila por cuenta; owner null = números sin dueña).
 * Se mide sobre todos los números de la cuenta: monto vendido hoy, cantidad de ventas de hoy o el ROAS
 * de hoy (ventas ÷ gasto en Meta Ads).
 */
export const GOAL_KINDS = ['monto', 'ventas', 'roas'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];
export type SalesGoal = { kind: GoalKind; value: number };

/** Topes para que un error de tipeo no quede guardado como meta. */
export const GOAL_MAX: Record<GoalKind, number> = { monto: 1_000_000_000, ventas: 100_000, roas: 100 };

export function isGoalKind(v: string): v is GoalKind {
  return (GOAL_KINDS as readonly string[]).includes(v);
}

/**
 * Lee la meta escrita en el panel: "150.000" o "$150.000" (pesos, entero), "20" (ventas, entero),
 * "2,5" (ROAS, hasta 2 decimales). null si no sirve.
 */
export function parseGoalValue(kind: GoalKind, raw: string): number | null {
  const t = raw.replace(/[\s$]/g, '');
  let n: number;
  if (kind === 'roas') {
    if (!/^\d+([.,]\d{1,2})?$/.test(t)) return null;
    n = Number(t.replace(',', '.'));
  } else {
    if (!/^\d{1,3}(\.\d{3})*$|^\d+$/.test(t)) return null;
    n = Number(t.replace(/\./g, ''));
  }
  return n > 0 && n <= GOAL_MAX[kind] ? n : null;
}

export function getSalesGoal(db: DB, owner: FlowOwner): SalesGoal | null {
  const r = db.prepare('SELECT kind, value FROM sales_goals WHERE owner_id IS ?').get(owner) as
    | { kind: string; value: number }
    | undefined;
  return r && isGoalKind(r.kind) ? { kind: r.kind, value: r.value } : null;
}

/** Guarda la meta de la cuenta (null la quita). */
export function setSalesGoal(db: DB, owner: FlowOwner, goal: SalesGoal | null, userId: number | null, at: Date): void {
  if (goal && !(goal.value > 0 && goal.value <= GOAL_MAX[goal.kind])) throw new RangeError('meta fuera de rango');
  db.transaction(() => {
    db.prepare('DELETE FROM sales_goals WHERE owner_id IS ?').run(owner);
    if (goal) {
      db.prepare('INSERT INTO sales_goals (owner_id, kind, value, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)').run(
        owner,
        goal.kind,
        goal.value,
        nowIso(at),
        userId,
      );
    }
  })();
}
