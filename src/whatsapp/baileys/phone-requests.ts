import type { CacheStore } from 'baileys';

/** Lo que se espera a que el celular de quien escribió reenvíe un mensaje que no se pudo descifrar. */
export const RESEND_GRACE_MS = 30_000;
/** Mensajes por recuperar que se recuerdan a la vez. */
const MAX_ENTRIES = 1000;

/** `sin_contenido`: WhatsApp lo entregó vacío (anuncios); `sin_descifrar`: llegó, pero no se pudo leer. */
export type PhoneRequestReason = 'sin_contenido' | 'sin_descifrar';

type Entry = { value: unknown; wait: Promise<boolean> | null; settle: (askPhone: boolean) => void };

/**
 * Decide cuándo se le pide al teléfono vinculado un mensaje que no llegó bien. Cada pedido despierta a
 * WhatsApp en el teléfono, que muestra «sincronización completada» (WhiskeySockets/Baileys#2591).
 *
 * Baileys consulta esta memoria (`placeholderResendCache`) antes de pedirlo: get → set → 2 s → get, y si
 * el segundo get viene vacío no lo pide. Con eso basta para separar los dos casos sin tocar la librería:
 * - Sin contenido (Baileys guarda los datos del mensaje): se pide de inmediato. Es la única forma de
 *   leerlo; así llegan los mensajes de anuncios, y sin el pedido se perdería la clienta.
 * - Sin descifrar (Baileys guarda `true`): también se le pide a quien lo envió, que suele reenviarlo en
 *   segundos. Se le da ese tiempo, y al teléfono se recurre solo si no llegó.
 */
export class PhoneRequests implements CacheStore {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly onRequest: (reason: PhoneRequestReason, id: string) => void,
    private readonly graceMs = RESEND_GRACE_MS,
  ) {}

  async get<T>(id: string): Promise<T> {
    const entry = this.entries.get(id);
    // El tipo de Baileys no contempla una promesa vacía, pero su código sí la espera.
    if (!entry || (entry.wait && !(await entry.wait))) return undefined as T;
    return entry.value as T;
  }

  set<T>(id: string, value: T): void {
    this.del(id);
    if (typeof value === 'object') {
      this.entries.set(id, { value, wait: null, settle: () => {} });
      this.onRequest('sin_contenido', id);
    } else {
      let settle: Entry['settle'] = () => {};
      const wait = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          this.onRequest('sin_descifrar', id);
          resolve(true);
        }, this.graceMs);
        timer.unref();
        settle = (askPhone) => {
          clearTimeout(timer);
          resolve(askPhone);
        };
      });
      this.entries.set(id, { value, wait, settle });
    }
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.del(oldest);
    }
  }

  /** Llegó el contenido (o Baileys terminó con él): ya no hace falta pedirlo al teléfono. */
  del(id: string): void {
    const entry = this.entries.get(id);
    this.entries.delete(id);
    entry?.settle(false);
  }

  flushAll(): void {
    for (const id of [...this.entries.keys()]) this.del(id);
  }
}
