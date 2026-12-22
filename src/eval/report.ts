import { csvCell } from '../panel/routes/export.js';
import { fmtDateTime, type Html, html, whatsappText } from '../panel/html.js';
import type { Line, Stage, Turn, Verdict } from './compare.js';

/**
 * Informe de la comparación: una página HTML para leer cada conversación con las dos respuestas lado a
 * lado (lo que respondió el negocio y lo que haría este bot) y un CSV para Excel con una columna
 * libre para anotar cuál es mejor.
 */
export type Result = { turn: Turn; verdict: Verdict | null };

const STAGE: Record<Stage, string> = {
  sin_flujo: 'Sin flujo',
  waiting_reply: 'Esperando su respuesta',
  waiting_payment: 'Esperando aporte',
  asking_when: 'Preguntando cuándo paga',
  paid: 'Pagado',
  lost: 'No le interesa',
  completed: 'Terminado',
};

const INTENT: Record<string, string> = { ya_pague: 'dice que ya pagó', pago_mas_tarde: 'pagará más adelante', no_me_interesa: 'no le interesa' };

/** Qué haría este bot, en una línea (para el CSV y los resúmenes). */
export function verdictText(v: Verdict | null): string {
  if (!v) return '(no se evaluó: se alcanzó el límite)';
  switch (v.kind) {
    case 'salida':
      return 'Termina el flujo (palabra de salida)';
    case 'inicia_flujo':
      return `Inicia el flujo «${v.flow}» (la IA no responde este mensaje).`;
    case 'intencion':
      return `Entiende que ${INTENT[v.intent]} y sigue el flujo${v.reply ? `: «${v.reply}»` : ''}.`;
    case 'fecha':
      return v.cuando ? `Agenda el recordatorio para ${v.cuando}.` : 'No entiende una fecha: se lo recuerda mañana.';
    case 'comprobante':
      return 'Lee el comprobante (no se puede probar sin la imagen).';
    case 'momento_apagado':
      return 'No responde: la IA está apagada en este momento del flujo.';
    case 'sin_contexto':
      return 'No responde: la clienta no va en un flujo, o el flujo no tiene prompt.';
    case 'ia_error':
      return 'La IA no respondió (error de la API).';
    case 'ia':
      return `${v.respond ? v.reply : '(La IA decide no responder)'}${v.needsHuman ? ` [avisa al chat «Yo»: ${v.humanReason ?? 'sin motivo'}]` : ''}`;
  }
}

const personal = (lines: Line[]) => lines.filter((l) => !l.auto);

export function summarize(results: Result[]) {
  const ai = results.map((r) => r.verdict).filter((v): v is Extract<Verdict, { kind: 'ia' }> => v?.kind === 'ia');
  return {
    chats: new Set(results.map((r) => r.turn.chat)).size,
    turns: results.length,
    evaluated: results.filter((r) => r.verdict).length,
    aiCalls: ai.length,
    aiResponds: ai.filter((v) => v.respond).length,
    aiSilent: ai.filter((v) => !v.respond).length,
    aiHuman: ai.filter((v) => v.needsHuman).length,
    flowHandled: results.filter((r) => r.verdict && ['inicia_flujo', 'salida', 'intencion', 'fecha', 'comprobante'].includes(r.verdict.kind)).length,
    /** El negocio respondió a mano y la IA no habría respondido. */
    missed: results.filter((r) => r.verdict?.kind === 'ia' && !r.verdict.respond && personal(r.turn.actual).length > 0).length,
    /** Nadie respondió y la IA sí lo habría hecho. */
    extra: results.filter((r) => r.verdict?.kind === 'ia' && r.verdict.respond && personal(r.turn.actual).length === 0).length,
  };
}

