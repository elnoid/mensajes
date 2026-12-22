import { afterEach, describe, expect, it } from 'vitest';
import { panelWithBot } from './helpers.js';

let env: Awaited<ReturnType<typeof panelWithBot>>;
afterEach(async () => env?.close());

describe('panel: app instalable', () => {
  it('manifiesto, íconos y service worker se piden sin sesión', async () => {
    env = await panelWithBot();
    const get = (url: string) => env.app.inject({ method: 'GET', url });
    const res = await get('/manifest.webmanifest');
    expect(res.headers['content-type']).toContain('application/manifest+json');
    const manifest = res.json() as { name: string; display: string; icons: { src: string; sizes: string }[] };
    expect(manifest).toMatchObject({ name: 'Aló', display: 'standalone' });
    for (const icon of [...manifest.icons, { src: '/static/icono-apple.png', sizes: '180x180' }]) {
      const png = await get(icon.src);
      expect(png.headers['content-type']).toBe('image/png');
      expect(`${png.rawPayload.readUInt32BE(16)}x${png.rawPayload.readUInt32BE(20)}`).toBe(icon.sizes);
    }
    const sw = await get('/sw.js');
    expect(sw.headers['content-type']).toContain('text/javascript');
    expect(sw.headers['cache-control']).toBe('no-store');
    expect((await get('/sin-conexion')).body).toContain('Reintentar');
  });

  it('el service worker solo guarda archivos sin datos', async () => {
    env = await panelWithBot();
    const sw = (await env.app.inject({ method: 'GET', url: '/sw.js' })).body;
    const files = JSON.parse(/const FILES = (.*);/.exec(sw)![1]!) as string[];
    expect(files.map((f) => f.split('?')[0])).toEqual(['/sin-conexion', '/static/panel.css', '/static/figtree.woff2']);
    expect(sw).not.toContain('.put(');
    for (const url of files) expect((await env.app.inject({ method: 'GET', url })).statusCode).toBe(200);
  });
});
