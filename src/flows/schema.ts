import { z } from 'zod';
import { hasWords } from './normalize.js';

/**
 * Formato de un flujo (archivo flows/<nombre>.json). Los textos se referencian por clave;
 * pueden contener variables {{nombre}} que se resuelven con la configuración local de la conexión.
 */

const Id = z.string().regex(/^[a-z0-9_]+$/, 'usa minúsculas, dígitos y "_"');
const TextKey = Id;
const FileName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'nombre de archivo sin carpetas ni espacios');

const Pause = {
  /** Espera antes de enviar el paso (segundos). Las pausas de hasta 60 s se humanizan ±30 %. */
  pause_s: z.number().min(0).max(3600).default(0),
};

const TextStep = z.strictObject({ id: Id, send: z.literal('text'), text: TextKey, ...Pause });
const VoiceStep = z.strictObject({ id: Id, send: z.literal('voice'), file: FileName, ...Pause });
const ImageStep = z.strictObject({
  id: Id,
  send: z.literal('image'),
  file: FileName,
  caption: TextKey.optional(),
  ...Pause,
});
const DocumentStep = z.strictObject({
  id: Id,
  send: z.literal('document'),
  file: FileName,
  /** Nombre visible para la clienta al recibir el documento. */
  filename: z.string().min(1),
  ...Pause,
});
const SendStep = z.discriminatedUnion('send', [TextStep, VoiceStep, ImageStep, DocumentStep]);

/**
 * Espera hasta N segundos una respuesta; si llega, sigue de inmediato.
 * Al vencer: "continue" sigue con la secuencia; "end" cierra el flujo en silencio.
 * Con "on_no", si la respuesta es un «no», el flujo se cierra en vez de seguir.
 * Los recordatorios se envían mientras sigue esperando (respetan el horario de silencio).
 */
const WaitStep = z.strictObject({
  id: Id,
  wait_reply_s: z.number().int().min(1).max(30 * 24 * 3600),
  on_timeout: z.enum(['continue', 'end']).default('continue'),
  /** Etiqueta para quien no respondió (solo con on_timeout "end"). */
  timeout_tag: z.string().min(1).optional(),
  reminders: z
    .array(z.strictObject({ id: Id, text: TextKey, delay_min: z.number().min(1).max(30 * 24 * 60) }))
    .default([]),
  /** Si responde que no («no», «no gracias», «ahora no»…), el flujo se cierra sin enviarle nada más. */
  on_no: z.strictObject({ tag: z.string().min(1).optional() }).optional(),
});

export const StepSchema = z.union([SendStep, WaitStep]);

const Followup = z.strictObject({
  id: Id,
  text: TextKey,
  /** Minutos después de terminar la secuencia. Respeta el horario de silencio. */
  delay_min: z.number().min(1).max(60 * 24 * 30),
});

const Sequence = z.strictObject({
  steps: z.array(StepSchema).min(1),
  /** Estado de la ejecución al terminar la secuencia. */
  end: z.enum(['waiting_payment', 'paid', 'completed']),
  /** Seguimientos agendados al terminar; se cancelan con una intención, un comprobante o una pausa. */
  followups: z.array(Followup).default([]),
});

const IntentAction = z.strictObject({
  cancel_followups: z.boolean().default(true),
  tag: z.string().min(1).optional(),
  reply: TextKey.optional(),
  end: z.enum(['lost', 'completed']).optional(),
  /** Pregunta cuándo y agenda un recordatorio con este texto a la hora que diga la clienta. */
  reminder: TextKey.optional(),
  /** Texto que confirma el recordatorio agendado; usa {{cuando}} ("el viernes 18 en la tarde"). */
  confirm: TextKey.optional(),
});

/**
 * Plantilla aprobada por Meta para un texto del flujo: en números por la API oficial, si pasaron más de
 * 24 h desde el último mensaje de la clienta, se envía esta plantilla en vez del texto. `params` son los
 * valores de {{1}}, {{2}}… del cuerpo de la plantilla y pueden usar los datos de la cuenta ({{banco}}…).
 */
export const TemplateSchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9_]{1,512}$/, 'nombre de plantilla: solo minúsculas, números y _'),
  language: z
    .string()
    .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'idioma de la plantilla: p. ej. es, es_CL o es_MX')
    .default('es'),
  params: z.array(z.string().min(1)).max(20).default([]),
});

