import { describe, expect, it } from 'vitest';
import { ClaudeService } from '../../src/ai/claude.js';
import { ClaudeReceiptReader } from '../../src/ai/claude-receipts.js';
import { FakeClaudeClient } from '../../src/ai/fakes.js';
import { bankKey, evaluateReceipt, nameMatches, normalizeRut } from '../../src/ai/receipt-rules.js';
import type { ReceiptData } from '../../src/ai/types.js';
import { FakeClock } from '../../src/core/clock.js';
import { openDatabase } from '../../src/db/database.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
import { silentLog } from '../helpers.js';

const CUENTA = 'BancoEstado Cuenta RUT\nAntonia Pérez Soto\nRUT 12.345.678-K';
const ok: ReceiptData = {
  isReceipt: true, successful: true, recipientName: 'ANTONIA PEREZ SOTO', recipientRut: '12.345.678-k',
  recipientBank: 'Banco del Estado de Chile', recipientAccount: '12345678', amount: 10000, date: '01/12/2026',
  operationNumber: '987654',
};

describe('reglas del comprobante (deciden en el código)', () => {
  it('válido si el RUT del destinatario coincide', () => {
    expect(evaluateReceipt(ok, CUENTA)).toMatchObject({ status: 'valid', recipientMatch: 'rut', amount: 10000, operationNumber: '987654' });
  });

  it('dudoso si el RUT es distinto, aunque el nombre coincida', () => {
    expect(evaluateReceipt({ ...ok, recipientRut: '9.876.543-2' }, CUENTA)).toMatchObject({
      status: 'doubtful', reason: 'RUT del destinatario distinto (9.876.543-2)',
    });
  });

  it('sin RUT visible: válido solo con titular y banco', () => {
    const sinRut = { ...ok, recipientRut: null };
    expect(evaluateReceipt(sinRut, CUENTA)).toMatchObject({ status: 'valid', recipientMatch: 'titular_banco' });
    expect(evaluateReceipt({ ...sinRut, recipientBank: 'Banco Santander' }, CUENTA)).toMatchObject({
      status: 'doubtful', reason: 'sin RUT visible y no coincide banco',
    });
    expect(evaluateReceipt({ ...sinRut, recipientName: 'Carla Gómez' }, CUENTA)).toMatchObject({
      status: 'doubtful', reason: 'sin RUT visible y no coincide titular',
    });
  });

  it('dudoso con monto 0 o ilegible, o transferencia no exitosa; otra cosa no es comprobante', () => {
    expect(evaluateReceipt({ ...ok, amount: 0 }, CUENTA).status).toBe('doubtful');
    expect(evaluateReceipt({ ...ok, amount: null }, CUENTA).status).toBe('doubtful');
    expect(evaluateReceipt({ ...ok, successful: false }, CUENTA).reason).toBe('la transferencia no aparece como exitosa');
    expect(evaluateReceipt({ ...ok, isReceipt: false }, CUENTA).status).toBe('not_receipt');
  });

  it('normaliza RUT, nombres truncados y nombres de bancos', () => {
    expect(normalizeRut('12.345.678-k')).toBe('12345678K');
    expect(normalizeRut('12345678K')).toBe('12345678K');
    expect(nameMatches('ANTONIA PER***', CUENTA)).toBe(true);
    expect(nameMatches('Antonia', CUENTA)).toBe(true);
    expect(nameMatches('Antonia Gómez Rojas', CUENTA)).toBe(false);
    expect(['BancoEstado', 'BANCO DEL ESTADO DE CHILE', 'Cuenta RUT'].map(bankKey)).toEqual(['estado', 'estado', 'estado']);
    expect(['Banco de Chile', 'Mercado Pago', 'Tenpo', 'MACH'].map(bankKey)).toEqual(['chile', 'mercadopago', 'tenpo', 'bci']);
  });
});

describe('lector de comprobantes con Claude', () => {
  function setup() {
    const db = openDatabase(':memory:');
    createConnection(db, 'c1', 'C1');
    upsertContact(db, 'c1', { lid: '1' });
    const client = new FakeClaudeClient();
    const reader = new ClaudeReceiptReader(new ClaudeService({ db, client, clock: new FakeClock('2026-12-01T15:00:00Z'), log: silentLog }));
    return { client, reader };
  }
  const input = (mimetype: string) => ({
    connectionId: 'c1', contactId: 1, messageId: 'm1', account: CUENTA, media: { data: Buffer.from('xyz'), mimetype },
  });
  const transcripcion = {
    is_receipt: true, successful: true, recipient_name: 'Antonia Pérez', recipient_rut: '12.345.678-K',
    recipient_bank: 'BancoEstado', recipient_account: null, amount: 5000, date: null, operation_number: '111',
  };

  it('envía la imagen o el PDF a Claude y decide con las reglas', async () => {
    const { client, reader } = setup();
    client.handlers.receipt = () => transcripcion;
    expect(await reader.read(input('image/jpeg'))).toMatchObject({ status: 'valid', amount: 5000, operationNumber: '111' });
    expect(await reader.read(input('application/pdf'))).toMatchObject({ status: 'valid' });
    const [img, pdf] = client.requests.map((r) => (r.content as { type: string }[])[0]!);
    expect(img).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'eHl6' } });
    expect(pdf).toMatchObject({ type: 'document', source: { type: 'base64', media_type: 'application/pdf' } });
    expect(client.requests[0]).toMatchObject({ kind: 'receipt', effort: 'medium' });
  });

  it('sin archivo legible o si la IA falla, queda dudoso', async () => {
    const { client, reader } = setup();
    expect(await reader.read(input('audio/ogg'))).toMatchObject({ status: 'doubtful', reason: 'no se pudo descargar o leer el archivo' });
    client.handlers.receipt = () => new Error('caído');
    expect(await reader.read(input('image/png'))).toMatchObject({ status: 'doubtful', reason: 'la IA no pudo leer el comprobante' });
  });
});
