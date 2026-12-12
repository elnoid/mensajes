import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { FakeIntentClassifier, FakeReplyWriter, FakeWhenParser } from '../../src/ai/fakes.js';
import { businessSender, buildTurns, evaluateTurn, type CompareOptions, type FlowRef, flowMatchers } from '../../src/eval/compare.js';
import { reportCsv, reportHtml, summarize } from '../../src/eval/report.js';
import { describeExportText, parseWhatsAppExport, zipTextEntries } from '../../src/eval/whatsapp-export.js';
import { parseFlowFile } from '../../src/flows/loader.js';
import { renderText } from '../../src/flows/schema.js';

const costura = parseFlowFile(path.resolve('flows', 'costura.json')).flow!.definition;
const flows: FlowRef[] = [{ name: 'costura', def: costura }];
const t = (k: string) => renderText(costura.texts[k]!, { banco: 'Banco Sendy\nRUT 1-9' });
/** Una línea exportada de Android: "05/12/26, 14:00 - Quien: texto". */
const linea = (min: number, quien: string, texto: string) => `05/12/26, 14:${String(min).padStart(2, '0')} - ${quien}: ${texto}`;

/** Chat de Android con el flujo de Sendy, una pregunta antes y otra después del pago. */
const CHAT = [
  '05/12/26, 13:59 - Los mensajes y las llamadas están cifrados de extremo a extremo. Toca para obtener más información.',
  linea(0, 'Ana', 'Hola! Quiero coser'),
  linea(0, 'Anto & Leo', t('bienvenida')),
  linea(0, 'Anto & Leo', '<Multimedia omitido>'),
  linea(1, 'Anto & Leo', t('lo_que_recibes')),
  linea(1, 'Anto & Leo', t('aporte_voluntario')),
  linea(1, 'Anto & Leo', t('te_lo_mando')),
  linea(2, 'Ana', '¿es impreso?'),
  linea(2, 'Ana', 'o digital'),
  linea(3, 'Anto & Leo', t('ahora_enviamos')),
  linea(3, 'Anto & Leo', 'Bolsos, Carteras y Mochilas.pdf (archivo adjunto)'),
  linea(4, 'Anto & Leo', t('datos_transferencia')),
  linea(5, 'Anto & Leo', 'Es digital, en PDF 🤍'),
  linea(9, 'Ana', 'ya pagué'),
  linea(9, 'Anto & Leo', t('pedir_comprobante')),
  linea(10, 'Ana', '¿a qué cuenta era?'),
  linea(11, 'Anto & Leo', 'A la del mensaje de arriba 😊'),
].join('\n');

describe('chats exportados de WhatsApp', () => {
  it('Android: remitentes, líneas seguidas, media y avisos del sistema', () => {
    const chat = parseWhatsAppExport(`${linea(0, 'Ana', 'hola')}\nsegunda línea\n${linea(1, 'Ana', 'IMG-20261205-WA0001.jpg (archivo adjunto)')}`, 'a.txt');
    expect(chat.messages.map((m) => [m.sender, m.text])).toEqual([['Ana', 'hola\nsegunda línea'], ['Ana', '[imagen]']]);
    expect(chat.messages[0]!.at.toISOString()).toBe('2026-12-05T17:00:00.000Z'); // 14:00 en Chile (verano)
    expect(parseWhatsAppExport(CHAT, 'c.txt').messages[0]!.text).toBe('Hola! Quiero coser');
  });

  it('iPhone: corchetes, segundos, «p. m.» y adjuntos', () => {
    const ios = '[05-12-26, 2:00:15 p. m.] Ana: ‎<adjunto: 00000012-PHOTO-2026-12-05.jpg>\n[05-12-26, 2:01:00 p. m.] Ana: ‎audio omitido';
    const chat = parseWhatsAppExport(ios, '_chat.txt');
    expect(chat.messages.map((m) => m.text)).toEqual(['[imagen]', '[nota de voz]']);
    expect(chat.messages[0]!.at.toISOString()).toBe('2026-12-05T17:00:00.000Z');
    expect(describeExportText('Guía.pdf (archivo adjunto)')).toBe('[documento: Guía.pdf]');
    expect(describeExportText('Se eliminó este mensaje.')).toBe('[mensaje eliminado]');
  });

  it('lee el .txt de dentro de un .zip', () => {
    const data = Buffer.from(linea(0, 'Ana', 'hola desde el zip'));
    const zip = buildZip('_chat.txt', data);
    expect(zipTextEntries(zip)).toEqual([{ name: '_chat.txt', text: linea(0, 'Ana', 'hola desde el zip') }]);
  });
});

