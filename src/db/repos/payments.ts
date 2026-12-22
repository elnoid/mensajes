import { type DB, nowIso } from '../database.js';

export type PaymentStatus = 'valid' | 'doubtful' | 'not_receipt';

export type NewPayment = {
  connectionId: string;
  contactId: number;
  flowRunId: number | null;
  waMessageId: string;
  amount?: number | null;
  recipientRut?: string | null;
  recipientName?: string | null;
  bank?: string | null;
  operationNumber?: string | null;
  receiptDate?: string | null;
  recipientMatch?: string | null;
  status: PaymentStatus;
  reason?: string | null;
  raw?: unknown;
  at: Date;
};

export type PaymentRow = {
  id: number;
  connection_id: string;
  contact_id: number;
  flow_run_id: number | null;
  wa_message_id: string;
  amount: number | null;
  recipient_rut: string | null;
  operation_number: string | null;
  recipient_match: string | null;
  status: PaymentStatus;
  reason: string | null;
  created_at: string;
};

export function insertPayment(db: DB, p: NewPayment): number {
  const info = db
    .prepare(
      `INSERT INTO payments (connection_id, contact_id, flow_run_id, wa_message_id, amount, recipient_rut, recipient_name,
       bank, operation_number, receipt_date, recipient_match, status, reason, raw_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      p.connectionId,
      p.contactId,
      p.flowRunId,
      p.waMessageId,
      p.amount ?? null,
      p.recipientRut ?? null,
      p.recipientName ?? null,
      p.bank ?? null,
      p.operationNumber ?? null,
      p.receiptDate ?? null,
      p.recipientMatch ?? null,
      p.status,
      p.reason ?? null,
      p.raw === undefined ? null : JSON.stringify(p.raw),
      nowIso(p.at),
    );
  return Number(info.lastInsertRowid);
}

/** Un pago válido con el mismo número de operación de OTRO contacto (comprobante reutilizado). */
export function findOperationUsedByOther(
  db: DB,
  connectionId: string,
  operationNumber: string,
  contactId: number,
): PaymentRow | undefined {
  return db
    .prepare(
      `SELECT * FROM payments WHERE connection_id = ? AND operation_number = ? AND contact_id <> ? AND status = 'valid'
       ORDER BY id LIMIT 1`,
    )
    .get(connectionId, operationNumber, contactId) as PaymentRow | undefined;
}

export function listPayments(db: DB, connectionId: string, contactId?: number): PaymentRow[] {
  return db
    .prepare('SELECT * FROM payments WHERE connection_id = ? AND (? IS NULL OR contact_id = ?) ORDER BY id')
    .all(connectionId, contactId ?? null, contactId ?? null) as PaymentRow[];
}

/** Comprobante aprobado a mano: el pago leído de ese mensaje pasa a válido (conserva el día en que llegó). */
export function approvePayment(db: DB, connectionId: string, id: number, amount: number | null, reason: string): void {
  db.prepare(`UPDATE payments SET status = 'valid', amount = COALESCE(?, amount), reason = ? WHERE connection_id = ? AND id = ?`).run(
    amount,
    reason,
    connectionId,
    id,
  );
}
