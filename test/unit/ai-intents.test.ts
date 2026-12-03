import { describe, expect, it } from 'vitest';
import { ClaudeService } from '../../src/ai/claude.js';
import { ClaudeIntentClassifier, ClaudeWhenParser, describeLocalNow } from '../../src/ai/claude-intents.js';
import { FakeClaudeClient } from '../../src/ai/fakes.js';
import { FakeClock } from '../../src/core/clock.js';
import { openDatabase } from '../../src/db/database.js';
import { listAiCalls } from '../../src/db/repos/ai-calls.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
import { silentLog } from '../helpers.js';

const NOW = new Date('2026-12-01T15:00:00Z'); // martes 1-dic 12:00 en Santiago
const TZ = 'America/Santiago';

function setup() {
  const db = openDatabase(':memory:');
  createConnection(db, 'c1', 'C1');
  const contact = upsertContact(db, 'c1', { lid: '1' });
  const client = new FakeClaudeClient();
  const service = new ClaudeService({ db, client, clock: new FakeClock(NOW), log: silentLog });
  return { db, client, contact, intents: new ClaudeIntentClassifier(service), when: new ClaudeWhenParser(service) };
}

describe('intención con Claude', () => {
  it('usa la intención de la IA y le da el contexto reciente', async () => {
    const { client, contact, intents } = setup();
    client.handlers.intent = () => ({ intent: 'pago_mas_tarde' });
    const out = await intents.classify({
      connectionId: 'c1', contactId: contact.id, text: 'el 30 sin falta',
      recent: [{ from: 'negocio', text: '💝 El aporte del proyecto es por transferencia…', at: NOW }],
    });
    expect(out).toBe('pago_mas_tarde');
    const req = client.requests[0]!;
    expect(req).toMatchObject({ kind: 'intent', effort: 'low' });
    expect(req.content).toContain('Negocio: 💝 El aporte');
    expect(req.content).toContain('Último mensaje de la clienta:\nel 30 sin falta');
  });

  it('si la API falla, usa las palabras clave y registra el error', async () => {
    const { db, client, contact, intents } = setup();
    client.handlers.intent = () => new Error('timeout');
    expect(await intents.classify({ connectionId: 'c1', contactId: contact.id, text: 'Ya pagué!' })).toBe('ya_pague');
    expect(listAiCalls(db, 'c1')[0]).toMatchObject({ kind: 'intent', outcome: 'error', contactId: contact.id });
  });
});

describe('fecha con Claude', () => {
  const input = (text: string) => ({ connectionId: 'c1', contactId: 1, text, now: NOW, timeZone: TZ });

  it('le da la fecha actual en Chile y convierte su respuesta a UTC', async () => {
    const { client, when } = setup();
    client.handlers.when = () => ({ understood: true, date: '2026-12-04', time: '16:00', explicit_time: false });
    expect(await when.parse(input('el viernes después de almuerzo'))).toEqual({
      at: new Date('2026-12-04T19:00:00Z'),
      explicitTime: false,
    });
    expect(client.requests[0]!.content).toContain('Ahora en Chile: martes 2026-12-01 12:00');
  });

  it('hora explícita, no entendido y respaldo', async () => {
    const { client, when } = setup();
    client.handlers.when = () => ({ understood: true, date: '2026-12-01', time: '18:30', explicit_time: true });
    expect(await when.parse(input('hoy a las 18:30'))).toEqual({ at: new Date('2026-12-01T21:30:00Z'), explicitTime: true });
    client.handlers.when = () => ({ understood: false, date: null, time: null, explicit_time: false });
    expect(await when.parse(input('no sé'))).toBeNull();
    client.handlers.when = () => new Error('caído');
    expect(await when.parse(input('mañana'))).toEqual({ at: new Date('2026-12-02T13:00:00Z'), explicitTime: false });
  });

  it('describe la hora local con el día de la semana', () => {
    expect(describeLocalNow(new Date('2026-12-06T02:30:00Z'), TZ)).toBe('sábado 2026-12-05 23:30');
  });
});

describe('mensajes sin respuesta personal', () => {
  it('los automáticos del flujo no cuentan como respuesta', async () => {
    const { unansweredLines, formatHistory } = await import('../../src/ai/claude-intents.js');
    const at = NOW;
    const lines = [
      { from: 'clienta' as const, text: 'Quiero coser', at },
      { from: 'negocio' as const, text: '¡Hola!', at, auto: true },
      { from: 'clienta' as const, text: '¿moldes a tamaño real?', at },
      { from: 'negocio' as const, text: 'Moldes para imprimir a tamaño real', at, auto: true },
    ];
    expect(unansweredLines(lines).map((l) => l.text)).toEqual(['Quiero coser', '¿moldes a tamaño real?']);
    expect(unansweredLines([...lines, { from: 'negocio', text: '¡Sí!', at }])).toEqual([]);
    expect(formatHistory(lines.slice(1, 2))).toBe('Negocio (mensaje automático): ¡Hola!');
  });
});
