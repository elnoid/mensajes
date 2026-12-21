import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Webhook de la API oficial de WhatsApp (Cloud API de Meta). Meta envía un POST por cada mensaje
 * recibido, estado de entrega o eco; cada aviso trae el `phone_number_id` del número, y el hub lo
 * reparte al adaptador de ese número. Una sola app de Meta (un App Secret) para todo el servidor.
 */

/** Firma `X-Hub-Signature-256: sha256=<hex>`: HMAC-SHA256 del cuerpo crudo con el App Secret. */
export function validSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !appSecret) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!m) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(m[1]!, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function signBody(rawBody: Buffer | string, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

const MediaSchema = z
  .object({ id: z.string(), mime_type: z.string().optional(), caption: z.string().optional(), filename: z.string().optional(), voice: z.boolean().optional() })
  .passthrough();

export const CloudMessageSchema = z
  .object({
    from: z.string().optional(),
    to: z.string().optional(),
    id: z.string(),
    timestamp: z.string().optional(),
    type: z.string(),
    text: z.object({ body: z.string() }).passthrough().optional(),
    image: MediaSchema.optional(),
    document: MediaSchema.optional(),
    audio: MediaSchema.optional(),
    video: MediaSchema.optional(),
    sticker: MediaSchema.optional(),
    button: z.object({ text: z.string().optional() }).passthrough().optional(),
    interactive: z
      .object({
        button_reply: z.object({ title: z.string().optional() }).passthrough().optional(),
        list_reply: z.object({ title: z.string().optional() }).passthrough().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type CloudMessage = z.infer<typeof CloudMessageSchema>;

const StatusSchema = z
  .object({
    id: z.string().optional(),
    status: z.string().optional(),
    recipient_id: z.string().optional(),
    errors: z.array(z.object({ code: z.number().optional(), title: z.string().optional(), message: z.string().optional() }).passthrough()).optional(),
  })
  .passthrough();

export const CloudValueSchema = z
  .object({
    metadata: z.object({ phone_number_id: z.string(), display_phone_number: z.string().optional() }).passthrough(),
    contacts: z.array(z.object({ wa_id: z.string().optional(), profile: z.object({ name: z.string().optional() }).passthrough().optional() }).passthrough()).optional(),
    messages: z.array(z.unknown()).optional(),
    /** Coexistencia: mensajes que la dueña escribió desde la app WhatsApp Business. */
    message_echoes: z.array(z.unknown()).optional(),
    statuses: z.array(StatusSchema).optional(),
  })
  .passthrough();

export type CloudValue = z.infer<typeof CloudValueSchema>;

const PayloadSchema = z
  .object({
    object: z.string(),
    entry: z.array(
      z
        .object({
          changes: z.array(z.object({ field: z.string(), value: z.unknown() }).passthrough()).default([]),
        })
        .passthrough(),
    ),
  })
  .passthrough();

/** Lo que recibe el adaptador de un número: el tipo de aviso y su contenido. */
export type CloudWebhookHandler = (field: string, value: CloudValue) => Promise<void>;

export type DispatchResult = { delivered: number; unknownNumbers: string[]; invalid: number };

/** Reparte los avisos del webhook al adaptador de cada número (por `phone_number_id`). */
export class CloudWebhookHub {
  private readonly handlers = new Map<string, CloudWebhookHandler>();

  register(phoneNumberId: string, handler: CloudWebhookHandler): void {
    this.handlers.set(phoneNumberId, handler);
  }

  unregister(phoneNumberId: string, handler?: CloudWebhookHandler): void {
    if (!handler || this.handlers.get(phoneNumberId) === handler) this.handlers.delete(phoneNumberId);
  }

  has(phoneNumberId: string): boolean {
    return this.handlers.has(phoneNumberId);
  }

  async dispatch(body: unknown): Promise<DispatchResult> {
    const out: DispatchResult = { delivered: 0, unknownNumbers: [], invalid: 0 };
    const parsed = PayloadSchema.safeParse(body);
    if (!parsed.success || parsed.data.object !== 'whatsapp_business_account') {
      out.invalid += 1;
      return out;
    }
    for (const entry of parsed.data.entry) {
      for (const change of entry.changes) {
        const value = CloudValueSchema.safeParse(change.value);
        if (!value.success) {
          out.invalid += 1;
          continue;
        }
        const id = value.data.metadata.phone_number_id;
        const handler = this.handlers.get(id);
        if (!handler) {
          if (!out.unknownNumbers.includes(id)) out.unknownNumbers.push(id);
          continue;
        }
        await handler(change.field, value.data);
        out.delivered += 1;
      }
    }
    return out;
  }
}
