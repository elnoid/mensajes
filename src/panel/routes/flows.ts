import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import multipart, { type Multipart, type MultipartFile } from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  activateFlowVersion,
  addFlowTarget,
  type FlowOwner,
  flowOwnerOf,
  type FlowRow,
  getActiveFlow,
  getFlowVersion,
  listFlowNames,
  listFlowTargets,
  listFlowVersions,
  savePanelFlowVersion,
  setFlowTargets,
} from '../../db/repos/flows.js';
import { getActiveAiContext } from '../../db/repos/ai-contexts.js';
import { AI_FLOW_STAGES, aiStageOn } from '../../db/repos/ai-settings.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { getPanelUser } from '../../db/repos/panel-users.js';
import {
  accountDir,
  accountMediaDir,
  checkFlowResources,
  flowVariables,
  parseFlowDefinition,
  PLACEHOLDER,
  readFlowBank,
  readVariable,
  saveFlowBank,
} from '../../flows/loader.js';
import { type FlowDefinition, isWaitStep, type Step } from '../../flows/schema.js';
import { field, fields, type PanelContext, query } from '../context.js';
import { flowNumbers, triggerConflicts } from '../flow-places.js';
import {
  applyAction,
  applyFields,
  applyUploads,
  MAX_UPLOAD_BYTES,
  uploadAccept,
  diffFlows,
  dropEmptyCaptions,
  flowSlug,
  flowTitle,
  flowWarnings,
  friendlyProblems,
  INTENT_TEXT,
  LONG_UNITS,
  listMedia,
  type MediaFiles,
  newFlow,
  orderedSequences,
  parseDraft,
  PAUSE_UNITS,
  sequenceTitle,
  splitDuration,
  STEP_KIND,
  stepKind,
  type Unit,
  UNIT_LABEL,
} from '../flow-editor.js';
import { fmtDateTime, type Html, html } from '../html.js';
import { icon, type IconName } from '../icons.js';
import { canvasForm, type EditorView } from '../flow-canvas.js';
import { csrfField } from '../layout.js';
import { errorPage } from '../server.js';
import { loadSession } from '../session.js';
import { requireConnection } from './connections.js';
import { cloudInfo } from '../../whatsapp/cloud/credentials.js';


const MEDIA_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.pdf': 'application/pdf',
};

/** Tipo por el contenido (los primeros bytes) y, si no se reconoce, por la extensión. */
function mediaType(file: string, data: Buffer): string {
  const head = data.subarray(0, 12);
  if (head.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WAVE') return 'audio/wav';
  if (head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  return MEDIA_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

type Upload = { filename: string; data: Buffer };

/** Archivos subidos en cada pedido (fuera del body, para que un campo de texto no se haga pasar por archivo). */
const uploadsByRequest = new WeakMap<FastifyRequest, Record<string, Upload>>();

type Validation = { problems: string[]; warnings: string[]; definition?: FlowDefinition; json?: string; hash?: string };

/** Filas aproximadas de un texto (con field-sizing el navegador las ajusta solo). */
const rowsFor = (text: string): number =>
  Math.min(16, Math.max(2, text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 52)), 0)));

/** Cantidad + unidad: "Espera [2] [segundos] antes". */
function timeInput(name: string, seconds: number, units: Unit[], label: string): Html {
  const { n, unit } = splitDuration(seconds, units);
  return html`<span class="tiempo-campo"><input name="${name}" inputmode="decimal" value="${String(n).replace('.', ',')}"
      aria-label="${label}: cantidad" class="numero-corto"><select name="${name}:unidad" aria-label="${label}: unidad">${units.map(
      (u) => html`<option value="${u}" ${u === unit ? 'selected' : ''}>${UNIT_LABEL[u]}</option>`,
    )}</select></span>`;
}

function fileInput(id: string, current: string, options: string[], label: string): Html {
  if (options.length === 0) {
    return html`<input name="archivo:${id}" value="${current}" aria-label="${label}" placeholder="nombre-del-archivo">`;
  }
  const list = current && !options.includes(current) ? [current, ...options] : options;
  return html`<select name="archivo:${id}" aria-label="${label}">
    ${current ? '' : html`<option value="" selected>Elige un archivo…</option>`}
    ${list.map((f) => html`<option value="${f}" ${f === current ? 'selected' : ''}>${f}${options.includes(f) ? '' : ' (no está en la carpeta)'}</option>`)}
  </select>`;
}

