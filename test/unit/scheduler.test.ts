import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/core/clock.js';
import { formatLocalShort, localDayAt, zonedToUtc } from '../../src/core/time.js';
import { openDatabase } from '../../src/db/database.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { upsertContact } from '../../src/db/repos/contacts.js';
import { claimJob, getJob, insertJob, type JobRow } from '../../src/db/repos/jobs.js';
import { applyQuiet, isQuiet, quietEnd } from '../../src/scheduler/quiet.js';
import { Scheduler } from '../../src/scheduler/scheduler.js';
import { silentLog } from '../helpers.js';

const STGO = { start: '22:00', end: '09:00', timeZone: 'America/Santiago' };

describe('horas en America/Santiago', () => {
  it('convierte hora local a UTC con y sin horario de verano', () => {
    // Diciembre: verano (UTC-3). Julio: invierno (UTC-4).
    expect(zonedToUtc(2026, 12, 1, 9, 0, 'America/Santiago').toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect(zonedToUtc(2026, 7, 1, 9, 0, 'America/Santiago').toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(localDayAt(new Date('2026-12-01T02:00:00Z'), 1, 10, 0, 'America/Santiago').toISOString()).toBe(
      '2026-12-01T13:00:00.000Z',
    );
    expect(formatLocalShort(new Date('2026-12-02T18:30:00Z'), 'America/Santiago')).toBe('02-12 15:30');
  });
});

describe('horario de silencio 22:00–09:00', () => {
  it('detecta silencio en hora local', () => {
    expect(isQuiet(new Date('2026-12-02T00:59:00Z'), STGO)).toBe(false); // 21:59
    expect(isQuiet(new Date('2026-12-02T01:00:00Z'), STGO)).toBe(true); // 22:00
    expect(isQuiet(new Date('2026-12-02T11:59:00Z'), STGO)).toBe(true); // 08:59
    expect(isQuiet(new Date('2026-12-02T12:00:00Z'), STGO)).toBe(false); // 09:00
  });

  it('corre los envíos "defer" a las 09:00 y respeta "always" y "exact"', () => {
    const noche = new Date('2026-12-02T02:30:00Z'); // 23:30 del 1-dic local
    const madrugada = new Date('2026-12-02T07:00:00Z'); // 04:00 del 2-dic local
    expect(quietEnd(noche, STGO).toISOString()).toBe('2026-12-02T12:00:00.000Z');
    expect(applyQuiet(madrugada, 'defer', STGO).toISOString()).toBe('2026-12-02T12:00:00.000Z');
    expect(applyQuiet(noche, 'always', STGO)).toBe(noche);
    expect(applyQuiet(noche, 'exact', STGO)).toBe(noche);
    expect(applyQuiet(noche, 'defer', null)).toBe(noche);
  });
});

describe('programador', () => {
  function setup() {
    const db = openDatabase(':memory:');
    createConnection(db, 'c1', 'C1');
    createConnection(db, 'c2', 'C2');
    const contact = upsertContact(db, 'c1', { lid: '1' });
    const other = upsertContact(db, 'c2', { lid: '1' });
    const clock = new FakeClock('2026-12-01T15:00:00Z');
    const ran: string[] = [];
    let fail = 0;
    const scheduler = new Scheduler({
      db, connectionId: 'c1', clock, log: silentLog, retryDelayMs: 1000,
      handler: async (job: JobRow) => {
        if (fail > 0) {
          fail -= 1;
          throw new Error('falla');
        }
        ran.push(job.dedupe_key);
      },
    });
    const add = (key: string, offsetMs: number, conn = 'c1') =>
      insertJob(db, {
        connectionId: conn, contactId: conn === 'c1' ? contact.id : other.id, flowRunId: null, kind: 'step',
        runAt: new Date(clock.now().getTime() + offsetMs), quietPolicy: 'always', dedupeKey: key,
      })!;
    return { db, clock, scheduler, ran, add, setFail: (n: number) => (fail = n) };
  }

  it('ejecuta solo lo vencido, en orden, y solo de su conexión', async () => {
    const { clock, scheduler, ran, add } = setup();
    add('b', 2000);
    add('a', 1000);
    add('otra', 0, 'c2');
    expect(await scheduler.runDue()).toBe(0);
    clock.advance(2000);
    expect(await scheduler.runDue()).toBe(2);
    expect(ran).toEqual(['a', 'b']);
    expect(await scheduler.runDue()).toBe(0);
  });

  it('dos pasadas simultáneas no ejecutan dos veces el mismo job', async () => {
    const { scheduler, ran, add } = setup();
    add('a', 0);
    await Promise.all([scheduler.runDue(), scheduler.runDue()]);
    expect(ran).toEqual(['a']);
  });

  it('reintenta con espera y marca failed al agotar intentos', async () => {
    const { db, clock, scheduler, add, setFail } = setup();
    const id = add('a', 0);
    setFail(5);
    await scheduler.runDue();
    expect(getJob(db, 'c1', id)).toMatchObject({ status: 'pending', attempts: 1 });
    clock.advance(1000);
    await scheduler.runDue();
    clock.advance(2000);
    await scheduler.runDue();
    expect(getJob(db, 'c1', id)).toMatchObject({ status: 'failed', attempts: 3, last_error: 'falla' });
  });

  it('recupera jobs que quedaron a medias por un reinicio', async () => {
    const { db, clock, scheduler, ran, add } = setup();
    const id = add('a', 0);
    claimJob(db, 'c1', id, clock.now()); // el proceso murió mientras lo ejecutaba
    expect(await scheduler.runDue()).toBe(0);
    expect(scheduler.recover()).toBe(1);
    await scheduler.runDue();
    expect(ran).toEqual(['a']);
  });
});
