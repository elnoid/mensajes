import { afterEach, describe, expect, it } from 'vitest';
import { setPause } from '../../src/db/repos/chat-state.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { findContactByPhone } from '../../src/db/repos/contacts.js';
import { listJobs } from '../../src/db/repos/jobs.js';
import { listRuns } from '../../src/db/repos/runs.js';
import { FlowSchema } from '../../src/flows/schema.js';
import { isExitWord } from '../../src/flows/normalize.js';
import { costuraFlow, makeDataDir } from '../fixtures.js';
import { CLIENTA, setup } from '../helpers.js';

const MIN = 60_000;
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

async function iniciar(words: string[] = ['Salir', 'no quiero más']) {
  const d = makeDataDir(['ventas'], { silencio: null });
  cleanups.push(d.cleanup);
  const s = setup({ dataDir: d.dataDir });
  createConnection(s.db, 'ventas', 'ventas');
  await s.manager.start('ventas');
  const row = s.manager.engine('ventas')!.activeFlow('costura')!;
  const def = { ...costuraFlow().definition, exit_words: words };
  s.db.prepare('UPDATE flows SET definition_json = ?, hash = ? WHERE id = ?').run(JSON.stringify(def), 'editado', row.id);
  (s.manager.engine('ventas') as unknown as { definitions: Map<number, unknown> }).definitions.clear();
  const a = s.adapter('ventas');
  const escribe = (text: string) => a.simulateMessage({ contact: CLIENTA, text, pushName: 'Ana' });
  const contacto = () => findContactByPhone(s.db, 'ventas', CLIENTA.phone)!;
  const run = () => listRuns(s.db, 'ventas', contacto().id).at(-1)!;
  const terminado = async () => {
    const enviados = a.sent.length;
    expect(run()).toMatchObject({ status: 'cancelled', end_reason: 'salida' });
    expect(listJobs(s.db, 'ventas', { runId: run().id }).some((j) => j.status === 'pending')).toBe(false);
    await s.advance(3 * 24 * 60 * MIN);
    expect(a.sent).toHaveLength(enviados);
  };
  return { ...s, a, escribe, contacto, run, terminado };
}

describe('palabra de salida', () => {
  it('compara el mensaje completo, sin mayúsculas, tildes ni signos', () => {
    expect(['salir', ' ¡SALIR! 🙏', 'Sálir.'].every((t) => isExitWord(t, ['Salir']))).toBe(true);
    expect(['quiero salir adelante', 'salir?? no', '🙏', undefined].some((t) => isExitWord(t, ['Salir', '🙏']))).toBe(false);
    expect(FlowSchema.safeParse({ ...costuraFlow().definition, exit_words: ['🙏'] }).success).toBe(false);
  });

  it('termina el flujo en plena secuencia', async () => {
    const t = await iniciar();
    await t.escribe('Quiero coser');
    await t.advance(3_000);
    expect(t.run().status).toBe('running');
    await t.escribe('Salir!');
    await t.terminado();
  });

  it('termina mientras espera su respuesta o el comprobante; otra frase no', async () => {
    const t = await iniciar();
    await t.escribe('Quiero coser');
    await t.advance(20_000);
    expect(t.run().status).toBe('waiting_reply');
    await t.escribe('no quiero mas');
    await t.terminado();

    await t.escribe('Quiero coser'); // puede volver a empezar
    await t.advance(8_000);
    await t.escribe('quiero salir adelante');
    await t.advance(30_000);
    expect(t.run().status).toBe('waiting_payment');
    await t.escribe('salir');
    await t.terminado();
  });

  it('vale también con el bot pausado', async () => {
    const t = await iniciar();
    await t.escribe('Quiero coser');
    await t.advance(8_000);
    await t.escribe('sí');
    await t.advance(30_000);
    setPause(t.db, 'ventas', t.contacto().id, new Date(t.clock.now().getTime() + 5 * MIN), 'panel', t.clock.now());
    await t.escribe('salir');
    await t.terminado();
  });

  it('sin palabras de salida, «salir» es un mensaje más', async () => {
    const t = await iniciar([]);
    await t.escribe('Quiero coser');
    await t.advance(20_000);
    await t.escribe('salir');
    expect(t.run().status).not.toBe('cancelled');
  });
});