export function flowRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const dataDir = ctx.opts.dataDir ?? 'data';
  /** Media de la cuenta dueña del número (la comparten todos sus flujos y números). */
  const mediaDirOf = (conn: string): string => accountMediaDir(dataDir, flowOwnerOf(db, conn));

  /** Números de la cuenta cuyo config.json lista el flujo: ahí funciona siempre (lo decide el servidor). */
  const lockedTargets = (owner: FlowOwner, name: string): string[] =>
    flowNumbers(db, owner)
      .filter((c) => ctx.opts.live.setup(c.id)?.flows.some((f) => f.definition.name === name))
      .map((c) => c.id);

  /** Tras un cambio en los flujos de la cuenta, cada número que corre recarga los suyos. */
  const reloadOwner = (owner: FlowOwner) => {
    for (const c of flowNumbers(db, owner)) ctx.opts.live.reloadFlows(c.id);
  };

  const flowFor = (
    req: FastifyRequest,
    reply: FastifyReply,
  ): { conn: string; owner: FlowOwner; name: string; active: FlowRow } | null => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return null;
    const owner = flowOwnerOf(db, conn);
    const name = (req.params as { name: string }).name;
    const active = /^[a-z0-9_]+$/.test(name) ? getActiveFlow(db, owner, name) : undefined;
    if (!active) {
      void errorPage(ctx, req, reply, 404, 'Este flujo no existe en esta cuenta.');
      return null;
    }
    return { conn, owner, name, active };
  };

  /**
   * Valida igual que al arrancar (esquema, nombre, archivos de media y variables de la cuenta) y que
   * sus frases no choquen con otro flujo encendido en los números donde funciona.
   */
  const validate = (conn: string, owner: FlowOwner, name: string, raw: unknown, base: FlowDefinition): Validation => {
    const { flow, issues } = parseFlowDefinition(raw);
    if (!flow) return { problems: issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)), warnings: [] };
    const problems: string[] = [];
    const warnings = flowWarnings(base, flow.definition);
    if (flow.definition.name !== name) problems.push(`el "name" debe seguir siendo "${name}"`);
    const setup = ctx.opts.live.setup(conn);
    if (setup) {
      problems.push(
        ...checkFlowResources(flow.definition, {
          variables: flowVariables(accountDir(dataDir, owner), setup.variables, name),
          mediaDir: accountMediaDir(dataDir, owner),
          configDir: accountDir(dataDir, owner),
        }),
      );
    } else {
      warnings.push('Este número no está corriendo: no se pudo revisar que existan los archivos y variables.');
    }
    problems.push(...triggerConflicts(db, owner, name, flow.definition, listFlowTargets(db, owner, name)));
    return { problems, warnings, definition: flow.definition, json: flow.json, hash: flow.hash };
  };

  const authorName = (row: FlowRow): string =>
    row.source === 'panel' ? (row.created_by ? (getPanelUser(db, row.created_by)?.username ?? 'panel') : 'panel') : 'archivo del servidor';

  /** Resumen de la IA del flujo en el editor, con enlace a su página. */
  const aiCard = (conn: string, owner: FlowOwner, name: string): Html => {
    const own = getActiveAiContext(db, owner, name);
    const on = AI_FLOW_STAGES.filter((s) => aiStageOn(db, owner, name, s)).length;
    return html`<section class="tarjeta" id="ia">
      <h2>IA</h2>
      <p>${own ? `Prompt guardado (versión ${own.version}).` : 'Todavía sin prompt: la IA no responde preguntas en este flujo.'}
        ${own ? html`<span class="sutil">Responde en ${on} de ${AI_FLOW_STAGES.length} momentos.</span>` : ''}</p>
      <a class="boton" href="/c/${conn}/flujos/${name}/ia">${icon('ia')} ${own ? 'Abrir la IA de este flujo' : 'Escribir el prompt'}</a>
    </section>`;
  };


  /** Interruptor rojo/verde: un clic enciende o apaga el flujo (guarda una versión nueva). */
  const toggle = (conn: string, name: string, def: FlowDefinition | null, csrf: string, back: 'lista' | 'editor'): Html => {
    const on = def?.enabled !== false;
    const title = flowTitle(name, def);
    return html`<form method="post" action="/c/${conn}/flujos/${name}/estado" class="interruptor-form">
      ${csrfField(csrf)}<input type="hidden" name="encender" value="${on ? '0' : '1'}"><input type="hidden" name="volver" value="${back}">
      <button class="interruptor ${on ? 'encendido' : 'apagado'}" role="switch" aria-checked="${on ? 'true' : 'false'}"
        aria-label="${title}: ${on ? 'encendido. Toca para apagarlo' : 'apagado. Toca para encenderlo'}"
        title="${on ? 'Toca para apagarlo' : 'Toca para encenderlo'}">
        <span class="interruptor-riel"><span class="interruptor-perilla"></span></span>
      </button>
    </form>`;
  };

  // ───────────────────────────── lista y creación ─────────────────────────────

  const listPage = (req: FastifyRequest, reply: FastifyReply, conn: string, o: { problems?: string[]; body?: unknown } = {}) => {
    const owner = flowOwnerOf(db, conn);
    const names = listFlowNames(db, owner);
    const numbers = new Map(flowNumbers(db, owner).map((c) => [c.id, c.name]));
    const csrf = req.session!.csrf_token;
    return ctx.render(req, reply, {
      title: 'Flujos',
      current: { id: conn, section: 'flujos' },
      body: html`<div class="encabezado"><h1>Flujos</h1></div>
        ${names.length === 0
          ? html`<p class="tarjeta vacio">Tu cuenta todavía no tiene flujos. Crea el primero abajo.</p>`
          : html`<p class="sutil flujos-intro">Los flujos son de tu cuenta: cada uno elige en qué números funciona.</p>
            <ul class="flujos-lista">${names.map((n) => {
              const a = getActiveFlow(db, owner, n);
              const targets = listFlowTargets(db, owner, n).filter((t) => numbers.has(t));
              const here = targets.includes(conn);
              const def = a ? (JSON.parse(a.definition_json) as FlowDefinition) : null;
              const count = def ? Object.values(def.sequences).reduce((s, q) => s + q.steps.filter((x) => !isWaitStep(x)).length, 0) : 0;
              return html`<li class="tarjeta flujo-tarjeta">
                <span class="flujo-tarjeta-cabeza"><a class="flujo-enlace" href="/c/${conn}/flujos/${n}"><strong>${flowTitle(n, def)}</strong></a>
                  ${toggle(conn, n, def, csrf, 'lista')}</span>
                <span class="frases">${def?.triggers.map((t) => html`<span class="frase">«${t}»</span>`) ?? ''}</span>
                <span class="donde-lista">${icon('telefono')}${targets.length === 0
                  ? html`<span class="sutil">No funciona en ningún número</span>`
                  : targets.map((t) => html`<span class="donde-numero ${t === conn ? 'donde-actual' : ''}">${numbers.get(t)}</span>`)}
                  ${here || targets.length === 0 ? '' : html`<span class="sutil">· no en este número</span>`}</span>
                <span class="sutil">${count} ${count === 1 ? 'mensaje' : 'mensajes'} · versión ${a?.version ?? '?'} ·
                  ${a ? `${authorName(a)}, ${fmtDateTime(a.created_at)}` : ''}</span>
              </li>`;
            })}</ul>`}
        <section class="tarjeta crear-flujo">
          <h2>Crear un flujo</h2>
          <p class="ayuda">Parte con un saludo y apagado: no responde a nadie hasta que lo enciendas con su interruptor. Queda marcado
            para funcionar en este número; en el editor puedes sumar otros.</p>
          ${o.problems?.length
            ? html`<div class="aviso aviso-error" role="alert"><ul>${o.problems.map((p) => html`<li>${p}</li>`)}</ul></div>`
            : ''}
          <form method="post" action="/c/${conn}/flujos/nuevo" class="formulario crear-flujo-form">
            ${csrfField(csrf)}
            <label>Nombre <input name="nombre" required maxlength="40" placeholder="Ej.: Clases de tejido" value="${field(o.body, 'nombre')}"></label>
            <label>Frase que lo inicia <input name="frase" required maxlength="80" placeholder="Ej.: quiero tejer" value="${field(o.body, 'frase')}"></label>
            <button class="primario">Crear flujo</button>
          </form>
        </section>`,
    });
  };

  app.get('/c/:conn/flujos', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return listPage(req, reply, conn);
  });

  app.post('/c/:conn/flujos/nuevo', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const title = field(req.body, 'nombre').trim();
    const trigger = field(req.body, 'frase').trim().toLowerCase();
    const slug = flowSlug(title);
    const problems: string[] = [];
    if (!slug) problems.push('Escribe un nombre con letras o números.');
    else if (listFlowNames(db, owner).includes(slug)) problems.push('Ya existe un flujo con ese nombre en tu cuenta.');
    if (!trigger) problems.push('Escribe la frase que inicia el flujo.');
    const parsed = problems.length ? null : parseFlowDefinition(newFlow(slug, title, trigger)).flow;
    if (!parsed) {
      reply.code(422);
      return listPage(req, reply, conn, { problems: problems.length ? problems : ['No se pudo crear el flujo.'], body: req.body });
    }
    db.transaction(() => {
      savePanelFlowVersion(db, owner, slug, parsed.json, parsed.hash, req.user!.id);
      addFlowTarget(db, owner, slug, conn);
    })();
    ctx.opts.live.reloadFlows(conn);
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'crear_flujo', detail: { flujo: slug }, at: ctx.now() });
    return reply.redirect(`/c/${conn}/flujos/${slug}?aviso=flujo_creado`, 303);
  });

  // ───────────────────────────── editor ─────────────────────────────

  type EditorOpts = {
    conn: string;
    owner: FlowOwner;
    name: string;
    base: FlowRow;
    advanced: boolean;
    /** Editor guiado: «lienzo» (bloques conectados, por defecto) o «lista» (mensajes uno bajo otro). */
    view?: EditorView;
    draft?: FlowDefinition;
    problems?: string[];
    jsonText?: string;
    /** Se acaban de guardar los datos de la cuenta del flujo. */
    bankSaved?: boolean;
    /** Mostrar «Plantilla de Meta» en seguimientos y recordatorios (lo calcula `editor`). */
    showTemplates?: boolean;
    /** Aviso de arriba (p. ej. «guardado» con algo a tener en cuenta). */
    notice?: { kind: 'ok' | 'info' | 'error'; text: string };
  };

  const STEP_ICON: Record<string, IconName> = { text: 'chats', voice: 'microfono', image: 'imagen', document: 'archivo' };

  const guidedForm = (o: EditorOpts, csrf: string, draft: FlowDefinition, media: MediaFiles): Html => {
    const action = `/c/${o.conn}/flujos/${o.name}/revisar`;
    const mediaUrl = (file: string) => `/c/${o.conn}/media/${encodeURIComponent(file)}`;
    const btn = (verb: string, id: string, label: string, name: IconName, disabled = false, anchor = id) =>
      html`<button class="boton-icono" name="accion" value="${verb}:${id}" formaction="${action}#p-${anchor}" title="${label}"
        aria-label="${label}" ${verb === 'subir' ? html`data-mover="arriba"` : verb === 'bajar' ? html`data-mover="abajo"` : ''}
        ${disabled ? 'disabled' : ''}>${icon(name)}</button>`;
    const moveButtons = (id: string, i: number, n: number, what: string, dup = true) =>
      html`<span class="paso-acciones">
        ${btn('subir', id, `Subir ${what}`, 'arriba', i === 0)}${btn('bajar', id, `Bajar ${what}`, 'abajo', i === n - 1)}
        ${dup ? btn('duplicar', id, `Duplicar ${what}`, 'copiar') : ''}${btn('borrar', id, `Borrar ${what}`, 'borrar')}
      </span>`;
    const upload = (id: string, kind: 'voice' | 'image' | 'document') =>
      html`<span class="subir">
        <label><span class="oculto">Subir un archivo nuevo</span>
          <input type="file" name="subir:${id}" accept="${uploadAccept(kind)}"></label>
        <button name="accion" value="cargar:${id}" formaction="${action}#p-${id}">${icon('subir')} Subir archivo</button>
      </span>`;
    const bubble = (key: string, label: string, placeholder = '') =>
      html`<textarea name="texto:${key}" class="burbuja-editor" rows="${rowsFor(draft.texts[key] ?? '')}" aria-label="${label}"
        ${placeholder ? html`placeholder="${placeholder}"` : ''}>${draft.texts[key] ?? ''}</textarea>`;
    /**
     * Plantilla de Meta para un texto que puede salir pasadas 24 h (seguimientos y recordatorios). Se
     * muestra si el flujo ya tiene plantillas o funciona en algún número por la API oficial.
     */
    const templateField = (key: string): Html | '' => {
      if (!o.showTemplates) return '';
      const t = draft.templates?.[key];
      return html`<details class="plantilla-meta" ${t ? 'open' : ''}>
        <summary>Si pasaron más de 24 h (API oficial): plantilla de Meta${t ? html` · <strong>${t.name}</strong>` : ''}</summary>
        <p class="sutil">Con la API oficial, pasadas 24 horas desde el último mensaje de la clienta solo se le puede escribir con una
          plantilla aprobada por Meta (se paga por envío). Escribe el nombre tal como aparece en el Administrador de WhatsApp.
          Sin plantilla, este mensaje no se envía y te avisamos en el panel.</p>
        <input type="hidden" name="plantilla_campo:${key}" value="1">
        <div class="plantilla-campos">
          <label>Nombre de la plantilla <input name="plantilla:${key}" value="${t?.name ?? ''}" placeholder="recordatorio_aporte"
            autocomplete="off" spellcheck="false"></label>
          <label>Idioma <input name="idioma:${key}" value="${t?.language ?? 'es'}" size="6" autocomplete="off" spellcheck="false"></label>
        </div>
        <label>Valores de {{1}}, {{2}}… de la plantilla (uno por línea; opcional)
          <textarea name="valores:${key}" rows="2">${(t?.params ?? []).join('\n')}</textarea></label>
      </details>`;
    };
    const ADD_KINDS = [
      ['texto', 'Mensaje'],
      ['audio', 'Nota de voz'],
      ['imagen', 'Imagen'],
      ['pdf', 'PDF'],
      ['espera', 'Esperar respuesta'],
    ] as const;
    /** «+» entre dos mensajes: agrega el bloque elegido justo en esa posición. */
    const insertHere = (seq: string, pos: number, suffix = ''): Html =>
      html`<li class="insertar" id="p-insertar-${seq}-${pos}${suffix}"><details>
        <summary title="Agregar aquí" aria-label="Agregar un bloque aquí">${icon('mas')}</summary>
        <div class="agregar-opciones">${ADD_KINDS.map(
          ([k, label]) => html`<button name="accion" value="agregar:${seq}:${k}:${pos}" formaction="${action}#p-insertar-${seq}-${pos}">${label}</button>`,
        )}</div>
      </details></li>`;
    const ADD_ICON: Record<(typeof ADD_KINDS)[number][0], IconName> = {
      texto: 'chats',
      audio: 'microfono',
      imagen: 'imagen',
      pdf: 'archivo',
      espera: 'reloj',
    };
    /** Barra fija arriba de la ventana de un bloque del lienzo: agrega al final de ese bloque. */
    const addBar = (seq: string, pos: number, anchor: string): Html =>
      html`<div class="lz-agregar-barra" role="group" aria-label="Agregar al final de este bloque">${ADD_KINDS.filter(([k]) => k !== 'espera').map(
        ([k, label]) => html`<button class="agregar-${k}" name="accion" value="agregar:${seq}:${k}:${pos}" formaction="${action}#${anchor}">
          ${icon(ADD_ICON[k])} ${label}</button>`,
      )}</div>`;

    const stepItem = (step: Step, i: number, n: number): Html => {
      const kind = stepKind(step);
      if (isWaitStep(step)) {
        return html`<li class="paso-editor paso-espera" id="p-${step.id}"><input type="hidden" name="pos:${step.id}" value="${i}">
          <div class="paso-barra"><span class="tipo tipo-espera">${icon('reloj')} Esperar respuesta</span>${moveButtons(step.id, i, n, 'la espera')}</div>
          <p class="espera-linea">Espera hasta ${timeInput(`espera:${step.id}`, step.wait_reply_s, LONG_UNITS, 'Tiempo máximo de espera')}
            que responda. Si no responde:
            <select name="alvencer:${step.id}" aria-label="Si no responde">
              <option value="continue" ${step.on_timeout !== 'end' ? 'selected' : ''}>sigue con el siguiente mensaje</option>
              <option value="end" ${step.on_timeout === 'end' ? 'selected' : ''}>termina el flujo</option>
            </select></p>
          <input type="hidden" name="sino_campo:${step.id}" value="1">
          <label class="casilla espera-no"><input type="checkbox" name="sino:${step.id}" value="1" ${step.on_no ? 'checked' : ''}>
            <span>Si responde que no («no», «no gracias», «ahora no»…), se corta el flujo y no se le envía nada más.</span></label>
          ${step.reminders.length
            ? html`<ol class="recordatorios">${step.reminders.map(
                (r, j) => html`<li id="p-${r.id}">
                  <div class="paso-barra"><span class="tipo tipo-recordatorio">Recordatorio</span>
                    <span class="tiempo">a los ${timeInput(`demora:${r.id}`, r.delay_min * 60, LONG_UNITS, 'Cuándo se envía el recordatorio')} de espera</span>
                    ${moveButtons(r.id, j, step.reminders.length, 'el recordatorio', false)}</div>
                  ${bubble(r.text, 'Texto del recordatorio')}${templateField(r.text)}
                </li>`,
              )}</ol>`
            : ''}
          <button class="enlace agregar-chico" name="accion" value="recordatorio:${step.id}" formaction="${action}#p-${step.id}">
            ${icon('mas')} Recordatorio mientras espera</button>
        </li>`;
      }
      let body: Html;
      if (step.send === 'text') body = bubble(step.text, 'Texto del mensaje');
      else if (step.send === 'voice') {
        body = html`<div class="adjunto adjunto-columna">
          <span class="adjunto-fila">${icon('archivo')} ${fileInput(step.id, step.file, media.voice, 'Archivo de la nota de voz')}</span>
          ${upload(step.id, 'voice')}
          ${media.voice.includes(step.file)
            ? html`<audio controls preload="none" src="${mediaUrl(step.file)}" aria-label="Escuchar la nota de voz"></audio>`
            : ''}
        </div>`;
      } else if (step.send === 'image') {
        body = html`<div class="adjunto adjunto-columna">
            ${media.image.includes(step.file)
              ? html`<img class="vista-imagen" src="${mediaUrl(step.file)}" alt="Vista previa de ${step.file}" loading="lazy">`
              : ''}
            <span class="adjunto-fila">${icon('archivo')} ${fileInput(step.id, step.file, media.image, 'Archivo de la imagen')}</span>
            ${upload(step.id, 'image')}
          </div>
          ${step.caption
            ? html`${bubble(step.caption, 'Texto bajo la imagen', 'Texto bajo la imagen (opcional)')}
                <button class="enlace agregar-chico" name="accion" value="sin_texto_imagen:${step.id}" formaction="${action}#p-${step.id}">
                  ${icon('borrar')} Quitar el texto</button>`
            : html`<button class="enlace agregar-chico" name="accion" value="texto_imagen:${step.id}" formaction="${action}#p-${step.id}">
                ${icon('mas')} Agregar texto bajo la imagen</button>`}`;
      } else {
        body = html`<div class="adjunto adjunto-columna">
            <span class="adjunto-fila">${icon('archivo')} ${fileInput(step.id, step.file, media.document, 'Archivo del PDF')}</span>
            ${upload(step.id, 'document')}
          </div>
          <label class="nombre-pdf">Nombre que verá la clienta <input name="nombre:${step.id}" value="${step.filename}"></label>`;
      }
      return html`<li class="paso-editor paso-${kind}" id="p-${step.id}"><input type="hidden" name="pos:${step.id}" value="${i}">
        <div class="paso-barra"><span class="tipo tipo-${kind}">${icon(STEP_ICON[kind] ?? 'chats')} ${STEP_KIND[kind]}</span>
          <span class="tiempo">Espera ${timeInput(`pausa:${step.id}`, step.pause_s, PAUSE_UNITS, 'Pausa antes de enviar')}</span>
          ${moveButtons(step.id, i, n, 'el mensaje')}</div>
        ${body}
      </li>`;
    };

    const followupCard = (seq: string, list: { id: string; text: string; delay_min: number }[]): Html =>
      html`<section class="tarjeta secuencia-editor seguimiento-editor" id="seguimiento-${seq}">
        <div class="secuencia-cabeza"><div>
          <h2>Seguimiento${seq === draft.start ? '' : html` · ${sequenceTitle(draft, seq)}`}</h2>
          <p class="sutil">Si no responde, se envían después del último mensaje de «${sequenceTitle(draft, seq)}». Se cancelan si
            responde, paga o pausas el bot.</p></div></div>
        ${list.length
          ? html`<ol class="hilo">${list.map(
              (f, i) => html`<li class="paso-editor paso-seguimiento" id="p-${f.id}">
                <div class="paso-barra"><span class="tipo tipo-seguimiento">${icon('reloj')} ${timeInput(`demora:${f.id}`, f.delay_min * 60, LONG_UNITS, 'Cuándo se envía el seguimiento')} después</span>
                  ${moveButtons(f.id, i, list.length, 'el seguimiento')}</div>
                ${bubble(f.text, 'Texto del seguimiento')}${templateField(f.text)}
              </li>`,
            )}</ol>`
          : html`<p class="vacio">Sin seguimientos: si no responde, no se le vuelve a escribir.</p>`}
        <button class="agregar-boton" id="p-agregar-seguimiento-${seq}" name="accion" value="agregar:${seq}:seguimiento"
          formaction="${action}#p-agregar-seguimiento-${seq}">${icon('mas')} Agregar seguimiento</button>
      </section>`;

    const intentTexts = Object.entries(draft.intents).flatMap(([intent, a]) =>
      a
        ? (['reply', 'reminder', 'confirm'] as const)
            .filter((k) => a[k])
            .map((k) => ({ key: a[k]!, label: INTENT_TEXT[intent]?.[k] ?? intent, reminder: k === 'reminder' }))
        : [],
    );
    const accountPath = accountDir(dataDir, o.owner);
    const flowBank = readFlowBank(accountPath, o.name);
    const generalBank = readVariable(accountPath, 'banco');
    const bankCard: Html = html`<section class="tarjeta cuenta-pago" id="cuenta-pago">
        <h2>Datos de tu cuenta para revisar comprobantes</h2>
        <p class="sutil">Cuando una clienta de este flujo manda un comprobante, el bot revisa que la transferencia sea a esta
          cuenta (por el RUT, o por el titular y el banco). Si un mensaje dice <code>{{banco}}</code>, se escriben estos datos.
          Se guardan aparte, fuera del flujo, y solo los ve quien tiene acceso a la cuenta.</p>
        <label>Datos de la cuenta <small>Banco y tipo de cuenta, número, titular, RUT y correo, uno por línea.</small>
          <textarea name="cuenta_pago" rows="6" spellcheck="false"
            placeholder="Banco Estado · Cuenta RUT&#10;N° 12345678&#10;Titular: Ana Pérez&#10;RUT 12.345.678-5&#10;ana@correo.cl">${flowBank}</textarea></label>
        <p class="sutil">${flowBank
          ? 'Guardados: los comprobantes de este flujo se revisan con estos datos.'
          : generalBank && !generalBank.includes(PLACEHOLDER)
            ? 'Vacío: se usan los datos generales de la cuenta (banco.txt).'
            : 'Vacío: sin datos para comparar, los comprobantes quedan para que los revises tú.'}</p>
        <button name="accion" value="cuenta_pago" formaction="${action}#cuenta-pago">Guardar datos de la cuenta</button>
      </section>`;
    const endText = { completed: 'Al terminar, el flujo se cierra.', waiting_payment: 'Al terminar, queda esperando su comprobante.', paid: 'Al terminar, queda como pagada.' };

    const startFields: Html = html`<div class="inicio-campos">
          <label>Frases que lo inician <small>Una por línea. Empieza si el mensaje la contiene, sin importar mayúsculas ni tildes.</small>
            <textarea name="disparadores" rows="${Math.max(2, draft.triggers.length + 1)}">${draft.triggers.join('\n')}</textarea></label>
          <label>Estado <small>Apagado no inicia con nadie nuevo; las que ya empezaron siguen.</small>
            <select name="estado">
              <option value="encendido" ${draft.enabled !== false ? 'selected' : ''}>Encendido</option>
              <option value="apagado" ${draft.enabled === false ? 'selected' : ''}>Apagado</option>
            </select></label>
        </div>`;
    const hiddenFields: Html = html`${csrfField(csrf)}<input type="hidden" name="base" value="${o.base.version}">
      <input type="hidden" name="borrador" value="${JSON.stringify(draft)}">
      <input type="hidden" name="vista" value="${o.view ?? 'lienzo'}">
      <button class="oculto" name="accion" value="actualizar" tabindex="-1" aria-hidden="true">Actualizar</button>`;

    if (o.view !== 'lista') {
      return canvasForm({
        draft,
        action,
        media,
        mediaUrl,
        hidden: hiddenFields,
        startFields,
        stepItem,
        addBar,
        followupCard,
        bankCard,
        flowBank,
        generalBank: generalBank && !generalBank.includes(PLACEHOLDER) ? generalBank : '',
        intentTexts: intentTexts.map((t) => ({ label: t.label, field: html`${bubble(t.key, t.label)}${t.reminder ? templateField(t.key) : ''}` })),
        addKinds: ADD_KINDS,
      });
    }

    return html`<form method="post" action="${action}" class="editor-flujo" id="editor-flujo" enctype="multipart/form-data">
      ${hiddenFields}
      <section class="tarjeta inicio-flujo">
        <h2>Cómo empieza</h2>
        ${startFields}
      </section>
      ${orderedSequences(draft).map((seq) => {
        const s = draft.sequences[seq]!;
        const paid = draft.receipt?.valid.sequence === seq;
        return html`${paid ? bankCard : ''}<section class="tarjeta secuencia-editor" id="secuencia-${seq}">
          <div class="secuencia-cabeza">
            <div><h2>${sequenceTitle(draft, seq)}</h2>
              <p class="sutil">${seq === draft.start
                ? 'Se envía a quien escribe una de las frases de inicio.'
                : paid
                  ? 'Se envía cuando la clienta manda un comprobante válido.'
                  : ''}</p></div>
            ${seq === draft.start
              ? ''
              : html`<button class="enlace peligro-texto" name="accion" value="quitar_secuencia:${seq}" formaction="${action}">Quitar secuencia</button>`}
          </div>
          <ol class="hilo">${s.steps.map((st, i) => html`${insertHere(seq, i)}${stepItem(st, i, s.steps.length)}`)}</ol>
          <p class="sutil fin-secuencia">${endText[s.end]}</p>
          <details class="agregar" id="p-agregar-${seq}">
            <summary>${icon('mas')} Agregar</summary>
            <div class="agregar-opciones">
              ${ADD_KINDS.map(
                ([k, label]) => html`<button name="accion" value="agregar:${seq}:${k}" formaction="${action}#p-agregar-${seq}">${label}</button>`,
              )}
            </div>
          </details>
        </section>
        ${seq === draft.start || s.followups.length ? followupCard(seq, s.followups) : ''}`;
      })}
      ${draft.receipt && draft.sequences[draft.receipt.valid.sequence] ? '' : bankCard}
      ${draft.receipt
        ? ''
        : html`<button class="agregar-secuencia" name="accion" value="cuando_paga" formaction="${action}#secuencia-si_paga">
            ${icon('mas')} Mensajes para cuando envía un comprobante válido</button>`}
      ${intentTexts.length
        ? html`<details class="tarjeta respuestas-auto">
            <summary><strong>Respuestas automáticas</strong>
              <span class="sutil">Lo que contesta el bot si la clienta dice que ya pagó, que pagará después o que no le interesa.</span></summary>
            ${intentTexts.map((t) => html`<label class="respuesta-auto">${t.label} ${bubble(t.key, t.label)}</label>${t.reminder ? templateField(t.key) : ''}`)}
          </details>`
        : ''}
    </form>`;
  };

  const editor = (req: FastifyRequest, reply: FastifyReply, o: EditorOpts) => {
    const csrf = req.session!.csrf_token;
    const saved = JSON.parse(o.base.definition_json) as FlowDefinition;
    const draft = o.draft ?? saved;
    const versions = listFlowVersions(db, o.owner, o.name);
    const media = listMedia(mediaDirOf(o.conn));
    const [latest, ...older] = versions;
    const numbers = flowNumbers(db, o.owner);
    const targets = new Set(listFlowTargets(db, o.owner, o.name));
    const locked = new Set(lockedTargets(o.owner, o.name));
    o.showTemplates =
      Object.keys(draft.templates ?? {}).length > 0 || [o.conn, ...targets].some((id) => cloudInfo(dataDir, id).cloud);
    const form: Html = o.advanced
      ? html`<form method="post" action="/c/${o.conn}/flujos/${o.name}/revisar" class="formulario editor tarjeta">
          ${csrfField(csrf)}<input type="hidden" name="base" value="${o.base.version}"><input type="hidden" name="modo" value="avanzado">
          <p class="ayuda">El flujo completo en JSON (el mismo formato que <code>flows/${o.name}.json</code>), para ajustes que el editor
            no muestra. Se valida antes de guardar.</p>
          <label>JSON <textarea name="json" rows="30" spellcheck="false" class="codigo">${o.jsonText ?? JSON.stringify(saved, null, 2)}</textarea></label>
          <button class="primario">Revisar cambios</button>
        </form>`
      : guidedForm(o, csrf, draft, media);
    const lienzo = !o.advanced && o.view !== 'lista';
    const dondeCard: Html = html`<section class="tarjeta donde" id="donde">
              <h2>Dónde funciona</h2>
              <p class="ayuda">Marca los números de tu cuenta donde este flujo responde. Todos usan la misma versión.</p>
              <form method="post" action="/c/${o.conn}/flujos/${o.name}/donde" class="formulario">
                ${csrfField(csrf)}
                <ul class="donde-casillas">${numbers.map(
                  (c) => html`<li><label class="casilla">
                    <input type="checkbox" name="numero" value="${c.id}" ${targets.has(c.id) || locked.has(c.id) ? 'checked' : ''}
                      ${locked.has(c.id) ? 'disabled' : ''}>
                    <span>${c.name}${c.id === o.conn ? html` <span class="sutil">(este número)</span>` : ''}
                      ${locked.has(c.id) ? html`<small>Siempre: lo pide la configuración del servidor de este número.</small>` : ''}</span>
                  </label></li>`,
                )}</ul>
                <button>Guardar dónde funciona</button>
              </form>
            </section>`;
    const versionsCard: Html = html`<section class="tarjeta versiones">
              <h2>Versiones</h2>
              ${latest
                ? html`<div class="version-actual">
                    <span><span><strong>Versión ${latest.version}</strong>${latest.active ? html`<span class="etiqueta etiqueta-flujo">activa</span>` : ''}</span>
                      <span class="sutil">${authorName(latest)} · ${fmtDateTime(latest.created_at)}</span></span>
                    <a class="boton boton-chico" href="/c/${o.conn}/flujos/${o.name}/versiones/${latest.version}/json" download hx-boost="false">${icon('descargar')} Exportar</a>
                  </div>`
                : ''}
              ${older.length
                ? html`<details class="versiones-anteriores"><summary>Versiones anteriores (${older.length})</summary>
                    <ul class="historial">${older.map(
                      (v) => html`<li>
                        <span><strong>Versión ${v.version}</strong> ${v.active ? html`<span class="etiqueta etiqueta-flujo">activa</span>` : ''}</span>
                        <span class="sutil">${authorName(v)} · ${fmtDateTime(v.created_at)}</span>
                        <span class="historial-acciones">
                          <a href="/c/${o.conn}/flujos/${o.name}/versiones/${v.version}/json" download hx-boost="false">exportar</a>
                          ${v.active
                            ? ''
                            : html`<form method="post" action="/c/${o.conn}/flujos/${o.name}/versiones/${v.version}/activar" class="en-linea"
                                hx-confirm="¿Volver a la versión ${v.version}? Las clientas nuevas recibirán esa versión.">
                                ${csrfField(csrf)}<button class="enlace">activar</button></form>`}
                        </span>
                      </li>`,
                    )}</ul>
                  </details>`
                : ''}
            </section>`;
    const sideDrawer = (id: string, iconName: IconName, title: string, body: Html): Html =>
      html`<aside class="lz-cajon lz-cajon-lateral" id="${id}" aria-label="${title}">
        <div class="lz-cajon-cabeza"><span class="lz-icono">${icon(iconName)}</span><h2>${title}</h2>
          <a class="boton-icono lz-cerrar" href="#lienzo" title="Cerrar" aria-label="Cerrar el panel">${icon('cerrar')}</a></div>
        <div class="lz-cajon-cuerpo">${body}</div>
      </aside>`;
    const mode = o.advanced ? 'avanzado' : (o.view ?? 'lienzo');
    return ctx.render(req, reply, {
      ...(o.bankSaved ? { notice: { kind: 'ok' as const, text: 'Listo: los comprobantes de este flujo se revisan con estos datos desde ahora.' } } : {}),
      ...(o.notice ? { notice: o.notice } : {}),
      title: flowTitle(o.name, saved),
      current: { id: o.conn, section: 'flujos' },
      body: html`<p class="volver"><a href="/c/${o.conn}/flujos">${icon('volver')} Flujos</a></p>
        <div class="encabezado"><h1>${flowTitle(o.name, saved)}</h1>
          ${toggle(o.conn, o.name, JSON.parse(getActiveFlow(db, o.owner, o.name)?.definition_json ?? 'null') as FlowDefinition | null, csrf, 'editor')}
          <span class="sutil">Versión activa: ${o.base.version}</span></div>
        <div class="barra-editor">
          <nav class="pestanas-chicas" aria-label="Modo de edición">
            <a href="/c/${o.conn}/flujos/${o.name}" class="${mode === 'lienzo' ? 'activa' : ''}">Lienzo</a>
            <a href="/c/${o.conn}/flujos/${o.name}?modo=lista" class="${mode === 'lista' ? 'activa' : ''}">Lista</a>
            <a href="/c/${o.conn}/flujos/${o.name}?modo=avanzado" class="${mode === 'avanzado' ? 'activa' : ''}">Avanzado (JSON)</a>
          </nav>
          ${o.advanced
            ? ''
            : html`<span class="barra-editor-acciones">
                ${lienzo
                  ? html`<a class="boton boton-chico" href="#cajon-ia">${icon('ia')} IA del flujo</a>
                      <a class="boton boton-chico" href="#cajon-donde">${icon('telefono')} Dónde funciona</a>
                      <a class="boton boton-chico" href="#cajon-versiones">${icon('reloj')} Versiones</a>`
                  : ''}
                <a class="boton boton-chico descartar" href="/c/${o.conn}/flujos/${o.name}${o.view === 'lista' ? '?modo=lista' : ''}">Descartar</a>
                <button type="submit" class="primario boton-chico" form="editor-flujo" name="accion" value="guardar">${icon('check')} Guardar cambios</button>
              </span>`}
        </div>
        ${o.problems?.length
          ? html`<div class="aviso aviso-error" role="alert"><strong>No se guardó: corrige esto primero.</strong>
              <ul>${o.problems.map((p) => html`<li>${p}</li>`)}</ul></div>`
          : ''}
        ${lienzo
          ? html`${form}
              ${sideDrawer('cajon-donde', 'telefono', 'Dónde funciona', dondeCard)}
              ${sideDrawer('cajon-ia', 'ia', 'IA del flujo', aiCard(o.conn, o.owner, o.name))}
              ${sideDrawer('cajon-versiones', 'reloj', 'Versiones', versionsCard)}`
          : html`<div class="columnas columnas-editor">
              <div class="editor-principal">${form}</div>
              <aside class="lateral">${dondeCard}${aiCard(o.conn, o.owner, o.name)}${versionsCard}</aside>
            </div>`}
        </div>`,
    });
  };

  app.get('/c/:conn/flujos/:name', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    return editor(req, reply, {
      conn: found.conn,
      owner: found.owner,
      name: found.name,
      base: found.active,
      advanced: query(req, 'modo') === 'avanzado',
      view: query(req, 'modo') === 'lista' ? 'lista' : 'lienzo',
    });
  });

  /**
   * Guarda los datos de la cuenta del flujo si vienen en el formulario y cambiaron (en
   * data/cuentas/<cuenta>/flujos/<flujo>/banco.txt, fuera de git). Devuelve si se guardaron.
   */
  const saveBankField = (req: FastifyRequest, conn: string, owner: FlowOwner, name: string): boolean => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || !('cuenta_pago' in body)) return false;
    const dir = accountDir(dataDir, owner);
    const before = readFlowBank(dir, name);
    const text = field(req.body, 'cuenta_pago').replace(/\r\n?/g, '\n').trim();
    if (text === before) return false;
    saveFlowBank(dir, name, text);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'cuenta_pago_flujo',
      detail: { flujo: name, vacia: !text },
      at: ctx.now(),
    });
    return true;
  };

  /** Guarda una versión ya validada, la activa en los bots y la anota en la auditoría (null si no cambió nada). */
  const commitFlow = (req: FastifyRequest, conn: string, owner: FlowOwner, name: string, base: FlowDefinition, v: Validation) => {
    const row = savePanelFlowVersion(db, owner, name, v.json!, v.hash!, req.user!.id);
    if (!row) return null;
    reloadOwner(owner);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'guardar_flujo',
      detail: { flujo: name, version: row.version, cambios: diffFlows(base, v.definition!).map((d) => d.label) },
      at: ctx.now(),
    });
    return row;
  };

  const review = async (req: FastifyRequest, reply: FastifyReply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, owner, name, active } = found;
    const advanced = field(req.body, 'modo') === 'avanzado';
    const view: EditorView = field(req.body, 'vista') === 'lista' ? 'lista' : 'lienzo';
    const baseRow = getFlowVersion(db, owner, name, Number(field(req.body, 'base'))) ?? active;
    const base = JSON.parse(baseRow.definition_json) as FlowDefinition;

    let raw: unknown;
    let draft: FlowDefinition | undefined;
    let saveNow = false;
    const pre: string[] = [];
    if (advanced) {
      try {
        raw = JSON.parse(field(req.body, 'json'));
      } catch (err) {
        pre.push(`El JSON no es válido: ${(err as Error).message}`);
      }
    } else {
      const sent = field(req.body, 'borrador');
      draft = (sent ? parseDraft(sent) : null) ?? structuredClone(base);
      if (sent && !parseDraft(sent)) pre.push('No se pudo leer el borrador: se volvió a la versión guardada.');
      pre.push(...applyFields(draft, req.body));
      pre.push(...(await applyUploads(draft, uploadsByRequest.get(req) ?? {}, mediaDirOf(conn))));
      const bankSaved = saveBankField(req, conn, owner, name);
      const accion = field(req.body, 'accion');
      saveNow = accion === 'guardar';
      if (accion && accion !== 'revisar' && accion !== 'guardar') {
        if (accion === 'cuenta_pago') {
          return editor(req, reply, { conn, owner, name, base: baseRow, advanced: false, view, draft, problems: pre, bankSaved });
        }
        // «Subir archivo» (cargar:<id>) solo sube: el archivo ya se aplicó arriba.
        if (accion !== 'actualizar' && accion !== 'editar' && !accion.startsWith('cargar:')) {
          const r = applyAction(draft, accion, listMedia(mediaDirOf(conn)));
          if (r.problem) pre.push(r.problem);
        }
        return editor(req, reply, { conn, owner, name, base: baseRow, advanced: false, view, draft, problems: pre });
      }
      dropEmptyCaptions(draft);
      pre.push(...friendlyProblems(draft));
      raw = draft;
    }
    const v = pre.length ? { problems: pre, warnings: [] } : validate(conn, owner, name, raw, base);
    if (v.problems.length > 0 || !v.definition) {
      reply.code(422);
      return editor(req, reply, {
        conn,
        owner,
        name,
        base: baseRow,
        advanced,
        view,
        problems: v.problems,
        ...(advanced ? { jsonText: field(req.body, 'json') } : draft ? { draft } : {}),
      });
    }
    const stale = baseRow.version !== active.version;
    // «Guardar cambios» del editor guiado: se guarda directo, sin pasar por la página de revisión.
    if (saveNow) {
      if (stale) {
        reply.code(409);
        return editor(req, reply, {
          conn,
          owner,
          name,
          base: baseRow,
          advanced: false,
          view,
          problems: [`Mientras editabas se activó otra versión (${active.version}). Descarta los cambios y vuelve a abrir el editor.`],
          ...(draft ? { draft } : {}),
        });
      }
      const row = commitFlow(req, conn, owner, name, base, v);
      const lista = view === 'lista' ? '&modo=lista' : '';
      if (!row) return reply.redirect(`/c/${conn}/flujos/${name}?aviso=sin_cambios${lista}`, 303);
      if (!v.warnings.length) return reply.redirect(`/c/${conn}/flujos/${name}?aviso=flujo_guardado${lista}`, 303);
      return editor(req, reply, {
        conn,
        owner,
        name,
        base: row,
        advanced: false,
        view,
        notice: { kind: 'info', text: `Flujo guardado (versión ${row.version}). Ojo: ${v.warnings.join(' ')}` },
      });
    }
    const diff = diffFlows(base, v.definition);
    const csrf = req.session!.csrf_token;
    return ctx.render(req, reply, {
      title: `Revisar ${flowTitle(name, base)}`,
      current: { id: conn, section: 'flujos' },
      body: html`<div class="encabezado"><h1>Revisar cambios</h1><span class="sutil">${flowTitle(name, base)}</span></div>
        ${stale ? html`<p class="aviso aviso-error">Mientras editabas se activó otra versión (${active.version}). Vuelve a abrir el editor.</p>` : ''}
        ${v.warnings.length ? html`<div class="aviso aviso-info"><ul>${v.warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}
        <section class="tarjeta">
          ${diff.length === 0
            ? html`<p>No hay cambios respecto a la versión ${baseRow.version}.</p>`
            : html`<p>${diff.length} ${diff.length === 1 ? 'cambio' : 'cambios'} respecto a la versión ${baseRow.version}:</p>
              <div class="tabla-scroll"><table class="diferencias">
                <thead><tr><th>Qué</th><th>Antes</th><th>Después</th></tr></thead>
                <tbody>${diff.map(
                  (d) => html`<tr><th scope="row">${d.label}</th>
                    <td class="antes">${d.before ?? html`<em>(no existía)</em>`}</td>
                    <td class="despues">${d.after ?? html`<em>(eliminado)</em>`}</td></tr>`,
                )}</tbody>
              </table></div>`}
          <div class="fila-acciones">
            <form method="post" action="/c/${conn}/flujos/${name}/guardar" class="en-linea">
              ${csrfField(csrf)}
              <input type="hidden" name="base" value="${baseRow.version}">
              <input type="hidden" name="json" value="${v.json!}">
              <button class="primario" ${diff.length === 0 || stale ? 'disabled' : ''}>
                Guardar como versión ${listFlowVersions(db, owner, name)[0]!.version + 1}</button>
            </form>
            ${advanced
              ? html`<a href="/c/${conn}/flujos/${name}?modo=avanzado">Cancelar</a>`
              : html`<form method="post" action="/c/${conn}/flujos/${name}/revisar" class="en-linea">
                  ${csrfField(csrf)}<input type="hidden" name="base" value="${baseRow.version}">
                  <input type="hidden" name="borrador" value="${v.json!}"><input type="hidden" name="vista" value="${view}">
                  <button name="accion" value="editar">Volver a editar</button>
                </form>`}
          </div>
        </section>`,
    });
  };

  // «Revisar» recibe el formulario del editor, que puede traer archivos (multipart). Solo esta ruta los
  // acepta, y solo con sesión iniciada: el archivo se lee después de revisar quién lo envía.
  void app.register(async (scope) => {
    await scope.register(multipart, {
      attachFieldsToBody: true,
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 20, fields: 3000, parts: 3100 },
    });
    scope.addHook('onRequest', async (req, reply) => {
      if (!req.isMultipart()) return;
      loadSession(db, req, ctx.opts.https ?? false, ctx.now());
      if (!req.user) return reply.code(401).send('Inicia sesión');
    });
    scope.addHook('preValidation', async (req) => {
      if (!req.isMultipart() || !req.body) return;
      const flat: Record<string, unknown> = {};
      const files: Record<string, Upload> = {};
      for (const [k, v] of Object.entries(req.body as Record<string, Multipart | Multipart[]>)) {
        for (const part of Array.isArray(v) ? v : [v]) {
          if (part.type === 'file') {
            if (part.filename) files[k] = { filename: part.filename, data: await (part as MultipartFile).toBuffer() };
          } else {
            const value = typeof part.value === 'string' ? part.value : '';
            flat[k] = k in flat ? ([] as unknown[]).concat(flat[k], value) : value;
          }
        }
      }
      req.body = flat;
      uploadsByRequest.set(req, files);
    });
    scope.setErrorHandler((err: { code?: string }, req, reply) => {
      if (err.code === 'FST_REQ_FILE_TOO_LARGE') return errorPage(ctx, req, reply, 413, 'El archivo pesa más de 16 MB.');
      return reply.send(err);
    });
    scope.post('/c/:conn/flujos/:name/revisar', review);
  });

  /** Archivos de media de la cuenta, para la vista previa del editor (solo quien tiene acceso al número). */
  app.get('/c/:conn/media/:file', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const file = (req.params as { file: string }).file;
    const dir = mediaDirOf(conn);
    const full = path.join(dir, file);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file) || !existsSync(full)) {
      return errorPage(ctx, req, reply, 404, 'Ese archivo no existe.');
    }
    const data = readFileSync(full);
    return reply.type(mediaType(file, data)).header('cache-control', 'private, max-age=300').send(data);
  });

  app.post('/c/:conn/flujos/:name/guardar', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, owner, name, active } = found;
    if (Number(field(req.body, 'base')) !== active.version) {
      return errorPage(ctx, req, reply, 409, 'Mientras editabas se activó otra versión del flujo. Vuelve a abrir el editor.');
    }
    let raw: unknown;
    try {
      raw = JSON.parse(field(req.body, 'json'));
    } catch {
      return errorPage(ctx, req, reply, 400, 'El flujo enviado no es válido.');
    }
    const base = JSON.parse(active.definition_json) as FlowDefinition;
    const v = validate(conn, owner, name, raw, base);
    if (v.problems.length > 0 || !v.json || !v.hash) {
      return errorPage(ctx, req, reply, 422, `No se guardó: ${v.problems.join('; ')}`);
    }
    const row = commitFlow(req, conn, owner, name, base, v);
    if (!row) return reply.redirect(`/c/${conn}/flujos/${name}?aviso=sin_cambios`, 303);
    return reply.redirect(`/c/${conn}/flujos/${name}?aviso=flujo_guardado`, 303);
  });

  // Interruptor de la lista y del editor: guarda la versión activa con "enabled" cambiado.
  app.post('/c/:conn/flujos/:name/estado', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, owner, name, active } = found;
    const on = field(req.body, 'encender') === '1';
    const back = field(req.body, 'volver') === 'editor' ? `/c/${conn}/flujos/${name}` : `/c/${conn}/flujos`;
    const base = JSON.parse(active.definition_json) as FlowDefinition;
    const next: FlowDefinition = { ...base };
    if (on) delete next.enabled;
    else next.enabled = false;
    // Encender revisa lo mismo que guardar (archivos, datos y frases que choquen); apagar siempre se puede.
    let checked: Validation;
    if (on) checked = validate(conn, owner, name, next, base);
    else {
      const { flow } = parseFlowDefinition(next);
      checked = flow
        ? { problems: [], warnings: [], definition: flow.definition, json: flow.json, hash: flow.hash }
        : { problems: ['el flujo no es válido'], warnings: [] };
    }
    if (checked.problems.length > 0 || !checked.json) {
      return errorPage(ctx, req, reply, 422, `No se pudo cambiar «${flowTitle(name, base)}»: ${checked.problems.join('; ')}`);
    }
    const row = commitFlow(req, conn, owner, name, base, checked);
    if (!row) return reply.redirect(`${back}?aviso=sin_cambios`, 303);
    return reply.redirect(`${back}?aviso=${on ? 'flujo_encendido' : 'flujo_apagado'}`, 303);
  });

  app.post('/c/:conn/flujos/:name/versiones/:version/activar', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, owner, name, active } = found;
    const target = getFlowVersion(db, owner, name, Number((req.params as { version: string }).version));
    if (!target) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
    const def = JSON.parse(target.definition_json) as FlowDefinition;
    const v = validate(conn, owner, name, def, JSON.parse(active.definition_json) as FlowDefinition);
    if (v.problems.length > 0) {
      return errorPage(ctx, req, reply, 422, `No se puede activar v${target.version}: ${v.problems.join('; ')}`);
    }
    activateFlowVersion(db, owner, name, target.version);
    reloadOwner(owner);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'activar_flujo',
      detail: { flujo: name, version: target.version, antes: active.version },
      at: ctx.now(),
    });
    return reply.redirect(`/c/${conn}/flujos/${name}?aviso=flujo_activado`, 303);
  });

  /** «Dónde funciona»: solo números vigentes de la cuenta; los que pide config.json quedan siempre. */
  app.post('/c/:conn/flujos/:name/donde', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, owner, name, active } = found;
    const sent = fields(req.body, 'numero');
    const allowed = new Set(flowNumbers(db, owner).map((c) => c.id));
    const chosen = [...new Set([...sent.filter((id) => allowed.has(id)), ...lockedTargets(owner, name)])];
    const problems = triggerConflicts(db, owner, name, JSON.parse(active.definition_json) as FlowDefinition, chosen);
    if (problems.length > 0) {
      reply.code(422);
      return editor(req, reply, { conn, owner, name, base: active, advanced: false, problems });
    }
    // Se conservan los números eliminados que ya estaban marcados (no se ven, pero guardan el historial).
    const archived = listFlowTargets(db, owner, name).filter((id) => !allowed.has(id));
    setFlowTargets(db, owner, name, [...chosen, ...archived]);
    reloadOwner(owner);
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'donde_flujo', detail: { flujo: name, numeros: chosen }, at: ctx.now() });
    return reply.redirect(`/c/${conn}/flujos/${name}?aviso=donde_guardado#donde`, 303);
  });

  app.get('/c/:conn/flujos/:name/versiones/:version/json', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { owner, name } = found;
    const row = getFlowVersion(db, owner, name, Number((req.params as { version: string }).version));
    if (!row) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
    return reply
      .type('application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${name}-v${row.version}.json"`)
      .send(`${JSON.stringify(JSON.parse(row.definition_json), null, 2)}\n`);
  });
}
