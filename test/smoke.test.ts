import { describe, expect, it } from 'vitest';
import { authStateDir, ConnectionIdSchema, loadConfig } from '../src/core/config.js';
import { createLogger } from '../src/core/logger.js';
import { FakeAdapter } from '../src/whatsapp/fake/fake-adapter.js';

describe('humo', () => {
  it('carga la configuración con valores por defecto', () => {
    const config = loadConfig({});
    expect(config.logLevel).toBe('info');
    expect(authStateDir(config, 'prueba')).toMatch(/data[/\\]auth_state[/\\]prueba$/);
  });

  it('rechaza connection_id que podrían escapar de la carpeta de datos', () => {
    expect(() => ConnectionIdSchema.parse('../ventas')).toThrow();
    expect(() => ConnectionIdSchema.parse('Ventas')).toThrow();
    expect(ConnectionIdSchema.parse('ventas-1')).toBe('ventas-1');
  });

  it('el adaptador falso arranca y se detiene', async () => {
    createLogger('silent');
    const adapter = new FakeAdapter('prueba');
    const statuses: string[] = [];
    adapter.on('status', (s) => void statuses.push(s));
    await adapter.start();
    await adapter.stop();
    expect(statuses).toEqual(['open', 'stopped']);
  });
});

describe('adaptador falso: multimedia y presencia', () => {
  it('registra nota de voz, imagen, documento con nombre visible y presencia', async () => {
    const a = new FakeAdapter('prueba');
    await a.sendMedia('1@lid', { kind: 'voice', path: '/x/audio-apertura.ogg' });
    await a.sendMedia('1@lid', { kind: 'image', path: '/x/entrega.jpg' });
    await a.sendMedia('1@lid', { kind: 'document', path: 'C:\\x\\a.pdf', fileName: 'Libro A.pdf' });
    await a.sendPresence('1@lid', 'recording');
    expect(a.sent.map((s) => [s.kind, s.file, s.fileName, s.mimetype])).toEqual([
      ['voice', 'audio-apertura.ogg', undefined, 'audio/ogg; codecs=opus'],
      ['image', 'entrega.jpg', undefined, undefined],
      ['document', 'a.pdf', 'Libro A.pdf', 'application/pdf'],
    ]);
    expect(a.presences.map((p) => p.presence)).toEqual(['recording']);
  });
});
