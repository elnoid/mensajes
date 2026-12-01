import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseFlowFile } from '../src/flows/loader.js';
import { mediaFiles } from '../src/flows/schema.js';

export const FLOWS_DIR = path.resolve('flows');
export const BANCO_PRUEBA = 'Banco Prueba\nTitular Prueba\nRUT 11.111.111-1';

export function costuraFlow() {
  return parseFlowFile(path.join(FLOWS_DIR, 'costura.json')).flow!;
}

/**
 * Carpeta de datos temporal con la configuración local de las conexiones indicadas:
 * config.json con el flujo de costura, banco.txt y archivos de media de mentira.
 */
export function makeDataDir(
  connectionIds: string[],
  opts: { silencio?: string | null; skipFile?: string; skipBanco?: boolean; ia?: { prompt?: string; limite_diario?: number } } = {},
): { dataDir: string; cleanup: () => void } {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mensajes-data-'));
  const files = mediaFiles(costuraFlow().definition);
  for (const id of connectionIds) {
    const conf = path.join(dataDir, 'conexiones', id);
    mkdirSync(conf, { recursive: true });
    const config: Record<string, unknown> = { flujos: ['costura'] };
    if (opts.silencio !== undefined) config.silencio = opts.silencio;
    if (opts.ia) config.ia = { prompt: 'costura', ...opts.ia };
    writeFileSync(path.join(conf, 'config.json'), JSON.stringify(config));
    if (!opts.skipBanco) writeFileSync(path.join(conf, 'banco.txt'), `\uFEFF${BANCO_PRUEBA.replace(/\n/g, '\r\n')}\r\n`);
    const media = path.join(dataDir, 'media', id);
    mkdirSync(media, { recursive: true });
    for (const f of files) if (f !== opts.skipFile) writeFileSync(path.join(media, f), 'x');
  }
  return { dataDir, cleanup: () => rmSync(dataDir, { recursive: true, force: true }) };
}
