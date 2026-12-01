/** Tolerancia por desfase de relojes entre WhatsApp y el servidor. */
export const CLOCK_SKEW_MS = 2 * 60_000;

/**
 * Decide si se responde un mensaje que llegó mientras el bot estaba desconectado.
 * - Nunca en la primera conexión (previousOnlineAt null): evita responder historial al vincular.
 * - Solo si es posterior a la última vez que el bot estuvo en línea (lo anterior ya se procesó o es historial).
 * - Solo si el atraso es menor que late_grace_min.
 */
export function shouldProcessOffline(
  messageAt: Date,
  previousOnlineAt: Date | null,
  lateGraceMin: number,
  now: Date,
): boolean {
  if (!previousOnlineAt) return false;
  if (messageAt.getTime() < previousOnlineAt.getTime() - CLOCK_SKEW_MS) return false;
  return now.getTime() - messageAt.getTime() <= lateGraceMin * 60_000;
}
