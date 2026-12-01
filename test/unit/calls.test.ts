import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/core/logger.js';
import { attachCallRejection } from '../../src/pipeline/calls.js';
import { FakeAdapter } from '../../src/whatsapp/fake/fake-adapter.js';

const log = createLogger('silent');

describe('rechazo de llamadas', () => {
  it('rechaza voz y video sin enviar mensaje por defecto', async () => {
    const adapter = new FakeAdapter('prueba');
    attachCallRejection(adapter, { message: null }, log);
    await adapter.simulateCall({ from: 'a@s.whatsapp.net' });
    await adapter.simulateCall({ from: 'a@s.whatsapp.net', isVideo: true });
    expect(adapter.rejectedCalls).toHaveLength(2);
    expect(adapter.sent).toHaveLength(0);
  });

  it('envía el mensaje configurado tras rechazar', async () => {
    const adapter = new FakeAdapter('prueba');
    attachCallRejection(adapter, { message: 'No recibimos llamadas, escríbenos por aquí' }, log);
    await adapter.simulateCall({ from: 'a@s.whatsapp.net' });
    expect(adapter.rejectedCalls).toHaveLength(1);
    expect(adapter.sent[0]).toMatchObject({ chatId: 'a@s.whatsapp.net', text: 'No recibimos llamadas, escríbenos por aquí' });
  });

  it('no envía mensaje en llamadas de grupo', async () => {
    const adapter = new FakeAdapter('prueba');
    attachCallRejection(adapter, { message: 'hola' }, log);
    await adapter.simulateCall({ from: 'g@g.us', isGroup: true });
    expect(adapter.rejectedCalls).toHaveLength(1);
    expect(adapter.sent).toHaveLength(0);
  });
});
