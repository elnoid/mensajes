import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { INTENT_SYSTEM } from '../../src/ai/claude-intents.js';
import { REPLY_RULES } from '../../src/ai/claude-replies.js';
import { parseFlowFile } from '../../src/flows/loader.js';
import { type FlowDefinition, renderText } from '../../src/flows/schema.js';
import { describeSituation, type SituationInput } from '../../src/flows/situation.js';

const costura = parseFlowFile(path.resolve('flows', 'costura.json')).flow!.definition;
const render = (def: FlowDefinition, key: string) => renderText(def.texts[key]!, { banco: 'Banco X' });
const tienda: FlowDefinition = {
  ...costura,
  name: 'tienda',
  triggers: ['quiero el catalogo', 'catalogo'],
  texts: { ...costura.texts, te_lo_mando: 'Te cuento lo que tenemos.\n¿Quieres ver el catálogo? 👀' },
};
const base = (over: Partial<SituationInput>): SituationInput => ({ run: undefined, startFlows: [costura], tags: [], render, ...over });
const enEspera = (definition: FlowDefinition) => ({
  status: 'waiting_reply' as const,
  current_sequence: 'inicio',
  current_step: 'espera_respuesta',
  definition,
});

describe('situación para la IA', () => {
  it('sin flujo: la frase de inicio sale del flujo (igual que antes para costura)', () => {
    expect(describeSituation(base({}))).toBe('Todavía no inicia el flujo (no ha escrito "Quiero coser"); puede ser su primer mensaje.');
    expect(describeSituation(base({ startFlows: [costura, tienda] }))).toContain('"Quiero coser" ni "Quiero el catalogo"');
    expect(describeSituation(base({ startFlows: [{ ...costura, enabled: false }] }))).toBe(
      'No va en ningún flujo; puede ser su primer mensaje.',
    );
  });

  it('esperando respuesta: cita la pregunta del propio flujo', () => {
    expect(describeSituation(base({ run: enEspera(costura) }))).toBe('Se le preguntó "¿Te lo mando? 👇" y se espera su respuesta.');
    expect(describeSituation(base({ run: enEspera(tienda) }))).toBe(
      'Se le preguntó "¿Quieres ver el catálogo? 👀" y se espera su respuesta.',
    );
    expect(describeSituation(base({ run: { ...enEspera(costura), current_step: null, current_sequence: null } }))).toBe(
      'Se le hizo una pregunta y se espera su respuesta.',
    );
  });

  it('los demás momentos y las etiquetas', () => {
    const run = (status: 'paid' | 'waiting_payment') => ({ status, current_sequence: null, current_step: null, definition: costura });
    expect(describeSituation(base({ run: run('paid') }))).toBe('Ya pagó o aportó (comprobante validado) y recibió lo que se entrega por eso.');
    expect(describeSituation(base({ run: run('waiting_payment'), tags: ['dice que pagó', 'revisar'] }))).toBe(
      'Ya recibió todo el material y los datos de transferencia; aún no hay un comprobante válido de su aporte. ' +
        'Envió un comprobante que el equipo está revisando a mano. Dijo que ya pagó; se le pidió el comprobante.',
    );
  });

  it('las instrucciones fijas de la IA no nombran a ningún negocio', () => {
    for (const text of [REPLY_RULES, INTENT_SYSTEM]) {
      expect(text).not.toMatch(/Anto|Leo\b|costura|coser|libros|moldes|¿Te lo mando\?/i);
    }
  });
});
