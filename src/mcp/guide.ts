import { readFileSync } from 'node:fs';

/** Guía que cada persona le entrega a su asistente (docs/guia-configuracion.md); también la da ver_guia. */
export function setupGuide(mcpUrl: string): string {
  return readFileSync(new URL('../../docs/guia-configuracion.md', import.meta.url), 'utf8').replaceAll('{{DIRECCION_MCP}}', mcpUrl);
}
