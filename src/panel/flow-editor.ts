import { type FlowDefinition, isWaitStep } from '../flows/schema.js';
import { field } from './context.js';
import { fmtDuration } from './html.js';

/**
 * Editor guiado de flujos: textos, disparadores, pausas y esperas. Cambiar la estructura
 * (agregar o quitar pasos) se hace en el modo avanzado (JSON). Todo se valida después con
 * el mismo FlowSchema del arranque.
 */

export type TextField = { key: string; value: string; usedBy: string[] };
export type NumberField = {
  id: string;
  path: (string | number)[];
  label: string;
  unit: 'segundos' | 'minutos';
  value: number;
  hint: string;
};

/** Secuencias en orden: primero la de inicio, luego las demás. */
function orderedSequences(def: FlowDefinition): string[] {
  return [def.start, ...Object.keys(def.sequences).filter((s) => s !== def.start)];
}

export function textFields(def: FlowDefinition): TextField[] {
  const used = new Map<string, string[]>();
  const use = (key: string | undefined, label: string) => {
    if (!key) return;
    used.set(key, [...(used.get(key) ?? []), label]);
  };
  for (const name of orderedSequences(def)) {
    const seq = def.sequences[name]!;
    for (const step of seq.steps) {
      if (isWaitStep(step)) {
        for (const r of step.reminders) use(r.text, `recordatorio «${r.id}» de la espera «${step.id}»`);
      } else if (step.send === 'text') use(step.text, `paso «${step.id}»`);
      else if (step.send === 'image') use(step.caption, `texto de la imagen «${step.id}»`);
    }
    for (const f of seq.followups) use(f.text, `seguimiento «${f.id}» (${fmtDuration(f.delay_min * 60)} después)`);
  }
  for (const [intent, action] of Object.entries(def.intents)) {
    if (!action) continue;
    use(action.reply, `respuesta a la intención «${intent}»`);
    use(action.reminder, `recordatorio de la intención «${intent}»`);
    use(action.confirm, `confirmación de la intención «${intent}»`);
  }
  const keys = [...used.keys(), ...Object.keys(def.texts).filter((k) => !used.has(k))];
  return keys
    .filter((k) => k in def.texts)
    .map((key) => ({ key, value: def.texts[key]!, usedBy: used.get(key) ?? ['(sin uso)'] }));
}

export function numberFields(def: FlowDefinition): NumberField[] {
  const out: NumberField[] = [];
  for (const name of orderedSequences(def)) {
    const seq = def.sequences[name]!;
    seq.steps.forEach((step, i) => {
      const base = ['sequences', name, 'steps', i];
      if (isWaitStep(step)) {
        out.push({
          id: `${name}/${step.id}/espera`,
          path: [...base, 'wait_reply_s'],
          label: `Espera máxima de respuesta en «${step.id}»`,
          unit: 'segundos',
          value: step.wait_reply_s,
          hint: fmtDuration(step.wait_reply_s),
        });
        step.reminders.forEach((r, j) =>
          out.push({
            id: `${name}/${r.id}/recordatorio`,
            path: [...base, 'reminders', j, 'delay_min'],
            label: `Recordatorio «${r.id}» después de`,
            unit: 'minutos',
            value: r.delay_min,
            hint: fmtDuration(r.delay_min * 60),
          }),
        );
      } else {
        out.push({
          id: `${name}/${step.id}/pausa`,
          path: [...base, 'pause_s'],
          label: `Pausa antes de «${step.id}»`,
          unit: 'segundos',
          value: step.pause_s,
          hint: fmtDuration(step.pause_s),
        });
      }
    });
    seq.followups.forEach((f, i) =>
      out.push({
        id: `${name}/${f.id}/seguimiento`,
        path: ['sequences', name, 'followups', i, 'delay_min'],
        label: `Seguimiento «${f.id}» después de`,
        unit: 'minutos',
        value: f.delay_min,
        hint: fmtDuration(f.delay_min * 60),
      }),
    );
  }
  return out;
}

function setAt(obj: unknown, path: (string | number)[], value: unknown): void {
  let cur = obj as Record<string | number, unknown>;
  for (const k of path.slice(0, -1)) cur = cur[k] as Record<string | number, unknown>;
  cur[path.at(-1)!] = value;
}

/** Normaliza un texto escrito en el navegador: saltos de línea de Windows y espacios al inicio o final. */
export function cleanText(s: string): string {
  return s.replace(/\r\n?/g, '\n').trim();
}

/** Aplica el formulario guiado sobre una copia de la versión base. */
export function applyGuidedForm(base: FlowDefinition, body: unknown): { raw: unknown; problems: string[] } {
  const next = structuredClone(base) as FlowDefinition;
  const problems: string[] = [];
  next.triggers = cleanText(field(body, 'disparadores'))
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);
  for (const key of Object.keys(base.texts)) next.texts[key] = cleanText(field(body, `texto:${key}`));
  for (const nf of numberFields(base)) {
    const raw = field(body, `numero:${nf.id}`).trim().replace(',', '.');
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n) || n < 0) problems.push(`${nf.label}: escribe un número (${nf.unit})`);
    else setAt(next, nf.path, nf.path.at(-1) === 'wait_reply_s' ? Math.round(n) : n);
  }
  return { raw: next, problems };
}

/** Variables {{x}} de un texto. */
function vars(text: string): Set<string> {
  return new Set([...text.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/g)].map((m) => m[1]!));
}

/** Avisos (no bloquean): un texto dejó de usar una variable, p. ej. {{banco}}. */
export function flowWarnings(before: FlowDefinition, after: FlowDefinition): string[] {
  const out: string[] = [];
  for (const [key, text] of Object.entries(before.texts)) {
    const now = after.texts[key];
    if (now === undefined) continue;
    const after_ = vars(now);
    for (const v of vars(text)) if (!after_.has(v)) out.push(`El texto «${key}» ya no incluye {{${v}}}.`);
  }
  if (after.triggers.length < before.triggers.length) out.push('Quitaste disparadores: esos mensajes ya no inician el flujo.');
  return out;
}

export type DiffRow = { label: string; before: string | null; after: string | null };

function flatten(value: unknown, prefix: string, out: Map<string, string>): void {
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
    out.set(prefix, value.join('\n'));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out.set(prefix, String(value));
  }
}

function diffLabel(path: string, def: FlowDefinition): string {
  if (path === 'triggers') return 'Disparadores';
  const t = /^texts\.(.+)$/.exec(path);
  if (t) return `Texto «${t[1]}»`;
  const nf = numberFields(def).find((n) => n.path.join('.') === path);
  if (nf) return `${nf.label} (${nf.unit})`;
  return path;
}

/** Diferencias campo por campo entre dos versiones (para revisar antes de guardar). */
export function diffFlows(before: FlowDefinition, after: FlowDefinition): DiffRow[] {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  flatten(before, '', a);
  flatten(after, '', b);
  const rows: DiffRow[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key) ?? null;
    const y = b.get(key) ?? null;
    if (x !== y) rows.push({ label: diffLabel(key, b.has(key) ? after : before), before: x, after: y });
  }
  return rows;
}
