import { describe, expect, it } from 'vitest';
import { isUnusedPairing } from '../../src/whatsapp/baileys/baileys-adapter.js';
import { linkPhone } from '../../src/whatsapp/jid.js';

describe('vincular con código', () => {
  it('teléfono con código de país; el celular chileno se completa', () => {
    expect(linkPhone('+56 9 1234-5678')).toBe('56912345678');
    expect(linkPhone('9 1234 5678')).toBe('56912345678');
    expect(linkPhone('0056 9 1234 5678')).toBe('56912345678');
    expect(linkPhone('+54 9 11 2345 6789')).toBe('5491123456789');
    for (const bad of ['', 'hola', '1234 5678', '09 1234 5678']) expect(linkPhone(bad)).toBeNull();
  });

  it('solo se descartan las credenciales de un código sin usar, nunca las de una sesión vinculada', () => {
    const account = { details: new Uint8Array([1]) };
    expect(isUnusedPairing({ pairingCode: 'ABCD1234' })).toBe(true);
    expect(isUnusedPairing({ pairingCode: 'ABCD1234', account })).toBe(false); // vinculada con código
    expect(isUnusedPairing({ pairingCode: undefined, account })).toBe(false); // vinculada con QR
    expect(isUnusedPairing({ pairingCode: undefined })).toBe(false); // nueva
  });
});
