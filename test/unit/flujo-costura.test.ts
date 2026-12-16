import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FlowConfigError, loadConnectionSetup } from '../../src/flows/loader.js';
import { isClearNo, matchesTrigger, mightBeNo, normalizeText } from '../../src/flows/normalize.js';
import { FlowSchema, isWaitStep, renderText } from '../../src/flows/schema.js';
import { BANCO_PRUEBA, costuraFlow, FLOWS_DIR, makeDataDir } from '../fixtures.js';

// En Windows git puede descargar el documento con CRLF: se normaliza a LF antes de comparar.
const doc = readFileSync('docs/flujo-costura.md', 'utf8').replace(/\r\n?/g, '\n');

/** Textos del documento aprobado: "### `clave`" seguido de un bloque ```text. */
function docTexts(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of doc.matchAll(/### `([a-z0-9_]+)`\n\n```text\n([\s\S]*?)\n```/g)) out[m[1]!] = m[2]!;
  return out;
}

/** Filas de las tablas de secuencia del documento: [#, tipo, contenido, pausa]. */
function docRows(): { n: string; tipo: string; contenido: string; pausa: string }[] {
  const rows = [];
  for (const line of doc.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (!/^(\d+|P\d)$/.test(cells[1] ?? '')) continue;
    const withStage = cells.length === 7;
    rows.push({
      n: cells[1]!,
      tipo: withStage ? cells[3]! : cells[2]!,
      contenido: (withStage ? cells[4]! : cells[3]!).match(/`([^`]+)`/)?.[1] ?? '',
      pausa: withStage ? cells[5]! : cells[4]!,
    });
  }
  return rows;
}

function pauseFromDoc(p: string): number | null {
  if (p === '—') return null;
  const m = /^(\d+)(?: (s|min))?$/.exec(p);
  if (!m) throw new Error(`pausa no reconocida: ${p}`);
  return Number(m[1]) * (m[2] === 'min' ? 60 : 1);
}

describe('flows/costura.json frente a docs/flujo-costura.md', () => {
  const flow = costuraFlow().definition;

  it('es un flujo válido', () => {
    expect(FlowSchema.safeParse(JSON.parse(readFileSync(`${FLOWS_DIR}/costura.json`, 'utf8'))).success).toBe(true);
  });

  it('cada texto es idéntico al aprobado y no falta ninguno', () => {
    const expected = docTexts();
    expect(Object.keys(expected).length).toBe(17);
    expect(flow.texts).toEqual(expected);
  });

  it('la secuencia inicial, el seguimiento y "Si paga" siguen la tabla del documento', () => {
    const rows = docRows();
    const inicio = flow.sequences.inicio!;
    const siPaga = flow.sequences.si_paga!;
    const actual = [
      ...inicio.steps.map((s) =>
        isWaitStep(s)
          ? { tipo: 'espera respuesta', contenido: s.reminders[0]?.text ?? s.on_no?.tag ?? '', pausa: null, espera: s.wait_reply_s }
          : { tipo: s.send, contenido: s.send === 'text' ? s.text : s.file, pausa: s.pause_s },
      ),
      ...inicio.followups.map((f) => ({ tipo: 'text', contenido: f.text, pausa: f.delay_min * 60 })),
      ...siPaga.steps.map((s) => (isWaitStep(s) ? {} : { tipo: s.send, contenido: s.send === 'text' ? s.text : s.file, pausa: s.pause_s })),
    ];
    const tipos: Record<string, string> = {
      texto: 'text', 'audio (nota de voz)': 'voice', imagen: 'image', documento: 'document', 'espera respuesta': 'espera respuesta',
    };
    expect(rows.map((r) => r.n)).toEqual([...Array.from({ length: 16 }, (_, i) => String(i + 1)), 'P1', 'P2', 'P3', 'P4', 'P5']);
    rows.forEach((r, i) => {
      expect({ n: r.n, tipo: tipos[r.tipo], contenido: r.contenido, pausa: pauseFromDoc(r.pausa) }).toEqual({
        n: r.n,
        tipo: actual[i]!.tipo,
        contenido: actual[i]!.contenido,
        pausa: actual[i]!.pausa,
      });
    });
    expect(actual[6]).toMatchObject({ espera: 10 * 60 });
    const espera = inicio.steps[6]!;
    expect(espera).toMatchObject({ on_timeout: 'continue', on_no: { tag: 'dijo que no' }, reminders: [] });
    expect(inicio.end).toBe('waiting_payment');
    expect(siPaga.end).toBe('paid');
  });

  it('los documentos tienen el nombre visible del documento', () => {
    const visibles = Object.values(flow.sequences).flatMap((s) =>
      s.steps.flatMap((st) => (!isWaitStep(st) && st.send === 'document' ? [[st.file, st.filename]] : [])),
    );
    for (const [file, name] of visibles) expect(doc).toContain(`| \`${file}\` | ${name} |`);
    expect(visibles).toHaveLength(6);
  });

  it('{{banco}} se reemplaza con las tres líneas configuradas', () => {
    const text = renderText(flow.texts.datos_transferencia!, { banco: BANCO_PRUEBA });
    expect(text).toContain(`transferencia:\n\n${BANCO_PRUEBA}\n\n📩`);
    expect(() => renderText(flow.texts.datos_transferencia!, {})).toThrow(/banco/);
  });
});

