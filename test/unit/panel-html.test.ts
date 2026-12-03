import { describe, expect, it } from 'vitest';
import { humanize } from '../../src/panel/board.js';
import { fmtDay, fmtShort, whatsappText } from '../../src/panel/html.js';
import { colorIndex, initials } from '../../src/panel/icons.js';

describe('formato del panel', () => {
  it('aplica *negrita*, _cursiva_ y ~tachado~ de WhatsApp sin dejar pasar HTML', () => {
    expect(whatsappText('Hola *Ana*, es _gratis_ ~no~').value).toBe('Hola <strong>Ana</strong>, es <em>gratis</em> <s>no</s>');
    expect(whatsappText('<b>*x*</b>').value).toBe('&lt;b&gt;*x*&lt;/b&gt;');
    expect(whatsappText('2 * 3 * 4').value).toBe('2 * 3 * 4');
    expect(whatsappText('archivo_de_prueba.pdf').value).toBe('archivo_de_prueba.pdf');
    expect(whatsappText('*<script>*').value).toBe('<strong>&lt;script&gt;</strong>');
  });

  it('fechas cortas: hoy, ayer, mañana y días con nombre', () => {
    const now = new Date('2026-12-03T15:00:00Z'); // 12:00 en Santiago
    expect(fmtShort('2026-12-04T13:00:00Z', now)).toBe('mañana 10:00');
    expect(fmtShort('2026-12-02T13:00:00Z', now)).toBe('ayer 10:00');
    expect(fmtDay('2026-12-03T13:00:00Z', now)).toBe('Hoy');
    expect(fmtDay('2026-12-01T13:00:00Z', now)).toBe('martes 1 de diciembre');
  });

  it('iniciales, colores estables y nombres de pasos legibles', () => {
    expect(initials('Costura (demo)')).toBe('CO');
    expect(initials('Ana Pérez')).toBe('AP');
    expect(initials('Eli 🌸')).toBe('EL');
    expect(initials('')).toBe('?');
    expect(colorIndex('costura')).toBe(colorIndex('costura'));
    expect(humanize('te_lo_mando')).toBe('Te lo mando');
  });
});

describe('gráfico de columnas', () => {
  it('marcas del eje redondas y alturas en porcentaje del máximo del eje', async () => {
    const { columnChart, niceTicks } = await import('../../src/panel/charts.js');
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(1)).toEqual([0, 1]);
    expect(niceTicks(3)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(7)).toEqual([0, 5, 10]);
    expect(niceTicks(12)).toEqual([0, 5, 10, 15]);
    const out = columnChart({
      id: 'x', title: 'T', total: '6', valueLabel: 'V', empty: 'vacío',
      columns: [
        { label: 'a', longLabel: 'día <a>', value: 2, detail: '2' },
        { label: 'b', longLabel: 'día b', value: 4, detail: '4' },
      ],
    }).value;
    expect(out).toContain('barra alto-50'); // 2 de 4 (eje 0, 2, 4)
    expect(out).toContain('barra alto-100');
    expect(out.match(/class="valor"/g)).toHaveLength(1); // solo el máximo lleva número
    expect(out).toContain('día &lt;a&gt;');
  });
});
