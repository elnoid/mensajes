import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ReplyPlan } from '../../ai/types.js';
import { effectiveAiContext } from '../../db/repos/ai-contexts.js';
import { type AiStage, isAiStage } from '../../db/repos/ai-settings.js';
import { getConnection } from '../../db/repos/connections.js';
import { activeFlowsForConnection, type FlowOwner, flowOwnerOf, getActiveFlow, listFlowNames } from '../../db/repos/flows.js';
import { getPanelUser } from '../../db/repos/panel-users.js';
import { flowVariables } from '../../flows/loader.js';
import { type FlowDefinition, renderText } from '../../flows/schema.js';
import { contextVariables, estimateReplyCost, fmtUsd } from '../ai-context.js';
import {
  clientMessage,
  decodeLines,
  encodeLines,
  initialState,
  MAX_TEST_LINES,
  MAX_TEST_TEXT,
  TEST_STAGES,
  testHistory,
  testSituation,
  type TestLine,
  type TestState,
} from '../ai-test.js';
import { field, fields, type PanelContext, query } from '../context.js';
import { flowTitle } from '../flow-editor.js';
import { type Html, html, whatsappText } from '../html.js';
import { icon } from '../icons.js';
import { RUN_STATUS } from '../labels.js';
import { csrfField } from '../layout.js';
import { missingKeyText } from './ai-key.js';
import { requireConnection } from './connections.js';

/** Tope de llamadas a la IA desde «Probar la IA» por número cada 24 h (para que una prueba no se dispare). */
export const MAX_TEST_CALLS_PER_DAY = 100;

/**
 * «Probar la IA» (`/c/:conn/ia/probar`): escribes como si fueras una clienta, eliges en qué parte del
 * flujo va y ves qué haría el bot y qué respondería la IA con el prompt real del flujo. No se
 * envía nada por WhatsApp ni se guarda en los chats; el gasto de la IA sí se cuenta.
 */