describe('comparación con el flujo', () => {
  const chat = parseWhatsAppExport(CHAT, 'ana.txt');
  const matchers = flowMatchers(flows);

  it('reconoce al negocio, los mensajes del flujo y el momento de cada punto', () => {
    expect(businessSender([chat], matchers)).toBe('Anto & Leo');
    const turns = buildTurns(chat, 'Anto & Leo', flows, matchers);
    expect(turns.map((x) => [x.client.map((l) => l.text).join(' | '), x.stage, x.tags])).toEqual([
      ['Hola! Quiero coser', 'sin_flujo', []],
      ['¿es impreso? | o digital', 'waiting_reply', []],
      ['ya pagué', 'waiting_payment', []],
      ['¿a qué cuenta era?', 'waiting_payment', ['dice que pagó']],
    ]);
    const second = turns[1]!;
    expect(second.actual.map((l) => l.auto)).toEqual([true, true, true, false]);
    expect(second.actual.at(-1)!.text).toBe('Es digital, en PDF 🤍');
    expect(turns[0]!.actual.every((l) => l.auto)).toBe(true);
  });

  it('evalúa como el bot: inicio, intención y respuesta de la IA con su situación', async () => {
    const turns = buildTurns(chat, 'Anto & Leo', flows, matchers);
    const replies = new FakeReplyWriter();
    replies.next.push({ respond: true, reply: 'Es digital 🤍', needsHuman: false, humanReason: null });
    const o: CompareOptions = {
      flows,
      startFlows: flows,
      services: { intents: new FakeIntentClassifier({ 'ya pagué': 'ya_pague' }), when: new FakeWhenParser(), replies },
      contextFor: () => ({ text: 'Contexto', label: 'general, versión 1' }),
      stageOn: () => true,
      render: (d, k, extra) => renderText(d.texts[k]!, { banco: 'B', ...extra }),
      connectionId: 'eval',
      timeZone: 'America/Santiago',
    };
    expect(await evaluateTurn(turns[0]!, o)).toEqual({ kind: 'inicia_flujo', flow: 'costura' });
    const ai = await evaluateTurn(turns[1]!, o);
    expect(ai).toMatchObject({ kind: 'ia', respond: true, reply: 'Es digital 🤍', context: 'general, versión 1' });
    const call = replies.calls[0]!;
    expect(call.situation).toMatch(/^Ya recibió todo el material/);
    // La IA ve el resto de la secuencia que el flujo habría enviado, pero no la respuesta de Sendy.
    expect(call.history.map((l) => l.text)).toContain('[documento: Bolsos, Carteras y Mochilas.pdf]');
    expect(call.history.map((l) => l.text)).not.toContain('Es digital, en PDF 🤍');
    expect(await evaluateTurn(turns[2]!, o)).toEqual({ kind: 'intencion', intent: 'ya_pague', reply: '¡Gracias! 🤍 ¿Me envías el comprobante para confirmarlo?' });
    expect(await evaluateTurn(turns[3]!, { ...o, stageOn: () => false })).toEqual({ kind: 'momento_apagado' });

    const results = [
      { turn: turns[1]!, verdict: ai },
      { turn: turns[3]!, verdict: null },
    ];
    expect(summarize(results)).toMatchObject({ turns: 2, evaluated: 1, aiResponds: 1 });
    const page = reportHtml(results, { title: 'Prueba <x>', generatedAt: new Date(), costUsd: 0.0123, notes: [] });
    expect(page).toContain('Es digital 🤍');
    expect(page).toContain('Es digital, en PDF 🤍');
    expect(page).not.toContain('<x>');
    const csv = reportCsv(results);
    expect(csv.startsWith('﻿chat;fecha;momento')).toBe(true);
    expect(csv).toContain('(no se evaluó: se alcanzó el límite)');
  });
});

/** Zip mínimo con un archivo comprimido (deflate), como el de «Exportar chat» del iPhone. */
function buildZip(name: string, data: Buffer): Buffer {
  const comp = deflateRawSync(data);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(comp.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(comp.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(n.length, 28);
  central.writeUInt32LE(0, 42);
  const cdStart = 30 + n.length + comp.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(cdStart, 16);
  return Buffer.concat([local, n, comp, central, n, end]);
}