export function reportCsv(results: Result[]): string {
  const header = ['chat', 'fecha', 'momento', 'mensaje de la clienta', 'respondió el negocio', 'respondería este bot', 'avisa a una persona', 'situación', 'prompt', 'mejor (anota: negocio / bot / igual)', 'nota'];
  const rows = results.map(({ turn, verdict }) => [
    turn.chat,
    fmtDateTime(turn.client.at(-1)!.at),
    `${turn.flow ? `${turn.flow} · ` : ''}${STAGE[turn.stage]}`,
    turn.client.map((l) => l.text).join('\n'),
    turn.actual.map((l) => `${l.auto ? '(automático) ' : ''}${l.text}`).join('\n') || '(sin respuesta)',
    verdictText(verdict),
    verdict?.kind === 'ia' && verdict.needsHuman ? 'sí' : '',
    verdict?.kind === 'ia' || verdict?.kind === 'ia_error' ? verdict.situation : '',
    verdict?.kind === 'ia' ? verdict.context : '',
    '',
    '',
  ]);
  return `\ufeff${[header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

const STYLE = `
:root { color-scheme: light dark; --fondo:#f4f3f8; --tarjeta:#fff; --texto:#22202e; --sutil:#6b6880; --borde:#e2e0ea;
  --entrante:#fff; --saliente:#e7e3fb; --ia:#dff1e6; --auto:#efedf5; --alerta:#b4232c; --acento:#5b3fd6; }
@media (prefers-color-scheme: dark) { :root { --fondo:#17161d; --tarjeta:#221f2b; --texto:#ecebf2; --sutil:#a19eb3; --borde:#363244;
  --entrante:#2a2735; --saliente:#3a3160; --ia:#1f3a2b; --auto:#2b2836; --alerta:#ff7b84; --acento:#a996ff; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 16px; background: var(--fondo); color: var(--texto); font: 15px/1.45 system-ui, sans-serif; }
main { max-width: 1100px; margin: 0 auto; }
h1 { font-size: 1.4rem; margin: 0 0 .3rem; } h2 { font-size: 1.05rem; margin: 0 0 .8rem; }
.sutil { color: var(--sutil); font-size: .88rem; }
.tarjeta { background: var(--tarjeta); border: 1px solid var(--borde); border-radius: 14px; padding: 1rem; margin: 1rem 0; }
.cifras { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: .6rem; margin: 0; }
.cifras div { border: 1px solid var(--borde); border-radius: 10px; padding: .6rem .8rem; }
.cifras dt { font-size: .8rem; color: var(--sutil); } .cifras dd { margin: 0; font-size: 1.3rem; font-weight: 700; }
.punto { border-top: 1px solid var(--borde); padding: .9rem 0; } .punto:first-of-type { border-top: 0; }
.cabeza { font-size: .8rem; color: var(--sutil); margin-bottom: .4rem; }
.burbuja { display: block; width: fit-content; max-width: 100%; padding: .45rem .7rem; border-radius: 12px; margin: .25rem 0;
  white-space: pre-wrap; overflow-wrap: anywhere; border: 1px solid var(--borde); background: var(--entrante); }
.auto { background: var(--auto); border-style: dashed; } .personal { background: var(--saliente); border-color: transparent; }
.bot { background: var(--ia); border-color: transparent; }
.lados { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin-top: .5rem; }
.lados h3 { font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; color: var(--sutil); margin: 0 0 .2rem; }
.leyenda .burbuja { display: inline-block; margin: .2rem .1rem; }
.aviso { color: var(--alerta); font-size: .85rem; } .nota { font-size: .85rem; color: var(--sutil); }
details summary { cursor: pointer; color: var(--acento); font-size: .85rem; }
@media (max-width: 700px) { .lados { grid-template-columns: 1fr; } }
`;

function bubble(l: Line, cls = ''): Html {
  return html`<span class="burbuja ${l.from === 'negocio' ? (l.auto ? 'auto' : 'personal') : ''} ${cls}">${whatsappText(l.text)}</span>`;
}

function verdictHtml(v: Verdict | null): Html {
  if (v?.kind !== 'ia') return html`<p class="nota">${verdictText(v)}</p>`;
  return html`${v.respond ? html`<span class="burbuja bot">${whatsappText(v.reply)}</span>` : html`<p class="nota">La IA decide no responder.</p>`}
    ${v.needsHuman ? html`<p class="aviso">Avisa en tu chat «Yo»: ${v.humanReason ?? 'sin motivo'}</p>` : ''}
    <details><summary>Qué recibió la IA</summary><p class="nota">Prompt: ${v.context}<br>Situación: ${v.situation}</p></details>`;
}

export function reportHtml(results: Result[], meta: { title: string; generatedAt: Date; costUsd: number; notes: string[] }): string {
  const s = summarize(results);
  const byChat = new Map<string, Result[]>();
  for (const r of results) byChat.set(r.turn.chat, [...(byChat.get(r.turn.chat) ?? []), r]);
  const usd = `US$ ${meta.costUsd.toFixed(4).replace('.', ',')}`;
  const body = html`<main>
    <h1>${meta.title}</h1>
    <p class="sutil">Generado el ${fmtDateTime(meta.generatedAt)} · ${s.chats} chats · costo de la IA ${usd}</p>
    ${meta.notes.map((n) => html`<p class="aviso">${n}</p>`)}
    <section class="tarjeta">
      <h2>Resumen</h2>
      <dl class="cifras">
        <div><dt>Puntos evaluados</dt><dd>${s.evaluated} de ${s.turns}</dd></div>
        <div><dt>Los maneja el flujo</dt><dd>${s.flowHandled}</dd></div>
        <div><dt>La IA responde</dt><dd>${s.aiResponds}</dd></div>
        <div><dt>La IA no responde</dt><dd>${s.aiSilent}</dd></div>
        <div><dt>Avisa a una persona</dt><dd>${s.aiHuman}</dd></div>
        <div><dt>El negocio respondió y la IA no</dt><dd>${s.missed}</dd></div>
        <div><dt>Nadie respondió y la IA sí</dt><dd>${s.extra}</dd></div>
      </dl>
      <p class="sutil leyenda">Mensajes del negocio: <span class="burbuja auto">automático del flujo</span>
        <span class="burbuja personal">respuesta (Sendy o a mano)</span> · este bot: <span class="burbuja bot">respuesta de la IA</span></p>
    </section>
    ${[...byChat.entries()].map(
      ([chat, rs]) => html`<section class="tarjeta">
        <h2>${rs[0]!.turn.contactName} <span class="sutil">${chat}</span></h2>
        ${rs.map(
          ({ turn, verdict }) => html`<div class="punto">
            <div class="cabeza">${fmtDateTime(turn.client.at(-1)!.at)} · ${turn.flow ? `${turn.flow} · ` : ''}${STAGE[turn.stage]}</div>
            ${turn.client.map((l) => bubble(l))}
            <div class="lados">
              <div><h3>Respondió el negocio</h3>${turn.actual.length ? turn.actual.map((l) => bubble(l)) : html`<p class="nota">(sin respuesta)</p>`}</div>
              <div><h3>Respondería este bot</h3>${verdictHtml(verdict)}</div>
            </div>
          </div>`,
        )}
      </section>`,
    )}
  </main>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${meta.title.replace(/[<>&]/g, '')}</title><style>${STYLE}</style></head><body>${body.value}</body></html>\n`;
}
