import type { ReplyPlan } from '../ai/types.js';
import { effectiveAiContext } from '../db/repos/ai-contexts.js';
import { getConnection } from '../db/repos/connections.js';
import { activeFlowsForConnection, type FlowOwner, flowOwnerOf, getActiveFlow, listFlowNames } from '../db/repos/flows.js';
import { flowVariables } from '../flows/loader.js';
import { type FlowDefinition, renderText } from '../flows/schema.js';
import { contextVariables } from './ai-context.js';
import { type AiTester, clientMessage, MAX_TEST_LINES, testHistory, testSituation, type TestState } from './ai-test.js';
import type { PanelOptions } from './types.js';

/** Tope de llamadas a la IA desde «Probar la IA» por número cada 24 h (para que una prueba no se dispare). */
export const MAX_TEST_CALLS_PER_DAY = 100;

export type NamedFlow = { name: string; def: FlowDefinition };
export type TextRenderer = (text: string, flowName?: string | null) => string;

/** Flujos de la cuenta, en su versión activa. */
export function accountFlows(opts: PanelOptions, owner: FlowOwner): NamedFlow[] {
  return listFlowNames(opts.db, owner).flatMap((name) => {
    const row = getActiveFlow(opts.db, owner, name);
    return row ? [{ name, def: JSON.parse(row.definition_json) as FlowDefinition }] : [];
  });
}

/** Variables de la cuenta; si falta alguna (el número no corre), un texto que lo dice en vez de fallar. */
export function testRenderer(opts: PanelOptions, conn: string): TextRenderer {
  const setup = opts.live.setup(conn);
  return (text, flowName = null) => {
    const all = setup ? { ...flowVariables(setup.accountDir, setup.variables, flowName) } : {};
    for (const v of contextVariables(text)) all[v] ??= `(dato «${v}» de tu cuenta)`;
    return renderText(text, all);
  };
}

/** Como testRenderer, pero sin los datos de la cuenta: solo dice dónde irían. */
export const hiddenDataRenderer: TextRenderer = (text) =>
  renderText(text, Object.fromEntries(contextVariables(text).map((v) => [v, `(aquí van tus datos de «${v}»)`])));

export function testCallsToday(opts: PanelOptions, conn: string, now: Date): number {
  return (
    opts.db
      .prepare('SELECT COUNT(*) n FROM ai_calls WHERE connection_id = ? AND contact_id IS NULL AND created_at >= ?')
      .get(conn, new Date(now.getTime() - 86_400_000).toISOString()) as { n: number }
  ).n;
}

/** Un mensaje de la clienta de prueba: lo que haría el bot y, si corresponde, lo que respondería la IA. */
export async function runTestTurn(
  opts: PanelOptions,
  tester: AiTester,
  o: { conn: string; state: TestState; text: string; now: Date; render: TextRenderer },
): Promise<TestState> {
  const { db } = opts;
  const { conn, now, render } = o;
  const owner = flowOwnerOf(db, conn);
  const flows = accountFlows(opts, owner);
  const defOf = (name: string | null) => flows.find((f) => f.name === name)?.def ?? null;
  const renderKey = (d: FlowDefinition, k: string) => render(d.texts[k] ?? '', d.name);
  const timeZone = getConnection(db, conn)?.timezone ?? 'America/Santiago';
  const startFlows = activeFlowsForConnection(db, conn).map((f) => ({ name: f.name, def: JSON.parse(f.definition_json) as FlowDefinition }));
  const { state, askAi, rest } = await clientMessage({
    state: o.state,
    text: o.text,
    startFlows,
    def: defOf(o.state.flow),
    render: renderKey,
    aiAnswers: (name) => Boolean(effectiveAiContext(db, owner, name)),
    ai: tester,
    ids: { connectionId: conn, now, timeZone },
  });
  const note = (t: string) => state.lines.push({ kind: 's', text: t });

  if (askAi) {
    const context = effectiveAiContext(db, owner, state.flow);
    // Contestó en medio del flujo: como en el bot real, la IA decide primero si calla, responde al final o lo detiene.
    const upcoming = rest?.lines.map((l) => l.text) ?? [];
    let plan: ReplyPlan = 'al_final';
    if (rest && context) {
      plan = (await tester.replies.plan({ connectionId: conn, contactId: null, history: testHistory(state, now), upcoming })) ?? 'al_final';
    }
    const continueFlow = () => {
      if (!rest) return;
      state.lines.push(...rest.lines);
      state.stage = rest.stage;
    };
    if (rest && plan === 'ahora') note('La IA detiene el flujo para responderle ahora; después sigue.');
    else if (rest) {
      note(
        plan === 'flujo'
          ? 'Contestó la pregunta: el flujo sigue. La IA no escribe: lo que falta del flujo ya lo responde, o no hace falta contestar.'
          : 'Contestó la pregunta: el flujo sigue con sus mensajes y la IA revisa al final si queda algo que responder.',
      );
      continueFlow();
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
        situation: testSituation(state, defOf(state.flow), startFlows.map((f) => f.def), renderKey, plan === 'ahora'),
        history,
        ...(plan === 'ahora' ? { upcoming } : {}),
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
  return state;
}
