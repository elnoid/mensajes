import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getActiveAiContext } from '../../src/db/repos/ai-contexts.js';
import { getActiveFlow, listFlowTargets } from '../../src/db/repos/flows.js';
import { listPanelAudit } from '../../src/db/repos/panel-auth.js';
import { findPanelUser } from '../../src/db/repos/panel-users.js';
import { accountDir, accountMediaDir, parseFlowDefinition } from '../../src/flows/loader.js';
import type { FlowDefinition } from '../../src/flows/schema.js';
import { setupGuide } from '../../src/mcp/guide.js';
import { friendlyProblems, newFlow } from '../../src/panel/flow-editor.js';
import { BANCO_PRUEBA } from '../fixtures.js';
import { CLIENTA } from '../helpers.js';
import { browser, conCuentas, connect, env } from './mcp-client.js';

type Saved = { version: number; encendido: boolean; falta_para_encenderlo?: string[] };
type Seen = { version: number; encendido: boolean; definicion: FlowDefinition; datos_de_banco: string; ia: { version_prompt: number; prompt: string | null; responde_en: string[] } };
const userId = (name: string) => findPanelUser(env.db, name)!.id;
const tejido = (extra: Partial<FlowDefinition> = {}) => ({ ...newFlow('tejido', 'Tejido', 'quiero tejer'), ...extra });
const conTexto = (text: string) => tejido({ texts: { bienvenida: text } });

describe('guía para configurar', () => {
  it('su ejemplo es un flujo válido, y se entrega por el MCP y como descarga con la dirección propia', async () => {
    const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(setupGuide('x'))![1]!) as Record<string, unknown>;
    const { flow, issues } = parseFlowDefinition({ ...example, name: 'ejemplo' });
    expect(issues).toEqual([]);
    expect(friendlyProblems(flow!.definition)).toEqual([]);

    await conCuentas();
    const vale = await connect('vale', '/mcp', { write: false });
    expect((await vale.call('ver_guia')).text).toContain('## Formato de un flujo');
    const names = await (await connect('vale')).names();
    const guide = setupGuide('x');
    const mentioned = [...guide.matchAll(/`((?:ver|crear|guardar|revisar|cambiar|probar|encender|volver|configurar|donde)_[a-z_]+)`/g)].map((m) => m[1]!);
    expect(mentioned.length).toBeGreaterThan(8);
    for (const n of mentioned) expect(names).toContain(n);

    const res = await (await browser('vale')).get('/conectar-claude/guia', { host: 'alo.cl' });
    expect(res.headers['content-disposition']).toContain('guia-alo-para-claude.md');
    expect(res.body).toContain('http://alo.cl/mcp');
    expect(res.body).not.toContain('{{DIRECCION_MCP}}');
  });
});

