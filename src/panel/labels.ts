/** Textos visibles del panel para estados internos. */

export const RUN_STATUS: Record<string, string> = {
  running: 'Recibiendo la secuencia',
  waiting_reply: 'Esperando su respuesta',
  waiting_payment: 'Esperando aporte',
  asking_when: 'Preguntando cuándo paga',
  paid: 'Pagado',
  lost: 'No le interesa',
  completed: 'Terminado',
  cancelled: 'Cerrado',
};

export const END_REASON: Record<string, string> = {
  reinicio: 'volvió a escribir el disparador',
  pausa: 'el bot estaba pausado',
  atraso: 'un envío venció con el bot apagado',
  fusion_contacto: 'contacto duplicado fusionado',
  sin_respuesta: 'no respondió',
  error: 'falló un envío',
  secuencia_terminada: 'terminó la secuencia',
  no_me_interesa: 'dijo que no le interesa',
  dijo_que_no: 'dijo que no',
  salida: 'escribió una palabra de salida',
};

/** "Cerrado · no respondió": estado de la ejecución con el motivo cuando aporta. */
export function runLabel(status: string, reason: string | null): string {
  const base = RUN_STATUS[status] ?? status;
  return status === 'cancelled' && reason ? `${base} · ${END_REASON[reason] ?? reason}` : base;
}

export const SENT_BY: Record<string, string> = {
  contact: 'Clienta',
  flow: 'Flujo',
  ai: 'IA',
  human: 'Escrito por ti',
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

/** Entrega de un mensaje enviado. */
export const DELIVERY: Record<string, string> = { sent: 'Enviado', delivered: 'Entregado', read: 'Leído', failed: 'No se entregó' };
