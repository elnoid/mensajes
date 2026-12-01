import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/core/logger.js';
import { attachEcho } from '../../src/pipeline/echo.js';
import { FakeAdapter } from '../../src/whatsapp/fake/fake-adapter.js';

const log = createLogger('silent');

describe('eco', () => {
  it('responde "eco: <texto>" al mismo chat', async () => {
    const adapter = new FakeAdapter('prueba');
    attachEcho(adapter, log);
    await adapter.simulateMessage({ chatId: '56911111111@s.whatsapp.net', text: 'hola' });
    expect(adapter.sent).toEqual([
      expect.objectContaining({ chatId: '56911111111@s.whatsapp.net', text: 'eco: hola' }),
    ]);
  });

  it('ignora mensajes propios y que no son texto', async () => {
    const adapter = new FakeAdapter('prueba');
    attachEcho(adapter, log);
    await adapter.simulateMessage({ chatId: 'a@s.whatsapp.net', text: 'hola', fromMe: true });
    await adapter.simulateMessage({ chatId: 'a@s.whatsapp.net', type: 'image' });
    expect(adapter.sent).toHaveLength(0);
  });

  it('mantiene aisladas las conexiones', async () => {
    const a = new FakeAdapter('ventas');
    const b = new FakeAdapter('otra');
    attachEcho(a, log);
    attachEcho(b, log);
    await a.simulateMessage({ chatId: 'x@s.whatsapp.net', text: 'uno' });
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(0);
  });
});