describe('flujos por el MCP', () => {
  it('crea, completa, enciende y el bot responde; todo queda registrado', async () => {
    await conCuentas();
    const { call } = await connect('vale');
    expect((await call('crear_flujo', { nombre: 'Tejido', frase: 'Quiero tejer', numeros: ['ventas'] })).data).toMatchObject({ flujo: 'tejido', encendido: false });
    // «enabled» en la definición no lo enciende.
    const saved = await call('guardar_flujo', { flujo: 'tejido', version_base: 1, definicion: { ...conTexto('¡Hola! Aquí tejemos'), enabled: true } });
    expect(saved.data).toMatchObject({ version: 2, encendido: false });
    const write = async () => {
      const n = env.adapter('ventas').sent.length;
      await env.adapter('ventas').simulateMessage({ contact: CLIENTA, text: 'Hola, quiero tejer' });
      await env.advance(5000);
      return env.adapter('ventas').sent.length - n;
    };
    expect(await write()).toBe(0);
    expect((await call('encender_flujo', { flujo: 'tejido', encender: true })).data).toMatchObject({ encendido: true, funciona_en: ['ventas'] });
    expect(await write()).toBe(1);
    expect((await call('cambiar_textos', { flujo: 'tejido', version_base: 3, textos: { bienvenida: 'Otro saludo' } })).data).toMatchObject({ version: 4, encendido: true });
    // Volver a una versión de cuando estaba apagado no lo apaga.
    expect((await call('volver_version', { flujo: 'tejido', que: 'flujo', version: 2 })).data).toMatchObject({ encendido: true });
    expect((await call('encender_flujo', { flujo: 'tejido', encender: false })).data).toMatchObject({ encendido: false });
    expect(await write()).toBe(0);
    const audit = listPanelAudit(env.db).filter((r) => r.detail_json?.includes('tejido'));
    expect(new Set(audit.map((r) => r.action))).toEqual(new Set(['crear_flujo', 'guardar_flujo']));
    for (const r of audit) expect(r.detail_json).toContain('"via":"mcp"');
  });

  it('no pisa cambios de otra persona ni guarda definiciones inválidas; revisar no guarda', async () => {
    await conCuentas();
    const { call } = await connect('vale');
    await call('crear_flujo', { nombre: 'Tejido', frase: 'quiero tejer' });
    const review = (await call('revisar_flujo', { flujo: 'tejido', definicion: conTexto('Nuevo') })).data as { se_puede_guardar: boolean; cambios: { despues: string }[] };
    expect(review.se_puede_guardar).toBe(true);
    expect(review.cambios.map((c) => c.despues)).toContain('Nuevo');
    expect(getActiveFlow(env.db, userId('vale'), 'tejido')!.version).toBe(1);

    await call('guardar_flujo', { flujo: 'tejido', version_base: 1, definicion: conTexto('Uno') });
    const stale = await call('guardar_flujo', { flujo: 'tejido', version_base: 1, definicion: conTexto('Dos') });
    expect(stale.error).toBe(true);
    expect(stale.text).toContain('la versión activa es 2');
    for (const [definicion, why] of [
      [tejido({ start: 'nada' }), 'no existe la secuencia'],
      [conTexto('Hola {{nombre}}'), '{{nombre}} no existe'],
      [conTexto('Transfiere a Ana, RUT 12.345.678-5'), 'hay un RUT escrito'],
    ] as const) {
      const r = await call('guardar_flujo', { flujo: 'tejido', version_base: 2, definicion });
      expect(r.error).toBe(true);
      expect(r.text).toContain(why);
    }
    expect(getActiveFlow(env.db, userId('vale'), 'tejido')!.version).toBe(2);
  });

  it('apagado se guarda con archivos y banco pendientes, pero no se enciende hasta tenerlos; el banco nunca se muestra', async () => {
    await conCuentas();
    const { call } = await connect('vale');
    const owner = userId('vale');
    const bank = path.join(accountDir(env.dataDir, owner), 'banco.txt');
    writeFileSync(bank, 'COMPLETAR');
    await call('crear_flujo', { nombre: 'Tejido', frase: 'quiero tejer', numeros: ['ventas'] });
    const def = conTexto('Paga aquí: {{banco}}');
    def.sequences.inicio!.steps.push({ id: 'foto', send: 'image', file: 'foto-nueva.jpg', pause_s: 1 });
    const saved = (await call('guardar_flujo', { flujo: 'tejido', version_base: 1, definicion: def })).data as Saved;
    expect(saved.falta_para_encenderlo).toHaveLength(2);
    const stop = await call('encender_flujo', { flujo: 'tejido', encender: true });
    expect(stop.error).toBe(true);
    expect(stop.text).toContain('foto-nueva.jpg');
    expect(stop.text).toContain('datos de banco');
    expect(stop.text).not.toContain(env.dataDir);

    // En el panel también se puede guardar apagado con algo pendiente, y encender no.
    const b = await browser('vale');
    const web = structuredClone(def);
    web.texts.bienvenida = 'Transfiere: {{banco}}';
    expect((await b.post('/c/ventas/flujos/tejido/guardar', { base: '2', json: JSON.stringify(web) })).statusCode).toBe(303);
    await b.post('/c/ventas/flujos/tejido/estado', { encender: '1', estado: 'encendido' });
    expect((JSON.parse(getActiveFlow(env.db, owner, 'tejido')!.definition_json) as FlowDefinition).enabled).toBe(false);

    writeFileSync(bank, BANCO_PRUEBA);
    writeFileSync(path.join(accountMediaDir(env.dataDir, owner), 'foto-nueva.jpg'), 'x');
    expect((await call('encender_flujo', { flujo: 'tejido', encender: true })).error).toBe(false);
    env.aiKeys.save(owner, 'sk-ant-prueba', env.clock.now());
    env.tester.replies.next.push({ respond: true, reply: 'Claro', needsHuman: false, humanReason: null });
    await call('guardar_prompt', { flujo: 'tejido', version_base: 0, prompt: 'Clases de tejido. Pago a {{banco}}' });
    const seen = await call('ver_flujo', { flujo: 'tejido' });
    const setup = await call('revisar_configuracion');
    const test = await call('probar_ia', { flujo: 'tejido', momento: 'completed', mensajes: ['¿cómo pago?'] });
    expect((seen.data as Seen).datos_de_banco).toBe('los generales de la cuenta');
    expect(test.text).toContain('Claro');
    expect(env.tester.replies.calls[0]!.prompt).not.toContain('11.111.111-1');
    for (const r of [seen, setup, test]) for (const line of BANCO_PRUEBA.split('\n')) expect(r.text).not.toContain(line);
    expect(env.adapter('ventas').sent).toHaveLength(0);
  });

  it('una frase que choca con otro flujo encendido no se guarda ahí', async () => {
    await conCuentas();
    const { call } = await connect('vale');
    for (const nombre of ['Uno', 'Dos']) await call('crear_flujo', { nombre, frase: 'quiero tejer' });
    for (const flujo of ['uno', 'dos']) expect((await call('encender_flujo', { flujo, encender: true })).error).toBe(false);
    expect((await call('donde_funciona', { flujo: 'uno', numeros: ['ventas'] })).error).toBe(false);
    expect(await call('donde_funciona', { flujo: 'dos', numeros: ['ventas'] })).toMatchObject({ error: true });
    expect(listFlowTargets(env.db, userId('vale'), 'dos')).toEqual([]);
  });

  it('guarda el prompt con versiones, los momentos y el límite', async () => {
    await conCuentas();
    const { call } = await connect('vale');
    await call('crear_flujo', { nombre: 'Tejido', frase: 'quiero tejer' });
    const save = (version_base: number, prompt: string) => call('guardar_prompt', { flujo: 'tejido', version_base, prompt });
    expect((await save(0, 'Primero')).data).toMatchObject({ version_prompt: 1 });
    expect(await save(0, 'Pisado')).toMatchObject({ error: true });
    expect((await save(1, 'Segundo')).data).toMatchObject({ version_prompt: 2 });
    await call('volver_version', { flujo: 'tejido', que: 'prompt', version: 1 });
    expect(getActiveAiContext(env.db, userId('vale'), 'tejido')!.text).toBe('Primero');
    expect((await call('configurar_ia', { flujo: 'tejido', momentos: ['paid'], limite_diario: 7 })).data).toEqual({ responde_en: ['paid'], limite_diario_por_persona: 7 });
    expect(((await call('ver_flujo', { flujo: 'tejido' })).data as Seen).ia.responde_en).toEqual(['paid']);
  });

  it('cada cuenta ve y cambia solo lo suyo; un administrador elige la cuenta', async () => {
    await conCuentas();
    const vale = await connect('vale');
    const antoPropio = await connect('anto');
    const admin = await connect('anto', '/mcp/admin');
    await vale.call('crear_flujo', { nombre: 'Tejido', frase: 'quiero tejer' });
    for (const [tool, args] of [['ver_flujo', {}], ['encender_flujo', { encender: true }], ['ver_flujo', { cuenta: 'vale' }]] as const) {
      expect(await antoPropio.call(tool, { flujo: 'tejido', ...args })).toMatchObject({ error: true });
    }
    expect(await vale.call('donde_funciona', { flujo: 'tejido', numeros: ['otra'] })).toMatchObject({ error: true });
    expect(await vale.call('crear_flujo', { nombre: 'Otro', frase: 'quiero otra', numeros: ['otra'] })).toMatchObject({ error: true });
    expect(await admin.call('ver_flujo', { flujo: 'tejido' })).toMatchObject({ error: true });
    expect((await admin.call('ver_flujo', { flujo: 'tejido', cuenta: 'vale' })).error).toBe(false);
    await admin.call('cambiar_textos', { flujo: 'tejido', cuenta: 'vale', version_base: 1, textos: { bienvenida: 'Hola' } });
    expect(listPanelAudit(env.db).find((r) => r.action === 'guardar_flujo')!.detail_json).toContain('"cuenta":"vale"');
  });

  it('con permiso solo para consultar se puede mirar y revisar, no cambiar', async () => {
    await conCuentas();
    const names = await (await connect('vale', '/mcp', { write: false })).names();
    expect(names).toEqual(expect.arrayContaining(['ver_guia', 'revisar_configuracion', 'ver_flujo', 'revisar_flujo']));
    for (const n of ['crear_flujo', 'guardar_flujo', 'cambiar_textos', 'encender_flujo', 'donde_funciona', 'volver_version', 'guardar_prompt', 'configurar_ia', 'probar_ia']) {
      expect(names).not.toContain(n);
    }
  });
});
