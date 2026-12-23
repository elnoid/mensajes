import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { activateAiContextVersion, getActiveAiContext, getAiContextVersion, listAiContextVersions, savePanelAiContext } from '../db/repos/ai-contexts.js';
import { AI_FLOW_STAGES, aiStageOn, getAiSettings, MAX_AI_DAILY_LIMIT, setAiSettings, setAiStage } from '../db/repos/ai-settings.js';
import { type FlowOwner, type FlowRow, getActiveFlow, getFlowVersion, listFlowNames, listFlowTargets, listFlowVersions } from '../db/repos/flows.js';
import { findPanelUser, getPanelUser } from '../db/repos/panel-users.js';
import { accountDir, accountMediaDir, flowVariables, parseFlowDefinition, PLACEHOLDER, readFlowBank, readVariables } from '../flows/loader.js';
import { type FlowDefinition, mediaFiles, textVariables } from '../flows/schema.js';
import { checkContext, cleanContext, contextVariables, MAX_CONTEXT_CHARS } from '../panel/ai-context.js';
import { hiddenDataRenderer, MAX_TEST_CALLS_PER_DAY, runTestTurn, testCallsToday } from '../panel/ai-test-turn.js';
import { initialState, MAX_TEST_TEXT, TEST_STAGES } from '../panel/ai-test.js';
import { diffFlows, flowTitle, friendlyProblems, listMedia } from '../panel/flow-editor.js';
import { flowNumbers } from '../panel/flow-places.js';
import { FlowStore } from '../panel/flow-store.js';
import { fmtDateTime } from '../panel/html.js';
import { STATUS_LABEL } from '../panel/layout.js';
import { type McpToolkit, ToolProblem } from './context.js';
import { setupGuide } from './guide.js';

const MAX_DIFF_TEXT = 600;
/** Un RUT chileno: señal de que se escribieron datos bancarios o personales en vez de {{banco}}. */
const RUT = /\b\d{1,2}\.?\d{3}\.?\d{3}\s?-\s?[\dkK](?![\dA-Za-z])/;
const RUT_PROBLEM = 'hay un RUT escrito. Los datos para transferir no van aquí: usa {{banco}} y que la persona los escriba en el panel.';

const cut = (s: string | null) => (s !== null && s.length > MAX_DIFF_TEXT ? `${s.slice(0, MAX_DIFF_TEXT)}… (cortado)` : s);
const bullets = (title: string, list: string[]) => `${title}\n${list.map((p) => `- ${p}`).join('\n')}`;

/**
 * Flujos y prompts de una cuenta: lo mismo que el editor del panel, con dos diferencias. Guardar nunca
 * enciende un flujo (eso es `encender_flujo`), y un flujo apagado se puede guardar aunque todavía falten
 * archivos o los datos de banco, que solo se ponen en el panel. Los datos de banco nunca se muestran.
 */