export function aiTestRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;

  const flowsOf = (owner: FlowOwner) =>
    listFlowNames(db, owner)
      .map((name) => {
        const row = getActiveFlow(db, owner, name);
        return row ? { name, def: JSON.parse(row.definition_json) as FlowDefinition } : null;
      })
      .filter((f) => f !== null);

  /** Variables de la cuenta; si falta alguna (el número no corre), un texto que lo dice en vez de fallar. */
  const renderer = (conn: string) => {
    const setup = ctx.opts.live.setup(conn);
    return (text: string, flowName: string | null = null) => {
      const all = setup ? flowVariables(setup.accountDir, setup.variables, flowName) : {};
      for (const v of contextVariables(text)) all[v] ??= `(dato «${v}» de tu cuenta)`;
      return renderText(text, all);
    };
  };

  const testCallsToday = (conn: string): number =>
    (
      db
        .prepare('SELECT COUNT(*) n FROM ai_calls WHERE connection_id = ? AND contact_id IS NULL AND created_at >= ?')
        .get(conn, new Date(ctx.now().getTime() - 86_400_000).toISOString()) as { n: number }
    ).n;

  /** Por qué no se puede probar (sin clave, sin permiso o tope del día), o null. */
  const blocked = (conn: string, owner: FlowOwner, viewer: number): Html | string | null => {
    if (!ctx.opts.aiTester) return 'Este panel no puede usar la IA.';
    if (owner !== null && getPanelUser(db, owner)?.ai_allowed !== 1) return 'El administrador no le dio permiso a esta cuenta para usar la IA.';
    const noKey = missingKeyText(ctx, viewer, owner);
    if (noKey) return noKey;
    if (testCallsToday(conn) >= MAX_TEST_CALLS_PER_DAY) {
      return `Llegaste a ${MAX_TEST_CALLS_PER_DAY} usos de la IA en pruebas en las últimas 24 horas en este número. Vuelve a probar mañana.`;
    }
    return null;
  };

  /** `donde` = "" (sin flujo) o "flujo|momento". */
  const parseWhere = (raw: string, flows: { name: string; def: FlowDefinition }[]) => {
    const [name, stage] = raw.split('|');
    const flow = flows.find((f) => f.name === name);
    if (!flow || !stage || !(TEST_STAGES as readonly string[]).includes(stage)) return null;
    return { flow, stage: stage as AiStage };
  };

  const page = (
    req: FastifyRequest,
    reply: FastifyReply,
    conn: string,
    state: TestState,
    o: { where: string; message?: string; error?: string } = { where: '' },
  ) => {
    const owner = flowOwnerOf(db, conn);
    const csrf = req.session!.csrf_token;
    const flows = flowsOf(owner);
    const def = state.flow ? (flows.find((f) => f.name === state.flow)?.def ?? null) : null;
    const startDefs = activeFlowsForConnection(db, conn).map((f) => JSON.parse(f.definition_json) as FlowDefinition);
    const render = renderer(conn);
    const situation = testSituation(state, def, startDefs, (d, k) => render(d.texts[k] ?? '', d.name));
    const context = effectiveAiContext(db, owner, state.flow);
    const stop = blocked(conn, owner, req.user!.id);
    const stageName = state.stage === 'sin_flujo' ? 'Sin flujo' : (RUN_STATUS[state.stage] ?? state.stage);

    const notes: Html[] = [];
    if (!state.flow) {
      notes.push(html`Sin flujo la IA no responde: escribe la frase de inicio de un flujo para empezarlo, o elige un flujo a la derecha.`);
    } else if (!context) {
      notes.push(html`Este flujo no tiene prompt: sin él la IA no responde. <a href="/c/${conn}/flujos/${state.flow}/ia#contexto">Escribir el prompt</a>`);
    }

    const bubble = (l: TestLine) =>
      l.kind === 's'
        ? html`<li class="nota-prueba"><span>${l.text}</span></li>`
        : html`<li class="mensaje ${l.kind === 'c' ? 'entrante' : 'saliente'}${l.kind === 'n' ? ' por-ai' : l.kind === 'a' ? ' por-flow' : ''}">
            <div class="burbuja">${whatsappText(l.text)}</div>
            <div class="meta">${l.kind === 'c' ? 'Clienta (tú)' : l.kind === 'n' ? 'IA' : 'Mensaje automático del flujo'}</div></li>`;

    const hidden = html`<input type="hidden" name="flujo" value="${state.flow ?? ''}">
      <input type="hidden" name="momento" value="${state.stage}">
      <input type="hidden" name="donde" value="${o.where}">
      ${state.tags.map((t) => html`<input type="hidden" name="etiqueta" value="${t}">`)}
      ${encodeLines(state.lines).map((l) => html`<input type="hidden" name="linea" value="${l}">`)}`;

    return ctx.render(req, reply, {
      title: 'Probar la IA',
      current: { id: conn, section: 'flujos' },
      body: html`<div class="encabezado"><h1>Probar la IA</h1></div>
        <p>${state.flow
          ? html`<a href="/c/${conn}/flujos/${state.flow}/ia">${icon('volver')} Volver a la IA de «${flowTitle(state.flow, def)}»</a>`
          : html`<a href="/c/${conn}/flujos">${icon('volver')} Volver a los flujos</a>`}</p>
        <p class="sutil">Escribe como si fueras una clienta y mira qué haría el bot y qué respondería la IA con el prompt del flujo. Nada se
          envía por WhatsApp ni queda en los chats. Cada mensaje usa la IA de verdad (cerca de
          ${fmtUsd(estimateReplyCost(context?.row.text.length ?? 0))} por respuesta).</p>
        ${stop ? html`<div class="aviso aviso-error" role="alert">${stop}</div>` : ''}
        ${o.error ? html`<div class="aviso aviso-error" role="alert">${o.error}</div>` : ''}
        <div class="columnas columnas-editor">
          <div>
            <section class="tarjeta" id="conversacion">
              <h2>Conversación de prueba</h2>
              ${state.lines.length === 0
                ? html`<p class="sutil">Todavía no hay mensajes. Escribe el primero abajo, por ejemplo una pregunta que no esté en el
                    flujo.</p>`
                : html`<div class="desplazable"><ol class="mensajes">${state.lines.map(bubble)}</ol></div>`}
              <form method="post" action="/c/${conn}/ia/probar" class="formulario chat-prueba">
                ${csrfField(csrf)}${hidden}
                <label>Mensaje de la clienta
                  <textarea name="mensaje" rows="3" maxlength="${MAX_TEST_TEXT}" required ${stop ? 'disabled' : ''}
                    placeholder="Por ejemplo: ¿hacen envíos a regiones?">${o.message ?? ''}</textarea></label>
                <div class="acciones-fila">
                  <button class="primario" ${stop ? 'disabled' : ''}>Enviar como clienta</button>
                  <a href="/c/${conn}/ia/probar?donde=${encodeURIComponent(o.where)}">Empezar de nuevo</a>
                </div>
              </form>
            </section>
          </div>
          <aside class="lateral">
            <section class="tarjeta" id="donde">
              <h2>Dónde va la clienta</h2>
              <form method="get" action="/c/${conn}/ia/probar" class="formulario">
                <label>Empieza la prueba
                  <select name="donde">
                    <option value="" ${o.where === '' ? 'selected' : ''}>Sin flujo (primer mensaje)</option>
                    ${flows.map(
                      (f) => html`<optgroup label="${flowTitle(f.name, f.def)}">${TEST_STAGES.map((s) => {
                        const v = `${f.name}|${s}`;
                        return html`<option value="${v}" ${o.where === v ? 'selected' : ''}>${RUN_STATUS[s] ?? s}</option>`;
                      })}</optgroup>`,
                    )}
                  </select></label>
                <p class="ayuda">La conversación parte con los mensajes que el flujo ya le habría enviado en ese momento.</p>
                <button>Empezar</button>
              </form>
            </section>
            <section class="tarjeta" id="que-sabe">
              <h2>Qué recibe la IA</h2>
              <dl class="datos">
                <dt>Momento</dt><dd>${state.flow ? html`${state.flow} · ${stageName}` : stageName}</dd>
                <dt>Prompt</dt><dd>${context ? `De «${context.row.flow_name}», versión ${context.row.version}` : 'Ninguno'}</dd>
                <dt>Situación</dt><dd>${situation}</dd>
              </dl>
              ${notes.length ? html`<div class="aviso aviso-info"><ul>${notes.map((n) => html`<li>${n}</li>`)}</ul></div>` : ''}
              <p class="ayuda">Si la respuesta no te gusta, ajusta el prompt del flujo y vuelve a probar: la IA usa siempre la versión activa.</p>
            </section>
          </aside>
        </div>`,
    });
  };

  app.get('/c/:conn/ia/probar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const render = renderer(conn);
    const where = parseWhere(query(req, 'donde'), flowsOf(owner));
    const state = initialState(where?.flow ?? null, where?.stage ?? 'sin_flujo', (d, k) => render(d.texts[k] ?? '', d.name));
    return page(req, reply, conn, state, { where: where ? `${where.flow.name}|${where.stage}` : '' });
  });

  app.post('/c/:conn/ia/probar', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const owner = flowOwnerOf(db, conn);
    const flows = flowsOf(owner);
    const body = req.body;
    const flowName = field(body, 'flujo');
    const flow = flows.find((f) => f.name === flowName) ?? null;
    const rawStage = field(body, 'momento');
    const stage: AiStage = flow && isAiStage(rawStage) && rawStage !== 'sin_flujo' ? rawStage : 'sin_flujo';
    const where = field(body, 'donde');
    let state: TestState = {
      flow: flow?.name ?? null,
      stage: flow ? stage : 'sin_flujo',
      tags: fields(body, 'etiqueta').slice(0, 10),
      lines: decodeLines(fields(body, 'linea')),
    };
    const text = field(body, 'mensaje').replace(/\r\n?/g, '\n').trim().slice(0, MAX_TEST_TEXT);
    if (!text) return page(req, reply.code(422), conn, state, { where, error: 'Escribe el mensaje de la clienta.' });
    const stop = blocked(conn, owner, req.user!.id);
    if (stop) return page(req, reply.code(403), conn, state, { where, message: text });

    const render = renderer(conn);
    const renderKey = (d: FlowDefinition, k: string) => render(d.texts[k] ?? '', d.name);
    const now = ctx.now();
    const timeZone = getConnection(db, conn)?.timezone ?? 'America/Santiago';
    const tester = ctx.opts.aiTester!;
    const startFlows = activeFlowsForConnection(db, conn).map((f) => ({ name: f.name, def: JSON.parse(f.definition_json) as FlowDefinition }));
    const turn = await clientMessage({
      state,
      text,
      startFlows,
      def: flow?.def ?? null,
      render: renderKey,
      aiAnswers: (name) => Boolean(effectiveAiContext(db, owner, name)),
      ai: tester,
      ids: { connectionId: conn, now, timeZone },
    });
    state = turn.state;
    const note = (t: string) => state.lines.push({ kind: 's', text: t });

    if (turn.askAi) {
      const def = state.flow ? (flows.find((f) => f.name === state.flow)?.def ?? null) : null;
      const context = effectiveAiContext(db, owner, state.flow);
      // Contestó en medio del flujo: como en el bot real, la IA decide primero si calla, responde al final o lo detiene.
      const rest = turn.rest;
      let plan: ReplyPlan = 'al_final';
      if (rest && context) {
        const upcoming = rest.lines.map((l) => l.text);
        plan = (await tester.replies.plan({ connectionId: conn, contactId: null, history: testHistory(state, now), upcoming })) ?? 'al_final';
      }
      const continueFlow = () => {
        if (!rest) return;
        state.lines.push(...rest.lines);
        state.stage = rest.stage;
      };
      if (rest) {
        if (plan === 'ahora') note('La IA detiene el flujo para responderle ahora; después sigue.');
        else {
          note(
            plan === 'flujo'
              ? 'Contestó la pregunta: el flujo sigue. La IA no escribe: lo que falta del flujo ya lo responde, o no hace falta contestar.'
              : 'Contestó la pregunta: el flujo sigue con sus mensajes y la IA revisa al final si queda algo que responder.',
          );
          continueFlow();
        }
      }
      if (!context) {
        note(
          state.flow
            ? 'Este flujo no tiene prompt: el bot no contestaría.'
            : 'La clienta no va en ningún flujo: la IA no contesta (solo la frase de inicio empieza un flujo).',
        );
      } else if (plan !== 'flujo') {
        const history = testHistory(state, now);
        const result = await tester.replies.write({
          connectionId: conn,
          contactId: null,
          prompt: render(context.row.text, state.flow),
          contactName: 'Clienta de prueba',
          situation: testSituation(state, def, startFlows.map((f) => f.def), (d, k) => renderKey(d, k), plan === 'ahora'),
          history,
          ...(rest && plan === 'ahora' ? { upcoming: rest.lines.map((l) => l.text) } : {}),
          now,
          timeZone,
        });
        if (!result) note('La IA no respondió (error de la API: revisa la clave o el saldo). El bot te avisaría en tu chat «Yo».');
        else {
          if (result.respond) {
            const quoted = history.find((l) => l.id === result.replyTo && l.from === 'clienta');
            if (quoted && quoted !== history.at(-1)) note(`Responde citando «${quoted.text.slice(0, 80)}».`);
            state.lines.push({ kind: 'n', text: result.reply });
          } else note('La IA decidió no responder a este mensaje.');
          if (result.needsHuman) note(`Te avisaría en tu chat «Yo» para que respondas tú${result.humanReason ? `: ${result.humanReason}` : ''}.`);
        }
      }
      if (plan === 'ahora') continueFlow();
    }
    state.lines = state.lines.slice(-MAX_TEST_LINES);
    return page(req, reply, conn, state, { where });
  });
}

