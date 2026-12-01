import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { ClaudeService } from './claude.js';
import { evaluateReceipt } from './receipt-rules.js';
import type { ReceiptData, ReceiptInput, ReceiptReader, ReceiptVerdict } from './types.js';

export const RECEIPT_SYSTEM = `Transcribes comprobantes de transferencias bancarias chilenas: capturas de apps de bancos, Mercado Pago, Tenpo, MACH, etc., o comprobantes en PDF.
No decides si el pago es válido: solo copias lo que se ve.

- is_receipt: true si la imagen o documento es un comprobante de transferencia o pago; false si es otra cosa (una foto, un sticker, una captura de chat, etc.).
- successful: true si indica que la transferencia fue exitosa o realizada; false si dice rechazada, pendiente o fallida; null si no lo indica.
- Datos del DESTINATARIO (quien recibe el dinero), nunca de quien envía: recipient_name, recipient_rut (con dígito verificador, tal como aparece), recipient_bank, recipient_account (número de cuenta).
- amount: monto en pesos chilenos como número entero, sin puntos ni signo ($15.000 → 15000).
- date: fecha de la transferencia como aparece.
- operation_number: número de operación, comprobante, folio o transacción.
- Si un dato no se ve, null. No inventes ni completes datos.`;

const ReceiptSchema = z.object({
  is_receipt: z.boolean(),
  successful: z.boolean().nullable(),
  recipient_name: z.string().nullable(),
  recipient_rut: z.string().nullable(),
  recipient_bank: z.string().nullable(),
  recipient_account: z.string().nullable(),
  amount: z.number().nullable(),
  date: z.string().nullable(),
  operation_number: z.string().nullable(),
});

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

/** Bloque de contenido para Claude: imagen o PDF en base64. null si el tipo no se puede leer. */
export function mediaBlock(media: { data: Buffer; mimetype: string }): Anthropic.ContentBlockParam | null {
  const type = media.mimetype.split(';')[0]!.trim().toLowerCase();
  const data = media.data.toString('base64');
  if (type === 'application/pdf') {
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } };
  }
  if ((IMAGE_TYPES as readonly string[]).includes(type)) {
    return { type: 'image', source: { type: 'base64', media_type: type as ImageType, data } };
  }
  return null;
}

/** Comprobantes: Claude transcribe y evaluateReceipt decide. Si la IA no responde, queda dudoso. */
export class ClaudeReceiptReader implements ReceiptReader {
  constructor(private readonly ai: ClaudeService) {}

  async read(input: ReceiptInput): Promise<ReceiptVerdict> {
    const block = input.media ? mediaBlock(input.media) : null;
    if (!block) return { status: 'doubtful', reason: 'no se pudo descargar o leer el archivo' };
    const out = await this.ai.run(
      { connectionId: input.connectionId, contactId: input.contactId },
      {
        kind: 'receipt',
        system: RECEIPT_SYSTEM,
        content: [
          block,
          { type: 'text', text: `Transcribe este archivo.${input.caption ? ` Texto que lo acompaña: ${input.caption}` : ''}` },
        ],
        schema: ReceiptSchema,
        effort: 'medium',
        maxTokens: 4000,
      },
    );
    if (!out) return { status: 'doubtful', reason: 'la IA no pudo leer el comprobante' };
    const data: ReceiptData = {
      isReceipt: out.is_receipt,
      successful: out.successful,
      recipientName: out.recipient_name,
      recipientRut: out.recipient_rut,
      recipientBank: out.recipient_bank,
      recipientAccount: out.recipient_account,
      amount: out.amount === null ? null : Math.round(out.amount),
      date: out.date,
      operationNumber: out.operation_number,
    };
    return evaluateReceipt(data, input.account);
  }
}
