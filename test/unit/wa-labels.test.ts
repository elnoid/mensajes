import { describe, expect, it } from 'vitest';
import { findLabel, labelDisplayName, labelKey, nextLabelId } from '../../src/whatsapp/labels.js';

describe('etiquetas de WhatsApp Business', () => {
  const labels = [
    { id: '1', name: 'Nuevo cliente', deleted: false },
    { id: '3', name: 'Pago pendiente', deleted: false },
    { id: '4', name: 'Pagado', deleted: false },
    { id: '7', name: 'Revisar', deleted: true },
  ];

  it('encuentra la etiqueta sin importar mayúsculas, tildes, género ni plural', () => {
    expect(labelKey('  Pagadas ')).toBe(labelKey('pagado'));
    expect(findLabel(labels, 'pagado')?.id).toBe('4');
    expect(findLabel(labels, 'PAGADA')?.id).toBe('4');
    expect(findLabel(labels, 'pago pendiente')?.id).toBe('3');
    expect(findLabel(labels, 'pagó')).toBeUndefined();
  });

  it('no usa etiquetas borradas', () => {
    expect(findLabel(labels, 'revisar')).toBeUndefined();
  });

  it('una etiqueta nueva toma el siguiente id y el nombre con mayúscula', () => {
    expect(nextLabelId(labels)).toBe('8');
    expect(nextLabelId([])).toBe('1');
    expect(labelDisplayName('pagado')).toBe('Pagado');
  });
});
