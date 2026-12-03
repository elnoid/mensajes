import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  activateFlowVersion,
  type FlowRow,
  getActiveFlow,
  getFlowVersion,
  listFlowNames,
  listFlowVersions,
  savePanelFlowVersion,
} from '../../db/repos/flows.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { getPanelUser } from '../../db/repos/panel-users.js';
import { checkFlowResources, connectionConfigDir, parseFlowDefinition } from '../../flows/loader.js';
import type { FlowDefinition } from '../../flows/schema.js';
import { field, type PanelContext, query } from '../context.js';
import { applyGuidedForm, diffFlows, flowWarnings, numberFields, textFields } from '../flow-editor.js';
import { fmtDateTime, type Html, html } from '../html.js';
import { csrfField } from '../layout.js';
import { errorPage } from '../server.js';
import { requireConnection } from './connections.js';

type Validation = { problems: string[]; warnings: string[]; definition?: FlowDefinition; json?: string; hash?: string };

export function flowRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  const flowFor = (req: FastifyRequest, reply: FastifyReply): { conn: string; name: string; active: FlowRow } | null => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return null;
    const name = (req.params as { name: string }).name;
    const active = /^[a-z0-9_]+$/.test(name) ? getActiveFlow(db, conn, name) : undefined;
    if (!active) {
      void errorPage(ctx, req, reply, 404, 'Este flujo no existe en esta conexión.');
      return null;
    }
    return { conn, name, active };
  };

  /** Valida igual que al arrancar: esquema, nombre, archivos de media y variables de la conexión. */
  const validate = (conn: string, name: string, raw: unknown, base: FlowDefinition): Validation => {
    const { flow, issues } = parseFlowDefinition(raw);
    if (!flow) return { problems: issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)), warnings: [] };
    const problems: string[] = [];
    const warnings = flowWarnings(base, flow.definition);
    if (flow.definition.name !== name) problems.push(`el "name" debe seguir siendo "${name}"`);
    const setup = ctx.opts.live.setup(conn);
    if (setup?.configured) {
      problems.push(
        ...checkFlowResources(flow.definition, {
          variables: setup.variables,
          mediaDir: setup.mediaDir,
          configDir: connectionConfigDir(ctx.opts.dataDir ?? 'data', conn),
        }),
      );
    } else {
      warnings.push('Esta conexión no está corriendo: no se pudo revisar que existan los archivos y variables.');
    }
    return { problems, warnings, definition: flow.definition, json: flow.json, hash: flow.hash };
  };

  const authorName = (row: FlowRow): string =>
    row.source === 'panel' ? `panel (${row.created_by ? (getPanelUser(db, row.created_by)?.username ?? '?') : '?'})` : 'archivo';

  app.get('/c/:conn/flujos', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const names = listFlowNames(db, conn);
    return ctx.render(req, reply, {
      title: 'Flujos',
      current: { id: conn, section: 'flujos' },
      body: html`<h1>Flujos</h1>
        ${names.length === 0
          ? html`<p class="tarjeta vacio">Esta conexión no tiene flujos. Se cargan al arrancar el bot con su
              <code>config.json</code>.</p>`
          : html`<ul class="tarjetas-lista">${names.map((n) => {
              const a = getActiveFlow(db, conn, n);
              const def = a ? (JSON.parse(a.definition_json) as FlowDefinition) : null;
              return html`<li class="tarjeta"><a href="/c/${conn}/flujos/${n}"><h2>${n}</h2></a>
                <p>${def?.description ?? ''}</p>
                <p class="sutil">Versión activa: v${a?.version ?? '?'} (${a ? authorName(a) : ''}, ${fmtDateTime(a?.created_at)}) ·
                  disparadores: ${def?.triggers.join(', ') ?? ''}</p></li>`;
            })}</ul>`}`,
    });
  });

  const editor = (
    req: FastifyRequest,
    reply: FastifyReply,
    o: { conn: string; name: string; active: FlowRow; advanced: boolean; problems?: string[]; jsonText?: string; body?: unknown },
  ) => {
    const csrf = req.session!.csrf_token;
    const def = JSON.parse(o.active.definition_json) as FlowDefinition;
    const val = (key: string, fallback: string) => (o.body ? field(o.body, key) : fallback);
    const versions = listFlowVersions(db, o.conn, o.name);
    const form: Html = o.advanced
      ? html`<form method="post" action="/c/${o.conn}/flujos/${o.name}/revisar" class="formulario editor">
          ${csrfField(csrf)}<input type="hidden" name="base" value="${o.active.version}"><input type="hidden" name="modo" value="avanzado">
          <p class="ayuda">Modo avanzado: el flujo completo en JSON (mismo formato que <code>flows/${o.name}.json</code>).
            Sirve para agregar o quitar pasos. Se valida antes de guardar.</p>
          <label>JSON <textarea name="json" rows="30" spellcheck="false" class="codigo">${o.jsonText ?? JSON.stringify(def, null, 2)}</textarea></label>
          <button class="primario">Revisar cambios</button>
        </form>`
      : html`<form method="post" action="/c/${o.conn}/flujos/${o.name}/revisar" class="formulario editor">
          ${csrfField(csrf)}<input type="hidden" name="base" value="${o.active.version}">
          <fieldset><legend>Disparadores</legend>
            <label>Un disparador por línea. El flujo empieza si el mensaje lo contiene (sin importar mayúsculas ni tildes).
              <textarea name="disparadores" rows="3">${val('disparadores', def.triggers.join('\n'))}</textarea></label>
          </fieldset>
          <fieldset><legend>Textos</legend>
            <p class="ayuda">Puedes usar <code>*negrita*</code> y <code>_cursiva_</code> como en WhatsApp. Las variables entre
              llaves (como <code>{{banco}}</code>) se reemplazan al enviar: no las borres sin querer.</p>
            ${textFields(def).map(
              (t) => html`<label><span class="campo-titulo">${t.key}</span> <small>${t.usedBy.join(' · ')}</small>
                <textarea name="texto:${t.key}" rows="${Math.min(14, Math.max(2, t.value.split('\n').length + 1))}">${val(`texto:${t.key}`, t.value)}</textarea></label>`,
            )}
          </fieldset>
          <fieldset><legend>Pausas y esperas</legend>
            <div class="numeros">
            ${numberFields(def).map(
              (n) => html`<label>${n.label} <span class="sutil">(${n.unit}; ahora ${n.hint})</span>
                <input name="numero:${n.id}" inputmode="decimal" value="${val(`numero:${n.id}`, String(n.value))}" required></label>`,
            )}
            </div>
          </fieldset>
          <button class="primario">Revisar cambios</button>
        </form>`;
    return ctx.render(req, reply, {
      title: `Flujo ${o.name}`,
      current: { id: o.conn, section: 'flujos' },
      body: html`<p><a href="/c/${o.conn}/flujos">← Flujos</a></p>
        <h1>Flujo «${o.name}» <span class="sutil">editando la versión activa v${o.active.version}</span></h1>
        <p class="pestanas-chicas">
          <a href="/c/${o.conn}/flujos/${o.name}" class="${o.advanced ? '' : 'activa'}">Textos y tiempos</a>
          <a href="/c/${o.conn}/flujos/${o.name}?modo=avanzado" class="${o.advanced ? 'activa' : ''}">Avanzado (JSON)</a>
        </p>
        ${o.problems?.length
          ? html`<div class="aviso aviso-error" role="alert"><strong>No se guardó: corrige esto primero.</strong>
              <ul>${o.problems.map((p) => html`<li>${p}</li>`)}</ul></div>`
          : ''}
        <div class="columnas columnas-editor">
          <section class="tarjeta">${form}</section>
          <aside class="tarjeta lateral">
            <h2>Versiones</h2>
            <p class="ayuda">Las clientas que ya empezaron siguen con su versión; las nuevas reciben la activa.</p>
            <ul class="historial">
              ${versions.map(
                (v) => html`<li>
                  <strong>v${v.version}</strong> ${v.active ? html`<span class="etiqueta etiqueta-flujo">activa</span>` : ''}
                  <span class="sutil">${authorName(v)} · ${fmtDateTime(v.created_at)}</span>
                  <a href="/c/${o.conn}/flujos/${o.name}/versiones/${v.version}/json" download>descargar</a>
                  ${v.active
                    ? ''
                    : html`<form method="post" action="/c/${o.conn}/flujos/${o.name}/versiones/${v.version}/activar" class="en-linea"
                        hx-confirm="¿Activar la versión v${v.version}? Las clientas nuevas recibirán esa versión.">
                        ${csrfField(csrf)}<button class="enlace">activar</button></form>`}
                </li>`,
              )}
            </ul>
          </aside>
        </div>`,
    });
  };

  app.get('/c/:conn/flujos/:name', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    return editor(req, reply, { ...found, advanced: query(req, 'modo') === 'avanzado' });
  });

  app.post('/c/:conn/flujos/:name/revisar', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, name, active } = found;
    const advanced = field(req.body, 'modo') === 'avanzado';
    const baseVersion = Number(field(req.body, 'base'));
    const baseRow = getFlowVersion(db, conn, name, baseVersion) ?? active;
    const base = JSON.parse(baseRow.definition_json) as FlowDefinition;

    let raw: unknown;
    const pre: string[] = [];
    if (advanced) {
      try {
        raw = JSON.parse(field(req.body, 'json'));
      } catch (err) {
        pre.push(`El JSON no es válido: ${(err as Error).message}`);
      }
    } else {
      const applied = applyGuidedForm(base, req.body);
      raw = applied.raw;
      pre.push(...applied.problems);
    }
    const v = pre.length ? { problems: pre, warnings: [] } : validate(conn, name, raw, base);
    if (v.problems.length > 0 || !v.definition) {
      reply.code(422);
      return editor(req, reply, {
        conn,
        name,
        active: baseRow,
        advanced,
        problems: v.problems,
        ...(advanced ? { jsonText: field(req.body, 'json') } : { body: req.body }),
      });
    }
    const diff = diffFlows(base, v.definition);
    const csrf = req.session!.csrf_token;
    return ctx.render(req, reply, {
      title: `Revisar ${name}`,
      current: { id: conn, section: 'flujos' },
      body: html`<h1>Revisar cambios en «${name}»</h1>
        ${baseRow.version !== active.version
          ? html`<p class="aviso aviso-error">Mientras editabas se activó otra versión (v${active.version}). Vuelve a abrir el editor.</p>`
          : ''}
        ${v.warnings.length ? html`<div class="aviso aviso-info"><ul>${v.warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}
        <section class="tarjeta">
          ${diff.length === 0
            ? html`<p>No hay cambios respecto a la versión v${baseRow.version}.</p>`
            : html`<p>${diff.length} ${diff.length === 1 ? 'cambio' : 'cambios'} respecto a v${baseRow.version}:</p>
              <div class="tabla-scroll"><table class="diferencias">
                <thead><tr><th>Campo</th><th>Antes</th><th>Después</th></tr></thead>
                <tbody>${diff.map(
                  (d) => html`<tr><th scope="row">${d.label}</th>
                    <td class="antes">${d.before ?? html`<em>(no existía)</em>`}</td>
                    <td class="despues">${d.after ?? html`<em>(eliminado)</em>`}</td></tr>`,
                )}</tbody>
              </table></div>`}
          <form method="post" action="/c/${conn}/flujos/${name}/guardar" class="fila-acciones">
            ${csrfField(csrf)}
            <input type="hidden" name="base" value="${baseRow.version}">
            <input type="hidden" name="json" value="${v.json!}">
            <button class="primario" ${diff.length === 0 || baseRow.version !== active.version ? 'disabled' : ''}>
              Guardar como versión v${listFlowVersions(db, conn, name)[0]!.version + 1}</button>
            <a href="/c/${conn}/flujos/${name}${advanced ? '?modo=avanzado' : ''}">Cancelar</a>
          </form>
        </section>`,
    });
  });

  app.post('/c/:conn/flujos/:name/guardar', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, name, active } = found;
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
    const v = validate(conn, name, raw, base);
    if (v.problems.length > 0 || !v.json || !v.hash) {
      return errorPage(ctx, req, reply, 422, `No se guardó: ${v.problems.join('; ')}`);
    }
    const row = savePanelFlowVersion(db, conn, name, v.json, v.hash, req.user!.id);
    if (!row) return reply.redirect(`/c/${conn}/flujos/${name}?aviso=sin_cambios`, 303);
    ctx.opts.live.reloadFlows(conn);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'guardar_flujo',
      detail: { flujo: name, version: row.version, cambios: diffFlows(base, v.definition!).map((d) => d.label) },
      at: ctx.now(),
    });
    return reply.redirect(`/c/${conn}/flujos/${name}?aviso=flujo_guardado`, 303);
  });

  app.post('/c/:conn/flujos/:name/versiones/:version/activar', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, name, active } = found;
    const target = getFlowVersion(db, conn, name, Number((req.params as { version: string }).version));
    if (!target) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
    const def = JSON.parse(target.definition_json) as FlowDefinition;
    const v = validate(conn, name, def, JSON.parse(active.definition_json) as FlowDefinition);
    if (v.problems.length > 0) {
      return errorPage(ctx, req, reply, 422, `No se puede activar v${target.version}: ${v.problems.join('; ')}`);
    }
    activateFlowVersion(db, conn, name, target.version);
    ctx.opts.live.reloadFlows(conn);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'activar_flujo',
      detail: { flujo: name, version: target.version, antes: active.version },
      at: ctx.now(),
    });
    return reply.redirect(`/c/${conn}/flujos/${name}?aviso=flujo_activado`, 303);
  });

  app.get('/c/:conn/flujos/:name/versiones/:version/json', (req, reply) => {
    const found = flowFor(req, reply);
    if (!found) return reply;
    const { conn, name } = found;
    const row = getFlowVersion(db, conn, name, Number((req.params as { version: string }).version));
    if (!row) return errorPage(ctx, req, reply, 404, 'Esa versión no existe.');
    return reply
      .type('application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${name}-v${row.version}.json"`)
      .send(`${JSON.stringify(JSON.parse(row.definition_json), null, 2)}\n`);
  });
}