describe('disparador normalizado', () => {
  it.each([
    ['Quiero coser', true],
    ['Hola! Quiero coser 😊', true],
    ['QUIERO   CÓSER', true],
    ['quiéro coser por favor', true],
    ['quiero cocer', false],
    ['hola', false],
  ])('"%s" → %s', (text, expected) => {
    expect(matchesTrigger(text, ['quiero coser'])).toBe(expected);
  });

  it('normaliza tildes, mayúsculas y espacios', () => {
    expect(normalizeText('  ¡Ñandú   ÁRBOL! ')).toBe('¡nandu arbol!');
  });
});

describe('cargador de configuración local', () => {
  const dirs: (() => void)[] = [];
  afterEach(() => dirs.splice(0).forEach((c) => c()));
  const paths = (dataDir: string) => ({ flowsDir: FLOWS_DIR, dataDir });

  it('carga flujo, silencio y banco (con BOM y saltos de Windows)', () => {
    const d = makeDataDir(['prueba'], { silencio: '22:00-09:00' });
    dirs.push(d.cleanup);
    const setup = loadConnectionSetup(paths(d.dataDir), 'prueba');
    expect(setup.flows.map((f) => f.definition.name)).toEqual(['costura']);
    expect(setup.quiet).toEqual({ start: '22:00', end: '09:00' });
    expect(setup.variables.banco).toBe(BANCO_PRUEBA);
  });

  it('falla al arrancar si falta un archivo de media o el banco', () => {
    const d = makeDataDir(['prueba'], { skipFile: 'entrega.jpg', skipBanco: true });
    dirs.push(d.cleanup);
    try {
      loadConnectionSetup(paths(d.dataDir), 'prueba');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(FlowConfigError);
      const problems = (err as FlowConfigError).problems.join('\n');
      expect(problems).toMatch(/entrega\.jpg/);
      expect(problems).toMatch(/banco\.txt/);
    }
  });

  it('no arranca si banco.txt sigue siendo la plantilla', () => {
    const d = makeDataDir(['prueba']);
    dirs.push(d.cleanup);
    writeFileSync(path.join(d.dataDir, 'conexiones', 'prueba', 'banco.txt'), 'COMPLETAR: banco\nCOMPLETAR: titular\nCOMPLETAR: RUT\n');
    expect(() => loadConnectionSetup(paths(d.dataDir), 'prueba')).toThrow(/COMPLETAR/);
  });

  it('con "ia" carga el texto del prompt tal cual (para importarlo); sin el archivo de prompt no arranca', () => {
    const d = makeDataDir(['prueba'], { ia: { limite_diario: 30 } });
    dirs.push(d.cleanup);
    const setup = loadConnectionSetup(paths(d.dataDir), 'prueba');
    expect(setup.ai).toMatchObject({ promptName: 'costura', dailyLimit: 30 });
    // El mismo texto que la IA recibía antes: sin BOM, saltos de línea de Windows ni líneas vacías al final.
    const file = readFileSync(path.resolve('prompts', 'costura.md'), 'utf8');
    expect(setup.ai!.template).toBe(file.replace(/\r\n?/g, '\n').trimEnd());
    expect(setup.ai!.template).toContain('{{banco}}');

    const e = makeDataDir(['prueba'], { ia: { prompt: 'no-existe' } });
    dirs.push(e.cleanup);
    expect(() => loadConnectionSetup(paths(e.dataDir), 'prueba')).toThrow(/no existe el prompt .*no-existe\.md/);
  });

  it('sin config.json la conexión no corre flujos', () => {
    const d = makeDataDir([]);
    dirs.push(d.cleanup);
    expect(loadConnectionSetup(paths(d.dataDir), 'otra')).toMatchObject({ flows: [], configured: false });
  });

  it('rechaza un flujo con una referencia a un texto inexistente', () => {
    const flow = JSON.parse(readFileSync(`${FLOWS_DIR}/costura.json`, 'utf8'));
    delete flow.texts.urgencia;
    const r = FlowSchema.safeParse(flow);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/urgencia/);
  });
});

describe('respuesta «no» en la espera', () => {
  it('reconoce los «no» claros sin IA', () => {
    for (const t of ['No', 'no!!', 'Nop', 'No, gracias 🙏', 'no gracias por ahora', 'Ahora no', 'mejor no gracias', 'No me interesa', 'todavía no', 'noo'])
      expect(isClearNo(t), t).toBe(true);
  });
  it('no confunde preguntas ni respuestas que siguen', () => {
    for (const t of ['Sí', 'si porfa', 'No sé', 'no me llegó el audio', 'no tengo plata ahora', '¿No es gratis?', 'nombre?', 'Hola'])
      expect(isClearNo(t), t).toBe(false);
    expect(mightBeNo('no tengo plata ahora')).toBe(true);
    expect(mightBeNo('No sé')).toBe(true);
    expect(mightBeNo('nombre?')).toBe(false);
    expect(mightBeNo('no')).toBe(false);
  });
});
