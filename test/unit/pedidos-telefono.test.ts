import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PhoneRequests, type PhoneRequestReason, RESEND_GRACE_MS } from '../../src/whatsapp/baileys/phone-requests.js';

/** Igual que `requestPlaceholderResend` de Baileys: get → set → 2 s → get → pide al teléfono. */
async function pedir(cache: PhoneRequests, id: string, datos?: object): Promise<'repetido' | 'llegó' | 'teléfono'> {
  if (await cache.get(id)) return 'repetido';
  cache.set(id, datos || true);
  await new Promise((r) => setTimeout(r, 2000));
  return (await cache.get(id)) ? 'teléfono' : 'llegó';
}

describe('pedidos al teléfono de mensajes que no llegaron bien', () => {
  let avisos: [PhoneRequestReason, string][];
  let cache: PhoneRequests;
  beforeEach(() => {
    vi.useFakeTimers();
    avisos = [];
    cache = new PhoneRequests((motivo, id) => avisos.push([motivo, id]));
  });
  afterEach(() => vi.useRealTimers());

  it('mensaje de anuncio (sin contenido): se pide de inmediato y conserva sus datos', async () => {
    const datos = { key: { id: 'A' }, pushName: 'Ana' };
    const r = pedir(cache, 'A', datos);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await r).toBe('teléfono');
    expect(await cache.get('A')).toBe(datos);
    expect(avisos).toEqual([['sin_contenido', 'A']]);
  });

  it('sin descifrar: si quien lo envió lo reenvía a tiempo, no se molesta al teléfono', async () => {
    const r = pedir(cache, 'B');
    await vi.advanceTimersByTimeAsync(10_000);
    cache.del('B');
    expect(await r).toBe('llegó');
    await vi.advanceTimersByTimeAsync(RESEND_GRACE_MS);
    expect(avisos).toEqual([]);
  });

  it('sin descifrar: si no llega en el plazo, se pide al teléfono una sola vez', async () => {
    const r = pedir(cache, 'C');
    await vi.advanceTimersByTimeAsync(3000);
    const segundo = pedir(cache, 'C');
    await vi.advanceTimersByTimeAsync(RESEND_GRACE_MS);
    expect(await r).toBe('teléfono');
    expect(await segundo).toBe('repetido');
    expect(avisos).toEqual([['sin_descifrar', 'C']]);
  });
});

it('Baileys sigue consultando la memoria en el orden que supone PhoneRequests', async () => {
  // Si al actualizar Baileys cambia, hay que revisar PhoneRequests antes de subir la versión.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('node_modules/baileys/lib/Socket/messages-recv.js', 'utf8');
  const fn = src.slice(src.indexOf('const requestPlaceholderResend = '), src.indexOf('const handleMexNotification'));
  expect(fn).toMatch(/placeholderResendCache\.get[\s\S]*placeholderResendCache\.set\(messageKey\?\.id, msgData \|\| true\)[\s\S]*delay\(2000\)[\s\S]*!\(await placeholderResendCache\.get[\s\S]*sendPeerDataOperationMessage/);
  expect(src).toMatch(/requestPlaceholderResend\(msgKey\)/); // sin descifrar
  expect(src).toMatch(/requestPlaceholderResend\(cleanKey, msgData\)/); // sin contenido (anuncios)
});
