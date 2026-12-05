import { type Html, raw } from './html.js';

/** Íconos de trazo (24×24), dibujados aquí para no depender de un CDN. Heredan el color del texto. */
const PATHS = {
  inicio: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/>',
  chats: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/>',
  embudo: '<path d="M3 5h18l-7 8v6l-4 2v-8Z"/>',
  flujos: '<rect x="3" y="3" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/><path d="M6.5 9v3a3 3 0 0 0 3 3h4.5"/>',
  cuentas: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  buscar: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  pausa: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  etiqueta: '<path d="M3 12V4h8l10 10-8 8Z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
  descargar: '<path d="M12 4v12m0 0-5-5m5 5 5-5M5 20h14"/>',
  salir: '<path d="M15 4h4v16h-4"/><path d="M10 8l-4 4 4 4M6 12h10"/>',
  abajo: '<path d="m6 9 6 6 6-6"/>',
  volver: '<path d="M15 6l-6 6 6 6"/>',
  filtro: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  alerta: '<path d="M12 3 2 20h20Z"/><path d="M12 10v4M12 17v.5"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  arriba: '<path d="m6 15 6-6 6 6"/>',
  copiar: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  borrar: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  subir: '<path d="M12 20V8m0 0-5 5m5-5 5 5M5 4h14"/>',
  mas: '<path d="M12 5v14M5 12h14"/>',
  telefono: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  reloj: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  ia: '<path d="M11 3.5 12.9 9l5.6 2-5.6 2L11 18.5 9.1 13 3.5 11l5.6-2Z"/><path d="M18.5 15v5M16 17.5h5"/>',
  archivo: '<path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7Z"/><path d="M14 3v4h4"/>',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, extraClass = ''): Html {
  return raw(
    `<svg class="icono${extraClass ? ` ${extraClass}` : ''}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`,
  );
}

/** Iniciales para avatares: "Costura (demo)" → "CO", "Ana Pérez" → "AP". */
export function initials(name: string | null | undefined): string {
  const words = (name ?? '').replace(/\([^)]*\)/g, ' ').match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}

/** Color estable (0–7) a partir de un texto: cada conexión y cada clienta conserva el suyo. */
export function colorIndex(key: string, colors = 8): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h % colors;
}
