/** Textos visibles del panel para estados internos. */

export const RUN_STATUS: Record<string, string> = {
  running: 'Recibiendo la secuencia',
  waiting_reply: 'Esperando su respuesta',
  waiting_payment: 'Esperando aporte',
  asking_when: 'Preguntando cuándo paga',
  paid: 'Pagado',
  lost: 'No le interesa',
  completed: 'Terminado',
  cancelled: 'Cancelado',
};

export const END_REASON: Record<string, string> = {
  reinicio: 'volvió a escribir el disparador',
  pausa: 'el bot estaba pausado',
  atraso: 'un envío venció con el bot apagado',
  fusion_contacto: 'contacto duplicado fusionado',
};

export const SENT_BY: Record<string, string> = {
  contact: 'Clienta',
  flow: 'Flujo',
  ai: 'IA',
  human: 'Desde el teléfono',
  system: 'Sistema',
};

export const JOB_KIND: Record<string, string> = {
  step: 'paso',
  wait_timeout: 'fin de la espera',
  followup: 'seguimiento',
  reminder: 'recordatorio pedido',
  ai_reply: 'respuesta de la IA',
};

export const PAYMENT_STATUS: Record<string, string> = {
  valid: 'válido',
  doubtful: 'dudoso',
  not_receipt: 'no era comprobante',
};

export function messagePreview(type: string, body: string | null): string {
  const b = body?.trim() ?? '';
  switch (type) {
    case 'text':
      return b;
    case 'image':
      return b ? `🖼️ ${b}` : '🖼️ Imagen';
    case 'audio':
      return '🎤 Nota de voz';
    case 'document':
      return `📄 ${b || 'Documento'}`;
    case 'video':
      return '🎬 Video';
    case 'sticker':
      return 'Sticker';
    case 'call':
      return '📞 Llamada rechazada';
    default:
      return b || `[${type}]`;
  }
}
