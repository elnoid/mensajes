/** Las esperas de hasta este largo son "pausas cortas": se humanizan y no se aceleran. */
export const SHORT_PAUSE_MS = 60_000;

/**
 * Modo acelerado solo para desarrollo (DEV_ESCALA_TIEMPO): divide por `scale` las esperas
 * mayores de 60 s. Con 60, el seguimiento de 30 min dura 30 s. Con 1 no cambia nada.
 */
export function scaleDelay(ms: number, scale: number): number {
  if (scale <= 1 || ms <= SHORT_PAUSE_MS) return ms;
  return Math.max(1000, Math.round(ms / scale));
}
