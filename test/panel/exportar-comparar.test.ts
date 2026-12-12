import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTurns, type FlowRef } from '../../src/eval/compare.js';
import { describePanelMessage, PANEL_BUSINESS, parseCsvRows, parsePanelCsv, parsePanelJson } from '../../src/eval/panel-export.js';
import { parseFlowFile } from '../../src/flows/loader.js';
import { CLIENTA } from '../helpers.js';
import { addUser, Browser, panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

const flows: FlowRef[] = [{ name: 'costura', def: parseFlowFile(path.resolve('flows', 'costura.json')).flow!.definition }];

async function exportados() {
  env = await panelWithBot();
  await addUser(env.db, 'anto');
  const a = env.adapter('ventas');
  await a.simulateMessage({ contact: CLIENTA, text: 'Hola! Quiero coser', pushName: 'Ana' });
  await env.advance(60_000);
  await a.simulateMessage({ contact: CLIENTA, text: '=¿y es online?; "dime"', pushName: 'Ana' });
  await env.advance(60_000);
  const b = new Browser(env.app);
  await b.login('anto');
  return {
    csv: (await b.get('/c/ventas/exportar?formato=csv')).body,
    json: (await b.get('/c/ventas/exportar?formato=json')).body,
  };
}

describe('ai:comparar con chats exportados desde el panel', () => {
  it('lee el CSV y el JSON del panel: el negocio, lo automático y el momento de cada punto', async () => {
    const { csv, json } = await exportados();
    for (const chats of [parsePanelCsv(csv, 'chats.csv'), parsePanelJson(json, 'chats.json')]) {
      expect(chats).toHaveLength(1);
      const chat = chats[0]!;
      expect(chat.business).toBe(PANEL_BUSINESS);
      expect(chat.messages[0]).toMatchObject({ sender: 'Ana', text: 'Hola! Quiero coser' });
      const sent = chat.messages.filter((m) => m.sender === PANEL_BUSINESS);
      expect(sent.length).toBeGreaterThan(3);
      expect(sent.every((m) => m.auto === true)).toBe(true);
      expect(chat.messages.map((m) => m.text)).toContain('=¿y es online?; "dime"');

      const turns = buildTurns(chat, chat.business!, flows);
      expect(turns.map((t) => t.stage)).toEqual(['sin_flujo', 'waiting_reply']);
      expect(turns[0]!.actual.every((l) => l.auto)).toBe(true);
    }
  });

  it('describe la media y entiende comillas y saltos de línea del CSV', () => {
    expect(describePanelMessage('image', 'mi pago')).toBe('[imagen] mi pago');
    expect(describePanelMessage('audio', null)).toBe('[nota de voz]');
    expect(describePanelMessage('document', 'catalogo.pdf')).toBe('[documento: catalogo.pdf]');
    expect(parseCsvRows('\ufeffa;b\r\n"x;\n""y""";z\r\n')).toEqual([
      ['a', 'b'],
      ['x;\n"y"', 'z'],
    ]);
    expect(() => parsePanelCsv('hola;chao\n1;2', 'otro.csv')).toThrow(/no es una exportación/);
    expect(() => parsePanelJson('{"x":1}', 'otro.json')).toThrow(/no es una exportación/);
  });
});