export const FlowSchema = z
  .strictObject({
    name: Id,
    description: z.string().optional(),
    /** false: el flujo está apagado y no inicia con nadie (los que ya empezaron siguen). Sin el campo: encendido. */
    enabled: z.boolean().optional(),
    /** Disparadores: el mensaje normalizado (minúsculas, sin tildes) contiene alguno. */
    triggers: z.array(z.string().min(1)).min(1),
    /** Palabras de salida: si la clienta escribe una (el mensaje completo), el flujo termina en silencio. */
    exit_words: z.array(z.string().refine(hasWords, 'la palabra de salida necesita letras o números')).optional(),
    /** Secuencia que se inicia con el disparador. */
    start: Id.default('inicio'),
    texts: z.record(TextKey, z.string().min(1)),
    /** Plantillas de Meta por texto (solo se usan en la API oficial, fuera de la ventana de 24 h). */
    templates: z.record(TextKey, TemplateSchema).optional(),
    sequences: z.record(Id, Sequence),
    intents: z
      .strictObject({
        ya_pague: IntentAction.optional(),
        pago_mas_tarde: IntentAction.optional(),
        no_me_interesa: IntentAction.optional(),
      })
      .default({}),
    receipt: z
      .strictObject({
        valid: z.strictObject({ sequence: Id, tag: z.string().min(1).optional() }),
        doubtful: z.strictObject({ tag: z.string().min(1).optional(), notify_self: z.boolean().default(true) }),
      })
      .optional(),
  })
  .superRefine((flow, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const hasText = (key: string | undefined, path: (string | number)[]) => {
      if (key !== undefined && !(key in flow.texts)) issue(path, `no existe el texto "${key}"`);
    };
    if (!(flow.start in flow.sequences)) issue(['start'], `no existe la secuencia "${flow.start}"`);
    const ids = new Set<string>();
    for (const [name, seq] of Object.entries(flow.sequences)) {
      seq.steps.forEach((step, i) => {
        const path = ['sequences', name, 'steps', i];
        if (ids.has(step.id)) issue([...path, 'id'], `id de paso repetido "${step.id}"`);
        ids.add(step.id);
        if ('wait_reply_s' in step) {
          step.reminders.forEach((r, j) => {
            const rp = [...path, 'reminders', j];
            if (ids.has(r.id)) issue([...rp, 'id'], `id repetido "${r.id}"`);
            ids.add(r.id);
            hasText(r.text, [...rp, 'text']);
            if (r.delay_min * 60 >= step.wait_reply_s) issue([...rp, 'delay_min'], 'el recordatorio debe ir antes del fin de la espera');
          });
        }
        if ('send' in step) {
          if (step.send === 'text') hasText(step.text, [...path, 'text']);
          if (step.send === 'image') hasText(step.caption, [...path, 'caption']);
        }
      });
      seq.followups.forEach((f, i) => {
        if (ids.has(f.id)) issue(['sequences', name, 'followups', i, 'id'], `id repetido "${f.id}"`);
        ids.add(f.id);
        hasText(f.text, ['sequences', name, 'followups', i, 'text']);
      });
    }
    for (const [name, action] of Object.entries(flow.intents)) {
      if (!action) continue;
      hasText(action.reply, ['intents', name, 'reply']);
      hasText(action.reminder, ['intents', name, 'reminder']);
      hasText(action.confirm, ['intents', name, 'confirm']);
    }
    for (const key of Object.keys(flow.templates ?? {})) hasText(key, ['templates', key]);
    if (flow.receipt && !(flow.receipt.valid.sequence in flow.sequences)) {
      issue(['receipt', 'valid', 'sequence'], `no existe la secuencia "${flow.receipt.valid.sequence}"`);
    }
  });

export type FlowDefinition = z.infer<typeof FlowSchema>;
export type Step = z.infer<typeof StepSchema>;
export type SendStepDef = z.infer<typeof SendStep>;
export type SequenceDef = z.infer<typeof Sequence>;
export type IntentActionDef = z.infer<typeof IntentAction>;
export type TemplateDef = z.infer<typeof TemplateSchema>;

export function isWaitStep(step: Step): step is z.infer<typeof WaitStep> {
  return 'wait_reply_s' in step;
}

/** Archivos de media que usa el flujo (para validar que existan al arrancar). */
export function mediaFiles(flow: FlowDefinition): string[] {
  const files = new Set<string>();
  for (const seq of Object.values(flow.sequences)) {
    for (const step of seq.steps) if ('file' in step) files.add(step.file);
  }
  return [...files];
}

/** Variables que pone el motor al enviar (no van en la configuración local). */
export const RUNTIME_VARIABLES = ['cuando'] as const;
export const RUNTIME_SAMPLE: Record<(typeof RUNTIME_VARIABLES)[number], string> = { cuando: 'mañana en la tarde' };

/** Variables {{x}} de configuración usadas en los textos (sin las que pone el motor). */
export function textVariables(flow: FlowDefinition): string[] {
  const vars = new Set<string>();
  const all = [...Object.values(flow.texts), ...Object.values(flow.templates ?? {}).flatMap((t) => t.params)];
  for (const text of all) {
    for (const m of text.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/g)) vars.add(m[1]!);
  }
  return [...vars].filter((v) => !(RUNTIME_VARIABLES as readonly string[]).includes(v));
}

/** Reemplaza {{x}} por su valor. Lanza error si falta alguna variable. */
export function renderText(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new Error(`Falta la variable {{${name}}}`);
    return value;
  });
}