export function flowTools(kit: McpToolkit): void {
  const { db, opts } = kit;
  const store = new FlowStore(opts);
  const dataDir = opts.dataDir ?? 'data';

  // En el MCP de clientes la cuenta es siempre la propia: el parámetro ni existe.
  type Account = { cuenta?: string | undefined };
  const accountShape = (kit.kind === 'admin'
    ? { cuenta: z.string().max(64).optional().describe('Usuario de la cuenta dueña de los flujos. Sin él, la tuya. «sin-duena»: los números sin dueña.') }
    : {}) as { cuenta: z.ZodOptional<z.ZodString> };
  const ofAccount = z.object(accountShape);
  const flujo = z.string().max(64).describe('Id del flujo, como lo da revisar_configuracion.');
  const ofFlow = ofAccount.extend({ flujo });

  const ownerOf = (a: Account): FlowOwner => {
    if (kit.kind !== 'admin' || !a.cuenta) return kit.user.id;
    if (a.cuenta === 'sin-duena') return null;
    const u = findPanelUser(db, a.cuenta.trim().toLowerCase().replace(/^@/, ''));
    if (!u || u.status === 'pending') throw new ToolProblem(`No existe la cuenta «${a.cuenta}». Usa listar_cuentas.`);
    return u.id;
  };
  const accountName = (owner: FlowOwner) => (owner === null ? 'sin-duena' : (getPanelUser(db, owner)?.username ?? null));
  const definitionOf = (row: FlowRow) => JSON.parse(row.definition_json) as FlowDefinition;
  const flowOf = (a: Account & { flujo: string }): { owner: FlowOwner; name: string; row: FlowRow; def: FlowDefinition } => {
    const owner = ownerOf(a);
    const row = getActiveFlow(db, owner, a.flujo);
    if (!row) throw new ToolProblem(`No existe el flujo «${a.flujo}» en esta cuenta. Usa revisar_configuracion para ver los que hay.`);
    return { owner, name: a.flujo, row, def: definitionOf(row) };
  };
  const placesOf = (owner: FlowOwner, name: string) => {
    const mine = new Set(flowNumbers(db, owner).map((c) => c.id));
    return listFlowTargets(db, owner, name).filter((id) => mine.has(id));
  };
  const log = (owner: FlowOwner) => (action: string, detail: Record<string, unknown>) =>
    kit.log(action, owner === kit.user.id ? detail : { ...detail, cuenta: accountName(owner) });

  // ───────────── revisión ─────────────

  const variablesOf = (owner: FlowOwner, name: string | null) => {
    const dir = accountDir(dataDir, owner);
    return flowVariables(dir, readVariables(dir), name);
  };
  const ready = (v: string | undefined) => Boolean(v) && !v!.includes(PLACEHOLDER);
  const splitVariables = (owner: FlowOwner, name: string, used: string[]) => {
    const vars = variablesOf(owner, name);
    const missing = used.filter((v) => !ready(vars[v]));
    return {
      unknown: missing
        .filter((v) => v !== 'banco' && vars[v] === undefined)
        .map((v) => `{{${v}}} no existe: Aló no reemplaza nombres ni otros datos. Se puede usar ${[...new Set(['banco', ...Object.keys(vars)])].map((x) => `{{${x}}}`).join(', ')}.`),
      pending: missing
        .filter((v) => v === 'banco' || vars[v] !== undefined)
        .map((v) =>
          v === 'banco'
            ? 'Faltan los datos de banco ({{banco}}): la persona los escribe en el panel, al editar el flujo, en «Datos de tu cuenta para revisar comprobantes».'
            : `El dato {{${v}}} de la cuenta está incompleto: se completa en el servidor.`,
        ),
    };
  };
  /** Lo que falta para poder encenderlo y solo se pone en el panel. */
  const pendingOf = (owner: FlowOwner, name: string, def: FlowDefinition): string[] => {
    const dir = accountMediaDir(dataDir, owner);
    const prompt = getActiveAiContext(db, owner, name)?.text ?? '';
    return [
      ...mediaFiles(def)
        .filter((f) => !existsSync(path.join(dir, f)))
        .map((f) => `Falta el archivo «${f}»: la persona lo sube en el panel, en ese mensaje del editor del flujo, y guarda.`),
      ...splitVariables(owner, name, [...new Set([...textVariables(def), ...contextVariables(prompt)])]).pending,
    ];
  };

  /** Revisa una definición sin guardarla. El estado encendido o apagado siempre es el que ya tenía. */
  const review = (owner: FlowOwner, name: string, base: FlowDefinition, raw: Record<string, unknown>) => {
    const rest = { ...raw };
    delete rest.enabled;
    const next = { ...rest, name, ...(base.enabled === undefined ? {} : { enabled: base.enabled }) };
    const v = store.validate(owner, name, next, base, 'aparte');
    if (!v.definition) return { v, pending: [], changes: [] };
    const textsOf = (d: FlowDefinition) => [...Object.values(d.texts), ...Object.values(d.templates ?? {}).flatMap((t) => t.params)];
    // Lo que ya estaba escrito no impide editar el resto.
    const before = new Set(textsOf(base));
    const texts = textsOf(v.definition).filter((t) => !before.has(t));
    const pending = pendingOf(owner, name, v.definition);
    v.problems = [
      ...new Set([
        ...friendlyProblems(v.definition),
        ...v.problems,
        ...splitVariables(owner, name, textVariables(v.definition)).unknown,
        ...(texts.some((t) => RUT.test(t)) ? [`En los textos ${RUT_PROBLEM}`] : []),
        // Uno encendido ya le escribe a gente: no puede quedar con algo que falta.
        ...(v.definition.enabled === false ? [] : pending),
      ]),
    ];
    const changes = diffFlows(base, v.definition).map((d) => ({ que: d.label, antes: cut(d.before), despues: cut(d.after) }));
    return { v, pending, changes };
  };
  const save = (owner: FlowOwner, name: string, row: FlowRow, base: FlowDefinition, raw: Record<string, unknown>) => {
    const { v, pending, changes } = review(owner, name, base, raw);
    if (v.problems.length > 0) throw new ToolProblem(bullets('No se guardó. Corrige esto:', v.problems));
    const saved = store.commit(owner, name, base, v, kit.user.id, log(owner));
    return {
      resultado: saved ? `Guardado como versión ${saved.version}.` : 'No había cambios.',
      version: saved?.version ?? row.version,
      encendido: v.definition!.enabled !== false,
      cambios: changes.map((c) => c.que),
      ...(v.warnings.length ? { avisos: v.warnings } : {}),
      ...(pending.length ? { falta_para_encenderlo: pending } : {}),
    };
  };
  const checkBase = (sent: number, current: number, what: string) => {
    if (sent !== current) throw new ToolProblem(`Mientras tanto cambió ${what}: la versión activa es ${current}, no ${sent}. Vuelve a leerlo con ver_flujo y aplica tus cambios sobre esa.`);
  };

  const aiProblems = (owner: FlowOwner): string[] => [
    ...(owner !== null && getPanelUser(db, owner)?.ai_allowed !== 1 ? ['La cuenta no tiene permiso para usar la IA: lo da el administrador de Aló.'] : []),
    ...(opts.aiKeys && opts.aiKeys.source(owner) === null ? ['Falta la clave de Anthropic: la persona la conecta en el panel, en «Clave de la IA».'] : []),
  ];

  // ───────────── consultas ─────────────

  kit.tool(
    'ver_guia',
    {
      title: 'Leer la guía de configuración',
      description: 'Cómo configurar una cuenta de Aló paso a paso: qué preguntarle a la persona, el formato de los flujos, cómo escribir el prompt de la IA y qué se hace solo en el panel. Léela antes de crear o editar un flujo.',
      input: z.object({}),
      effect: 'leer',
    },
    () => setupGuide('la dirección con la que ya estás conectado'),
  );

  kit.tool(
    'revisar_configuracion',
    {
      title: 'Revisar la configuración',
      description: 'Cómo está configurada la cuenta: números, flujos (también los apagados), IA y todo lo que falta. Empieza por aquí para configurar.',
      input: ofAccount,
      effect: 'leer',
    },
    (a) => {
      const owner = ownerOf(a);
      const numbers = flowNumbers(db, owner);
      const flows = listFlowNames(db, owner).flatMap((name) => {
        const row = getActiveFlow(db, owner, name);
        if (!row) return [];
        const def = definitionOf(row);
        return [
          {
            flujo: name,
            nombre: flowTitle(name, def),
            encendido: def.enabled !== false,
            version: row.version,
            empieza_con: def.triggers,
            funciona_en: placesOf(owner, name),
            tiene_prompt: Boolean(getActiveAiContext(db, owner, name)),
            falta: pendingOf(owner, name, def),
          },
        ];
      });
      return {
        cuenta: accountName(owner),
        numeros: numbers.map((c) => ({ numero: c.id, nombre: c.name, estado: STATUS_LABEL[opts.live.status(c.id) ?? 'stopped'] ?? 'Detenida' })),
        ia: { lista: aiProblems(owner).length === 0, falta: aiProblems(owner), limite_diario_por_persona: getAiSettings(db, owner).dailyLimit },
        flujos: flows,
        ...(numbers.length ? {} : { sin_numeros: 'La persona agrega su número en el panel, en «Agregar número». Los flujos se pueden preparar antes.' }),
      };
    },
  );

  kit.tool(
    'ver_flujo',
    {
      title: 'Ver un flujo completo',
      description: 'La definición completa de un flujo (mensajes, esperas, seguimientos), su prompt de la IA, en qué momentos responde, dónde funciona, los archivos disponibles y sus versiones.',
      input: ofFlow.extend({ version: z.number().int().positive().optional().describe('Una versión anterior del flujo. Sin ella, la activa.') }),
      effect: 'leer',
    },
    (a) => {
      const { owner, name, row, def } = flowOf(a);
      const shown = a.version === undefined ? row : getFlowVersion(db, owner, name, a.version);
      if (!shown) throw new ToolProblem(`El flujo «${name}» no tiene versión ${a.version}.`);
      const prompt = getActiveAiContext(db, owner, name);
      const vars = variablesOf(owner, name);
      return {
        flujo: name,
        version: shown.version,
        version_activa: row.version,
        encendido: def.enabled !== false,
        funciona_en: placesOf(owner, name),
        falta_para_encenderlo: pendingOf(owner, name, def),
        datos_de_banco: readFlowBank(accountDir(dataDir, owner), name) ? 'propios de este flujo' : ready(vars.banco) ? 'los generales de la cuenta' : 'faltan',
        definicion: definitionOf(shown),
        ia: {
          version_prompt: prompt?.version ?? 0,
          prompt: prompt?.text ?? null,
          responde_en: AI_FLOW_STAGES.filter((s) => aiStageOn(db, owner, name, s)),
          versiones_del_prompt: listAiContextVersions(db, owner, name).slice(0, 10).map((v) => ({ version: v.version, del: fmtDateTime(v.created_at) })),
        },
        archivos_de_la_cuenta: listMedia(accountMediaDir(dataDir, owner)),
        versiones: listFlowVersions(db, owner, name).slice(0, 10).map((v) => ({ version: v.version, del: fmtDateTime(v.created_at) })),
      };
    },
  );

  const definicion = z.record(z.string(), z.unknown()).describe('El flujo completo, en el formato de ver_guia. «name» y «enabled» se ignoran: el nombre no cambia y se enciende con encender_flujo.');

  kit.tool(
    'revisar_flujo',
    {
      title: 'Revisar un flujo sin guardarlo',
      description: 'Valida una definición y dice qué cambiaría respecto a la versión activa. No guarda nada.',
      input: ofFlow.extend({ definicion }),
      effect: 'leer',
    },
    (a) => {
      const { owner, name, def } = flowOf(a);
      const { v, pending, changes } = review(owner, name, def, a.definicion);
      return { se_puede_guardar: v.problems.length === 0, problemas: v.problems, avisos: v.warnings, falta_para_encenderlo: pending, cambios: changes };
    },
  );

  // ───────────── cambios ─────────────

  kit.tool(
    'crear_flujo',
    {
      title: 'Crear un flujo',
      description: 'Crea un flujo apagado, con solo un saludo. Después se completa con guardar_flujo.',
      input: ofAccount.extend({
        nombre: z.string().trim().min(1).max(40).describe('Nombre visible, p. ej. «Clases de tejido».'),
        frase: z.string().trim().min(2).max(80).describe('Frase que lo inicia, la que escribirá la gente (la del anuncio o del botón).'),
        numeros: z.array(z.string().max(32)).max(50).default([]).describe('Números donde funcionará. Se cambia después con donde_funciona.'),
      }),
      effect: 'cambiar',
    },
    (a) => {
      const owner = ownerOf(a);
      const ids = ownNumbers(owner, a.numeros);
      const r = store.create(owner, a.nombre, a.frase, ids, kit.user.id, log(owner));
      if ('problems' in r) throw new ToolProblem(r.problems.join(' '));
      return { flujo: r.slug, version: 1, encendido: false, funciona_en: ids };
    },
  );

  kit.tool(
    'guardar_flujo',
    {
      title: 'Guardar un flujo',
      description:
        'Guarda la definición completa como versión nueva. No lo enciende ni lo apaga; si ya está encendido, el cambio vale desde la próxima persona que lo inicie, así que muéstrale antes los mensajes a la persona y espera su aprobación. Para cambiar solo textos usa cambiar_textos.',
      input: ofFlow.extend({ version_base: z.number().int().positive().describe('La version_activa que leíste con ver_flujo.'), definicion }),
      effect: 'delicado',
    },
    (a) => {
      const { owner, name, row, def } = flowOf(a);
      checkBase(a.version_base, row.version, 'el flujo');
      return save(owner, name, row, def, a.definicion);
    },
  );

  kit.tool(
    'cambiar_textos',
    {
      title: 'Cambiar textos de un flujo',
      description: 'Cambia el texto de uno o más mensajes que ya existen en el flujo, sin reenviar todo. Con el flujo encendido vale desde la próxima persona: muestra antes el texto y espera la aprobación.',
      input: ofFlow.extend({
        version_base: z.number().int().positive().describe('La version_activa que leíste con ver_flujo.'),
        textos: z.record(z.string(), z.string().min(1).max(4096)).describe('Clave del texto (de «texts» en la definición) → texto nuevo.'),
      }),
      effect: 'delicado',
    },
    (a) => {
      const { owner, name, row, def } = flowOf(a);
      checkBase(a.version_base, row.version, 'el flujo');
      const unknown = Object.keys(a.textos).filter((k) => !Object.hasOwn(def.texts, k));
      if (unknown.length) throw new ToolProblem(`El flujo no tiene estos textos: ${unknown.join(', ')}. Los que hay: ${Object.keys(def.texts).join(', ')}.`);
      return save(owner, name, row, def, { ...def, texts: { ...def.texts, ...a.textos } });
    },
  );

  const ownNumbers = (owner: FlowOwner, ids: string[]): string[] => {
    const mine = new Set(flowNumbers(db, owner).map((c) => c.id));
    const wrong = ids.filter((id) => !mine.has(id));
    if (wrong.length) throw new ToolProblem(`Estos números no son de la cuenta: ${wrong.join(', ')}. Usa revisar_configuracion.`);
    return [...new Set(ids)];
  };

  kit.tool(
    'donde_funciona',
    {
      title: 'Elegir dónde funciona un flujo',
      description: 'Reemplaza la lista de números donde funciona el flujo. Si está encendido, empieza a responder en ellos al momento.',
      input: ofFlow.extend({ numeros: z.array(z.string().max(32)).max(50).describe('Todos los números donde debe funcionar. Vacía: en ninguno.') }),
      effect: 'delicado',
    },
    (a) => {
      const { owner, name, def } = flowOf(a);
      const r = store.setPlaces(owner, name, def, ownNumbers(owner, a.numeros), log(owner));
      if (r.problems.length) throw new ToolProblem(bullets('No se cambió:', r.problems));
      return { flujo: name, funciona_en: r.chosen, encendido: def.enabled !== false };
    },
  );

  kit.tool(
    'encender_flujo',
    {
      title: 'Encender o apagar un flujo',
      description:
        'Encendido, el bot les escribe solo a quienes manden la frase de inicio. Antes de encenderlo, muestra a la persona todos los mensajes y en qué números funciona, y espera que lo apruebe. Apagado, no empieza con nadie nuevo; quienes ya empezaron siguen.',
      input: ofFlow.extend({ encender: z.boolean() }),
      effect: 'delicado',
    },
    (a) => {
      const { owner, name, def } = flowOf(a);
      const rest: FlowDefinition = { ...def };
      delete rest.enabled;
      const next = a.encender ? rest : { ...rest, enabled: false };
      const v = a.encender
        ? store.validate(owner, name, next, def, 'aparte')
        : (({ flow }) => ({ problems: flow ? [] : ['El flujo no es válido.'], warnings: [], ...(flow ? { definition: flow.definition, json: flow.json, hash: flow.hash } : {}) }))(parseFlowDefinition(next));
      if (a.encender) {
        v.problems.push(...pendingOf(owner, name, def), ...splitVariables(owner, name, textVariables(def)).unknown);
      }
      if (v.problems.length) throw new ToolProblem(bullets(`No se pudo ${a.encender ? 'encender' : 'apagar'}:`, v.problems));
      const saved = store.commit(owner, name, def, v, kit.user.id, log(owner));
      const places = placesOf(owner, name);
      return {
        flujo: name,
        encendido: a.encender,
        ...(saved ? { version: saved.version } : { resultado: 'Ya estaba así.' }),
        funciona_en: places,
        ...(a.encender && places.length === 0 ? { aviso: 'Todavía no funciona en ningún número: elígelo con donde_funciona.' } : {}),
      };
    },
  );

  kit.tool(
    'volver_version',
    {
      title: 'Volver a una versión anterior',
      description: 'Recupera una versión anterior del flujo o de su prompt. El flujo queda encendido o apagado como está ahora.',
      input: ofFlow.extend({ que: z.enum(['flujo', 'prompt']), version: z.number().int().positive() }),
      effect: 'delicado',
    },
    (a) => {
      const { owner, name, row, def } = flowOf(a);
      if (a.que === 'flujo') {
        const old = getFlowVersion(db, owner, name, a.version);
        if (!old) throw new ToolProblem(`El flujo «${name}» no tiene versión ${a.version}.`);
        return save(owner, name, row, def, definitionOf(old));
      }
      const old = getAiContextVersion(db, owner, name, a.version);
      if (!old) throw new ToolProblem(`El prompt de «${name}» no tiene versión ${a.version}.`);
      const before = getActiveAiContext(db, owner, name)?.version ?? null;
      reviewPrompt(owner, name, def, old.text);
      activateAiContextVersion(db, owner, name, a.version);
      log(owner)('ia_contexto_activar', { flujo: name, version: a.version, antes: before });
      return `El prompt de «${name}» volvió a la versión ${a.version}.`;
    },
  );

  // ───────────── IA del flujo ─────────────

  function reviewPrompt(owner: FlowOwner, name: string, def: FlowDefinition, text: string): { warnings: string[]; pending: string[] } {
    const used = contextVariables(text);
    const { unknown, pending } = splitVariables(owner, name, used);
    const check = checkContext(text, getActiveAiContext(db, owner, name)?.text ?? null, Object.fromEntries(used.map((v) => [v, 'x'])));
    const problems = [
      ...check.problems,
      ...unknown,
      ...(RUT.test(text) ? [`En el prompt ${RUT_PROBLEM}`] : []),
      ...(def.enabled === false ? [] : pending),
    ];
    if (problems.length) throw new ToolProblem(bullets('No se guardó. Corrige esto:', problems));
    return { warnings: check.warnings, pending };
  }

  kit.tool(
    'guardar_prompt',
    {
      title: 'Guardar el prompt de la IA de un flujo',
      description: 'Guarda como versión nueva lo que la IA sabe del negocio y cómo responde en ese flujo. Con el flujo encendido vale desde la próxima respuesta: muéstralo antes y espera la aprobación.',
      input: ofFlow.extend({
        version_base: z.number().int().min(0).describe('La version_prompt que leíste con ver_flujo (0 si no tenía).'),
        prompt: z.string().min(1).max(MAX_CONTEXT_CHARS),
      }),
      effect: 'delicado',
    },
    (a) => {
      const { owner, name, def } = flowOf(a);
      const active = getActiveAiContext(db, owner, name);
      checkBase(a.version_base, active?.version ?? 0, 'el prompt');
      const text = cleanContext(a.prompt);
      const { warnings, pending } = reviewPrompt(owner, name, def, text);
      const row = savePanelAiContext(db, owner, name, text, kit.user.id);
      if (row) log(owner)('ia_contexto', { flujo: name, version: row.version, caracteres: text.length });
      const missing = [...pending, ...aiProblems(owner)];
      return {
        resultado: row ? `Guardado como versión ${row.version}.` : 'No había cambios.',
        version_prompt: row?.version ?? active!.version,
        ...(warnings.length ? { avisos: warnings } : {}),
        ...(missing.length ? { falta_para_que_responda: missing } : {}),
      };
    },
  );

  kit.tool(
    'configurar_ia',
    {
      title: 'Cuándo y cuánto responde la IA',
      description: 'Elige en qué momentos del flujo responde la IA, y el límite de respuestas por persona cada 24 horas (es el mismo para todos los flujos de la cuenta).',
      input: ofFlow.extend({
        momentos: z.array(z.enum(AI_FLOW_STAGES)).optional().describe('Todos los momentos en que debe responder; los demás quedan apagados. Sin esto, no cambian.'),
        limite_diario: z.number().int().min(1).max(MAX_AI_DAILY_LIMIT).optional(),
      }),
      effect: 'cambiar',
    },
    (a) => {
      const { owner, name } = flowOf(a);
      if (a.momentos) {
        const on = new Set<string>(a.momentos);
        db.transaction(() => {
          for (const s of AI_FLOW_STAGES) setAiStage(db, owner, name, s, on.has(s));
        })();
        log(owner)('ia_momentos', { flujo: name, momentos: AI_FLOW_STAGES.filter((s) => on.has(s)) });
      }
      if (a.limite_diario !== undefined) {
        setAiSettings(db, owner, { dailyLimit: a.limite_diario }, kit.user.id, kit.now());
        log(owner)('ia_limite', { flujo: name, limite: a.limite_diario });
      }
      return { responde_en: AI_FLOW_STAGES.filter((s) => aiStageOn(db, owner, name, s)), limite_diario_por_persona: getAiSettings(db, owner).dailyLimit };
    },
  );

  if (!opts.aiTester) return;
  const tester = opts.aiTester;
  const WHO = { c: 'clienta de prueba', a: 'mensaje automático', n: 'IA', s: 'nota' } as const;

  kit.tool(
    'probar_ia',
    {
      title: 'Probar un flujo y su IA',
      description: 'Simula una conversación: qué haría el bot y qué respondería la IA. No envía nada por WhatsApp, pero cada mensaje gasta un poco de la clave de IA de la cuenta.',
      input: ofFlow.extend({
        momento: z.enum(TEST_STAGES).default('waiting_payment').describe('En qué parte del flujo va la persona al empezar la prueba.'),
        mensajes: z.array(z.string().trim().min(1).max(MAX_TEST_TEXT)).min(1).max(5).describe('Lo que escribe la persona, un mensaje tras otro.'),
      }),
      effect: 'cambiar',
      external: true,
    },
    async (a) => {
      const { owner, name, def } = flowOf(a);
      const conn = placesOf(owner, name)[0] ?? flowNumbers(db, owner)[0]?.id;
      if (!conn) throw new ToolProblem('Para probar, la cuenta necesita al menos un número agregado en el panel.');
      const stop = aiProblems(owner);
      if (stop.length) throw new ToolProblem(stop.join(' '));
      const now = kit.now();
      let state = initialState({ name, def }, a.momento, (d, k) => hiddenDataRenderer(d.texts[k] ?? ''));
      const start = state.lines.length;
      for (const text of a.mensajes) {
        if (testCallsToday(opts, conn, now) >= MAX_TEST_CALLS_PER_DAY) {
          throw new ToolProblem(`La cuenta llegó a ${MAX_TEST_CALLS_PER_DAY} usos de la IA en pruebas en las últimas 24 horas. Sigue mañana.`);
        }
        state = await runTestTurn(opts, tester, { conn, state, text, now, render: hiddenDataRenderer });
      }
      return { mensajes_previos_del_flujo: start, conversacion: state.lines.map((l) => ({ de: WHO[l.kind], texto: l.text })) };
    },
  );
}
