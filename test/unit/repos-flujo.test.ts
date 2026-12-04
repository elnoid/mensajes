import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/database.js';
import { getChatState, isPaused, setPause } from '../../src/db/repos/chat-state.js';
import { createConnection } from '../../src/db/repos/connections.js';
import { listRecentContacts, upsertContact } from '../../src/db/repos/contacts.js';
import { upsertFlowVersion } from '../../src/db/repos/flows.js';
import { createPanelUser } from '../../src/db/repos/panel-users.js';
import { cancelRunJobs, claimJob, insertJob, listJobs } from '../../src/db/repos/jobs.js';
import { insertMessage } from '../../src/db/repos/messages.js';
import { createRun, getActiveRun, listRuns } from '../../src/db/repos/runs.js';
import { addTag, listContactTags } from '../../src/db/repos/tags.js';

const T = new Date('2026-12-01T15:00:00Z');

function base() {
  const db = openDatabase(':memory:');
  createConnection(db, 'c1', 'C1');
  createConnection(db, 'c2', 'C2');
  return db;
}

describe('repositorios del motor de flujo', () => {
  it('versiona un flujo solo cuando cambia su contenido', () => {
    const db = base();
    const v1 = upsertFlowVersion(db, null, 'costura', '{"a":1}', 'h1');
    expect(upsertFlowVersion(db, null, 'costura', '{"a":1}', 'h1').id).toBe(v1.id);
    const v2 = upsertFlowVersion(db, null, 'costura', '{"a":2}', 'h2');
    expect(v2).toMatchObject({ version: 2, active: 1 });
    const ana = createPanelUser(db, { username: 'ana', name: 'Ana', passwordHash: 'x', status: 'active', at: T });
    expect(upsertFlowVersion(db, ana.id, 'costura', '{"a":1}', 'h1').version).toBe(1);
  });

  it('permite una sola ejecución activa por contacto', () => {
    const db = base();
    const flow = upsertFlowVersion(db, null, 'costura', '{}', 'h');
    const c = upsertContact(db, 'c1', { lid: '1' });
    createRun(db, { connectionId: 'c1', contactId: c.id, flowId: flow.id, flowVersion: 1, sequence: 'inicio', at: T });
    expect(() =>
      createRun(db, { connectionId: 'c1', contactId: c.id, flowId: flow.id, flowVersion: 1, sequence: 'inicio', at: T }),
    ).toThrow();
  });

  it('agenda jobs de forma idempotente y solo un ejecutor puede tomarlos', () => {
    const db = base();
    const c = upsertContact(db, 'c1', { lid: '1' });
    const job = { connectionId: 'c1', contactId: c.id, flowRunId: null, kind: 'step' as const, runAt: T, quietPolicy: 'always' as const, dedupeKey: 'k1' };
    const id = insertJob(db, job)!;
    expect(insertJob(db, job)).toBeUndefined();
    expect(claimJob(db, 'c1', id, T)).toBe(true);
    expect(claimJob(db, 'c1', id, T)).toBe(false);
    expect(claimJob(db, 'c2', id, T)).toBe(false);
  });

  it('al fusionar contactos mueve pausa, etiquetas, ejecuciones y jobs', () => {
    const db = base();
    const flow = upsertFlowVersion(db, null, 'costura', '{}', 'h');
    const porTelefono = upsertContact(db, 'c1', { phone: '56911111111' });
    setPause(db, 'c1', porTelefono.id, new Date(T.getTime() + 3600_000), 'yo', T);
    addTag(db, 'c1', porTelefono.id, 'revisar', T);
    const run = createRun(db, { connectionId: 'c1', contactId: porTelefono.id, flowId: flow.id, flowVersion: 1, sequence: 'inicio', at: T });
    insertJob(db, { connectionId: 'c1', contactId: porTelefono.id, flowRunId: run.id, kind: 'followup', runAt: T, quietPolicy: 'defer', dedupeKey: 'f' });

    const porLid = upsertContact(db, 'c1', { lid: '111' });
    const fusionado = upsertContact(db, 'c1', { lid: '111', phone: '56911111111' });
    expect(fusionado.id).toBe(porLid.id);
    expect(isPaused(db, 'c1', fusionado.id, T)).toBe(true);
    expect(getChatState(db, 'c1', porTelefono.id)).toBeUndefined();
    expect(listContactTags(db, 'c1', fusionado.id)).toEqual(['revisar']);
    expect(getActiveRun(db, 'c1', fusionado.id)?.id).toBe(run.id);
    expect(listJobs(db, 'c1', { runId: run.id })[0]?.contact_id).toBe(fusionado.id);
  });

  it('si ambos contactos tenían ejecución activa, conserva la del LID', () => {
    const db = base();
    const flow = upsertFlowVersion(db, null, 'costura', '{}', 'h');
    const tel = upsertContact(db, 'c1', { phone: '56911111111' });
    const lid = upsertContact(db, 'c1', { lid: '111' });
    const mk = (contactId: number) =>
      createRun(db, { connectionId: 'c1', contactId, flowId: flow.id, flowVersion: 1, sequence: 'inicio', at: T });
    const r1 = mk(tel.id);
    const r2 = mk(lid.id);
    insertJob(db, { connectionId: 'c1', contactId: tel.id, flowRunId: r1.id, kind: 'step', runAt: T, quietPolicy: 'always', dedupeKey: 'x' });
    upsertContact(db, 'c1', { lid: '111', phone: '56911111111' });
    expect(getActiveRun(db, 'c1', lid.id)?.id).toBe(r2.id);
    expect(listRuns(db, 'c1', lid.id).map((r) => r.status)).toEqual(['cancelled', 'running']);
    expect(listJobs(db, 'c1', { runId: r1.id })[0]?.status).toBe('cancelled');
    expect(cancelRunJobs(db, 'c1', r1.id, T)).toBe(0);
  });

  it('lista los contactos más recientes y los pausados', () => {
    const db = base();
    const names = ['Ana', 'Bea', 'Caro'];
    names.forEach((name, i) => {
      const c = upsertContact(db, 'c1', { lid: String(i + 1), phone: `5691111111${i}` }, name);
      insertMessage(db, {
        connectionId: 'c1', contactId: c.id, waMessageId: `m${i}`, direction: 'in', type: 'text',
        body: 'hola', sentBy: 'contact', waTimestamp: new Date(T.getTime() + i * 1000),
      });
      if (name === 'Ana') setPause(db, 'c1', c.id, new Date(T.getTime() + 60_000), 'yo', T);
    });
    expect(listRecentContacts(db, 'c1', 2).map((c) => c.name)).toEqual(['Caro', 'Bea']);
    expect(listRecentContacts(db, 'c1', 5, T).map((c) => c.name)).toEqual(['Ana']);
    expect(listRecentContacts(db, 'c1', 5, new Date(T.getTime() + 120_000))).toEqual([]);
    expect(listRecentContacts(db, 'c2', 5)).toEqual([]);
  });

  it('las etiquetas son por conexión e idempotentes', () => {
    const db = base();
    const a = upsertContact(db, 'c1', { lid: '1' });
    addTag(db, 'c1', a.id, 'pagado', T);
    addTag(db, 'c1', a.id, 'pagado', T);
    expect(listContactTags(db, 'c1', a.id)).toEqual(['pagado']);
    expect(db.prepare("SELECT COUNT(*) n FROM tags WHERE connection_id = 'c2'").get()).toEqual({ n: 0 });
  });
});
