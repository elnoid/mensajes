import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from '../../src/db/database.js';
import { type ConnectionRow, createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
import { upsertFlowVersion } from '../../src/db/repos/flows.js';
import { insertPayment } from '../../src/db/repos/payments.js';
import { createRun } from '../../src/db/repos/runs.js';
import { getSalesGoal, parseGoalValue, setSalesGoal } from '../../src/db/repos/sales-goals.js';
import { salesAlerts } from '../../src/panel/alerts.js';

const NOW = new Date('2026-12-16T18:00:00Z');
const H = 3_600_000;

describe('meta del día', () => {
  it('lee montos con puntos de miles, ventas enteras y ROAS con coma', () => {
    expect(parseGoalValue('monto', '$150.000')).toBe(150000);
    expect(parseGoalValue('monto', '150000')).toBe(150000);
    expect(parseGoalValue('monto', '150.00')).toBeNull();
    expect(parseGoalValue('monto', '0')).toBeNull();
    expect(parseGoalValue('ventas', '20')).toBe(20);
    expect(parseGoalValue('ventas', '2,5')).toBeNull();
    expect(parseGoalValue('roas', '2,5')).toBe(2.5);
    expect(parseGoalValue('roas', '3')).toBe(3);
    expect(parseGoalValue('roas', '101')).toBeNull();
    expect(parseGoalValue('roas', 'abc')).toBeNull();
  });

  it('una meta por cuenta; null la quita', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    expect(getSalesGoal(db, null)).toBeNull();
    setSalesGoal(db, null, { kind: 'monto', value: 100000 }, null, NOW);
    setSalesGoal(db, null, { kind: 'ventas', value: 12 }, null, NOW);
    expect(getSalesGoal(db, null)).toEqual({ kind: 'ventas', value: 12 });
    setSalesGoal(db, null, null, null, NOW);
    expect(getSalesGoal(db, null)).toBeNull();
    expect(() => setSalesGoal(db, null, { kind: 'roas', value: 0 }, null, NOW)).toThrow(RangeError);
  });
});

describe('avisos del resumen', () => {
  function world() {
    const db = openDatabase(':memory:');
    migrate(db);
    const conn = createConnection(db, 'ventas', 'Ventas');
    const otra = createConnection(db, 'otra', 'Otra');
    const flow = upsertFlowVersion(db, null, 'costura', '{}', 'h1');
    let n = 0;
    const arrive = (at: Date, paidAt?: Date) => {
      n += 1;
      const contact = upsertContact(db, 'ventas', { phone: `5691000${String(n).padStart(4, '0')}` });
      const run = createRun(db, { connectionId: 'ventas', contactId: contact.id, flowId: flow.id, flowVersion: 1, sequence: 'inicio', at });
      if (paidAt) {
        insertPayment(db, { connectionId: 'ventas', contactId: contact.id, flowRunId: run.id, waMessageId: `m${n}`, amount: 5000, status: 'valid', at: paidAt });
      }
    };
    return { db, numbers: [conn, otra] as ConnectionRow[], arrive };
  }
  const open = () => 'open';

  it('avisa cuando un número quedó desconectado (no por un corte pasajero)', () => {
    const { db, numbers } = world();
    const status = (id: string) => (id === 'otra' ? 'logged_out' : 'reconnecting');
    const alerts = salesAlerts(db, numbers, status, NOW, 'ventas');
    expect(alerts).toEqual([
      { kind: 'numero_desconectado', text: '«Otra» está desconectado: el bot no responde a nadie en ese número.', href: '/c/otra/numero', action: 'Conectar' },
    ]);
  });

  it('avisa cuando un flujo que vendía lleva 6 horas con llegadas y sin ventas', () => {
    const { db, numbers, arrive } = world();
    // Antes: 12 llegadas y 4 ventas (1 de cada 3).
    for (let i = 0; i < 12; i++) arrive(new Date(NOW.getTime() - (30 + i) * H), i < 4 ? new Date(NOW.getTime() - (29 + i) * H) : undefined);
    // Últimas 6 horas: 6 llegadas, ninguna venta (se esperaban 2).
    for (let i = 0; i < 6; i++) arrive(new Date(NOW.getTime() - (i + 0.5) * H));
    const [alert] = salesAlerts(db, numbers, open, NOW, 'ventas');
    expect(alert).toMatchObject({ kind: 'flujo_sin_ventas', href: '/c/ventas/embudo?flujo=costura' });
    expect(alert!.text).toBe('«costura» lleva 6 horas sin ventas: llegaron 6 clientas y en los 7 días anteriores compraba 1 de cada 3.');
  });

  it('no avisa con pocas llegadas, con una venta reciente o si el flujo casi no vendía', () => {
    const pocas = world();
    for (let i = 0; i < 12; i++) pocas.arrive(new Date(NOW.getTime() - (30 + i) * H), i < 4 ? NOW : undefined);
    // (esas ventas caen dentro de la ventana: hay una venta reciente)
    for (let i = 0; i < 6; i++) pocas.arrive(new Date(NOW.getTime() - (i + 0.5) * H));
    expect(salesAlerts(pocas.db, pocas.numbers, open, NOW, 'ventas')).toEqual([]);

    const floja = world();
    for (let i = 0; i < 40; i++) floja.arrive(new Date(NOW.getTime() - (30 + i) * H), i < 3 ? new Date(NOW.getTime() - 29 * H) : undefined);
    for (let i = 0; i < 6; i++) floja.arrive(new Date(NOW.getTime() - (i + 0.5) * H)); // 3/40 × 6 = 0,45 ventas esperadas
    expect(salesAlerts(floja.db, floja.numbers, open, NOW, 'ventas')).toEqual([]);

    const tranquila = world();
    for (let i = 0; i < 12; i++) tranquila.arrive(new Date(NOW.getTime() - (30 + i) * H), i < 4 ? new Date(NOW.getTime() - 29 * H) : undefined);
    for (let i = 0; i < 4; i++) tranquila.arrive(new Date(NOW.getTime() - (i + 0.5) * H));
    expect(salesAlerts(tranquila.db, tranquila.numbers, open, NOW, 'ventas')).toEqual([]);
  });
});
