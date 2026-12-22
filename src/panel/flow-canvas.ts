import { firstLine } from './funnel.js';
import { type FlowDefinition, isWaitStep, type Step } from '../flows/schema.js';
import { orderedSequences, sequenceTitle, type MediaFiles } from './flow-editor.js';
import { fmtDuration, type Html, html } from './html.js';
import { icon, type IconName } from './icons.js';

export type EditorView = 'lienzo' | 'lista';

/** Piezas del editor guiado (las mismas de la vista de lista) que el lienzo reparte en sus paneles. */
export type CanvasParts = {
  draft: FlowDefinition;
  action: string;
  media: MediaFiles;
  mediaUrl: (file: string) => string;
  hidden: Html;
  /** Hay cambios sin guardar en el borrador. */
  dirty: boolean;
  startFields: Html;
  exitFields: Html;
  stepItem: (step: Step, i: number, n: number) => Html;
  addBar: (seq: string, pos: number, anchor: string) => Html;
  followupCard: (seq: string, list: { id: string; text: string; delay_min: number }[]) => Html;
  bankCard: Html;
  flowBank: string;
  generalBank: string;
  intentTexts: { label: string; field: Html }[];
  addKinds: readonly (readonly [string, string])[];
};

/** Tramo de una secuencia: mensajes seguidos, o una espera. */
type Segment = { seq: string; from: number; to: number; wait: boolean };

function segmentsOf(def: FlowDefinition, seq: string): Segment[] {
  const steps = def.sequences[seq]?.steps ?? [];
  const out: Segment[] = [];
  steps.forEach((st, i) => {
    const last = out.at(-1);
    if (isWaitStep(st)) out.push({ seq, from: i, to: i + 1, wait: true });
    else if (last && !last.wait) last.to = i + 1;
    else out.push({ seq, from: i, to: i + 1, wait: false });
  });
  return out;
}

const nodeId = (g: Segment) => `lz-${g.seq}-${g.from}`;
const drawerId = (g: Segment) => `cajon-${g.seq}-${g.from}`;

/**
 * Editor de flujos en lienzo: los bloques (inicio, tramos de mensajes, esperas, comprobante y sus
 * salidas) de izquierda a derecha, unidos con líneas. Cada bloque abre un panel lateral con sus campos;
 * todo es un solo formulario (los mismos campos y acciones que la vista de lista), así que «Revisar
 * cambios» y los «+» funcionan igual. Las líneas, mover y acercar los pone /static/lienzo.js.
 */
export function canvasForm(p: CanvasParts): Html {
  const { draft, action } = p;
  const start = draft.start;
  const paidSeq = draft.receipt?.valid.sequence;
  const plus: Html[] = [];
  const drawers: Html[] = [];

  /** «+» en la mitad de una línea: agrega un bloque en esa posición de la secuencia. */
  const edgePlus = (seq: string, pos: number): string => {
    const id = `lz-mas-${seq}-${pos}`;
    plus.push(html`<details class="lz-mas" id="${id}">
      <summary title="Agregar un bloque aquí" aria-label="Agregar un bloque aquí">${icon('mas')}</summary>
      <div class="agregar-opciones">${p.addKinds.map(
        ([k, label]) => html`<button name="accion" value="agregar:${seq}:${k}:${pos}" formaction="${action}#p-insertar-${seq}-${pos}">${label}</button>`,
      )}</div>
    </details>`);
    return id;
  };

  const port = (label: Html | string, to: string | null, o: { c?: string; mas?: string } = {}): Html =>
    html`<div class="lz-salida"><span>${label}</span>${to
      ? html`<span class="lz-puerto ${o.c ?? ''}" data-a="${to}" ${o.c ? html`data-c="${o.c}"` : ''} ${o.mas ? html`data-mas="${o.mas}"` : ''}></span>`
      : ''}</div>`;

  const node = (o: {
    id: string;
    drawer?: string;
    kind: string;
    icon: IconName;
    type: string;
    title: string;
    body: Html;
    outputs?: Html;
    entry?: boolean;
  }): Html =>
    html`<article class="lz-nodo lz-${o.kind}" id="${o.id}" ${o.drawer ? html`data-cajon="${o.drawer}"` : ''}>
      ${o.entry === false ? '' : html`<span class="lz-entrada"></span>`}
      ${o.drawer ? html`<a class="lz-abrir" href="#${o.drawer}" aria-label="Editar «${o.title}»"></a>` : ''}
      <header class="lz-cabeza"><span class="lz-icono">${icon(o.icon)}</span>
        <span class="lz-titulos"><span class="lz-tipo">${o.type}</span><strong>${o.title}</strong></span></header>
      <div class="lz-cuerpo">${o.body}</div>
      ${o.outputs ? html`<div class="lz-salidas">${o.outputs}</div>` : ''}
    </article>`;

  const drawer = (id: string, iconName: IconName, title: string, body: Html, foot: Html | '' = ''): void => {
    drawers.push(html`<aside class="lz-cajon" id="${id}" aria-label="${title}">
      <div class="lz-cajon-cabeza"><span class="lz-icono">${icon(iconName)}</span><h2>${title}</h2>
        <a class="boton-icono lz-cerrar" href="#lienzo" title="Cerrar" aria-label="Cerrar el panel">${icon('cerrar')}</a></div>
      <div class="lz-cajon-cuerpo">${body}</div>
      <div class="lz-cajon-pie"><a class="boton" href="#lienzo">Listo</a>
        <button class="primario" name="accion" value="guardar">${icon('check')} Guardar cambios</button>${foot}</div>
    </aside>`);
  };

  const fin = (id: string, text: string, kind = ''): Html =>
    html`<div class="lz-fin ${kind}" id="${id}"><span class="lz-entrada"></span>${icon('bandera')} ${text}</div>`;

  /** Lo que se ve del mensaje dentro del bloque. */
  const preview = (st: Step): Html => {
    if (isWaitStep(st)) return html``;
    if (st.send === 'text') return html`<p class="lz-burbuja">${firstLine(draft.texts[st.text], 140)}</p>`;
    if (st.send === 'voice') return html`<p class="lz-pieza">${icon('microfono')} <span>Nota de voz</span><small>${st.file}</small></p>`;
    if (st.send === 'image') {
      const caption = st.caption ? firstLine(draft.texts[st.caption], 90) : '';
      return html`${p.media.image.includes(st.file)
        ? html`<img class="lz-foto" src="${p.mediaUrl(st.file)}" alt="" loading="lazy">`
        : html`<p class="lz-pieza">${icon('imagen')} <span>${st.file}</span></p>`}${caption ? html`<p class="lz-burbuja">${caption}</p>` : ''}`;
    }
    return html`<p class="lz-pieza">${icon('archivo')} <span>${st.filename}</span></p>`;
  };

  /** Bloques de una secuencia, de izquierda a derecha; `after` es a dónde sale el último. */
  const sequenceRow = (seq: string, after: { to: string | null; label: string; c?: string; plus?: boolean }): Html[] => {
    const s = draft.sequences[seq]!;
    const segs = segmentsOf(draft, seq);
    const items: Html[] = [];
    const n = s.steps.length;
    segs.forEach((g, j) => {
      const next = segs[j + 1];
      const nextId = next ? nodeId(next) : after.to;
      const mas = next || after.plus ? edgePlus(seq, g.to) : undefined;
      const lastOfSeq = !next;
      if (g.wait) {
        const st = s.steps[g.from]!;
        if (!isWaitStep(st)) return;
        const fins: Html[] = [];
        let outputs: Html;
        if (st.on_timeout === 'end') {
          const endId = `lz-fin-${st.id}-sin`;
          fins.push(fin(endId, `Termina${st.timeout_tag ? ` · etiqueta «${st.timeout_tag}»` : ''}`, 'ambar'));
          outputs = html`${port('Responde', nextId, { c: 'ok', ...(mas ? { mas } : {}) })}
            ${port(`Sin respuesta en ${fmtDuration(st.wait_reply_s)}`, endId, { c: 'ambar' })}`;
        } else {
          outputs = port(next || after.to ? 'Responde o no contesta' : 'Responde o no contesta · termina', nextId, {
            c: 'ok',
            ...(mas ? { mas } : {}),
          });
        }
        if (st.on_no) {
          const noId = `lz-fin-${st.id}-no`;
          fins.push(fin(noId, `Se corta${st.on_no.tag ? ` · etiqueta «${st.on_no.tag}»` : ''}`, 'alerta'));
          outputs = html`${outputs}${port('Dice que no', noId, { c: 'alerta' })}`;
        }
        items.push(
          node({
            id: nodeId(g),
            drawer: drawerId(g),
            kind: 'espera',
            icon: 'reloj',
            type: 'Espera',
            title: 'Espera su respuesta',
            body: html`<p class="lz-pieza">${icon('reloj')} <span>${st.on_timeout === 'end' ? 'Si no contesta, termina' : 'Si no contesta, sigue igual'}</span>
                <small>a los ${fmtDuration(st.wait_reply_s)}</small></p>
              ${st.on_no ? html`<p class="lz-pieza">${icon('cerrar')} <span>Si dice que no, se corta</span></p>` : ''}
              ${st.reminders.length
                ? html`<p class="lz-pieza">${icon('reloj')} <span>${st.reminders.length === 1 ? '1 recordatorio' : `${st.reminders.length} recordatorios`}</span></p>`
                : ''}`,
            outputs,
          }),
        );
        if (fins.length) items.push(html`<div class="lz-fines">${fins}</div>`);
        drawer(
          drawerId(g),
          'reloj',
          'Espera su respuesta',
          html`<ol class="hilo">${p.stepItem(st, g.from, n)}</ol>`,
        );
        return;
      }
      const steps = s.steps.slice(g.from, g.to);
      const firstText = steps.find((st) => !isWaitStep(st) && st.send === 'text');
      const title =
        (firstText && !isWaitStep(firstText) && firstText.send === 'text' ? firstLine(draft.texts[firstText.text], 34) : '') ||
        sequenceTitle(draft, seq);
      const count = steps.length === 1 ? '1 mensaje' : `${steps.length} mensajes`;
      const isPaidStart = seq !== start && j === 0;
      items.push(
        node({
          id: nodeId(g),
          drawer: drawerId(g),
          kind: 'mensajes',
          icon: 'chats',
          type: `${sequenceTitle(draft, seq)} · ${count}`,
          title,
          body: html`${steps.map(preview)}`,
          outputs: lastOfSeq && !after.to ? port(after.label, null) : port(lastOfSeq ? after.label : 'Siguiente', nextId, {
            ...(after.c && lastOfSeq ? { c: after.c } : {}),
            ...(mas ? { mas } : {}),
          }),
          entry: seq === start || j > 0 || seq === paidSeq,
        }),
      );
      drawer(
        drawerId(g),
        'chats',
        title,
        html`${p.addBar(seq, g.to, `${drawerId(g)}-fin`)}
          ${isPaidStart ? html`<p class="sutil">Se envía cuando la clienta manda un comprobante válido.</p>` : ''}
          <ol class="hilo">${steps.map((st, k) => p.stepItem(st, g.from + k, n))}</ol>
          <span class="lz-fin-ancla" id="${drawerId(g)}-fin"></span>`,
        isPaidStart
          ? html`<button class="enlace peligro-texto" name="accion" value="quitar_secuencia:${seq}" formaction="${action}">Quitar «${sequenceTitle(draft, seq)}»</button>`
          : '',
      );
    });
    if (segs.length === 0) items.push(fin(`lz-fin-vacia-${seq}`, 'Sin mensajes'));
    return items;
  };

  // ── Inicio ──
  const firstSeg = segmentsOf(draft, start)[0];
  const startPlus = edgePlus(start, 0);
  drawer('cajon-inicio', 'rayo', 'Cómo empieza', p.startFields);
  const startNode = node({
    id: 'lz-inicio',
    drawer: 'cajon-inicio',
    kind: 'inicio',
    icon: 'rayo',
    type: draft.enabled === false ? 'Inicio · apagado' : 'Inicio',
    title: 'Cuando la clienta escribe…',
    body: html`<p class="lz-frases">${draft.triggers.map((t) => html`<span class="lz-frase">«${t}»</span>`)}</p>`,
    outputs: port('Entonces', firstSeg ? nodeId(firstSeg) : null, { mas: startPlus }),
    entry: false,
  });

  // ── Salida: fija sobre el lienzo (no se mueve ni se quita) ──
  const exits = draft.exit_words ?? [];
  drawer('cajon-salida', 'salir', 'Salida del flujo', p.exitFields);
  const exitNode = html`<article class="lz-nodo lz-salir" id="lz-salir" data-cajon="cajon-salida">
      <a class="lz-abrir" href="#cajon-salida" aria-label="Editar la salida del flujo"></a>
      <header class="lz-cabeza"><span class="lz-icono">${icon('salir')}</span>
        <span class="lz-titulos"><span class="lz-tipo">Salida</span><strong>${exits.length ? 'Termina si escribe…' : 'Sin palabra de salida'}</strong></span></header>
      <div class="lz-cuerpo">${exits.length
        ? html`<p class="lz-frases">${exits.map((t) => html`<span class="lz-frase">«${t}»</span>`)}</p>`
        : html`<p class="lz-vacio">Toca para agregar una, como «salir».</p>`}</div>
    </article>`;

  // ── Fin de la secuencia principal: espera el comprobante (y sus salidas) o termina ──
  const main = draft.sequences[start]!;
  const branches: Html[] = [];
  let mainItems: Html[];
  if (main.end === 'waiting_payment') {
    mainItems = sequenceRow(start, { to: 'lz-comprobante', label: 'Siguiente', plus: true });
    const outs: Html[] = [];
    const paidFirst = paidSeq ? segmentsOf(draft, paidSeq)[0] : undefined;
    if (draft.receipt && paidSeq) {
      outs.push(port('Comprobante válido', paidFirst ? nodeId(paidFirst) : null, { c: 'ok', mas: edgePlus(paidSeq, 0) }));
      outs.push(port('Comprobante dudoso', 'lz-dudoso', { c: 'alerta' }));
    }
    outs.push(port(main.followups.length ? 'No responde' : 'No responde (sin seguimiento)', `lz-seguimiento-${start}`, { c: 'rosa' }));
    if (p.intentTexts.length) outs.push(port('Dice que pagó / pagará / no le interesa', 'lz-respuestas'));
    const bankLine = p.flowBank || p.generalBank;
    mainItems.push(
      node({
        id: 'lz-comprobante',
        drawer: 'cajon-comprobante',
        kind: 'comprobante',
        icon: 'comprobante',
        type: 'Espera',
        title: 'Espera el comprobante',
        body: html`<p class="lz-pieza">${icon('comprobante')} <span>${bankLine
            ? `Se revisa con ${p.flowBank ? 'tu cuenta' : 'la cuenta general'}`
            : 'Sin datos de tu cuenta'}</span>${bankLine ? html`<small>${firstLine(bankLine, 26)}</small>` : ''}</p>
          ${draft.receipt
            ? ''
            : html`<button class="lz-boton" name="accion" value="cuando_paga" formaction="${action}#secuencia-si_paga">
                ${icon('mas')} Mensajes para cuando paga</button>`}`,
        outputs: html`${outs}`,
      }),
    );
    drawer(
      'cajon-comprobante',
      'comprobante',
      'Espera el comprobante',
      html`${p.bankCard}${draft.receipt
        ? ''
        : html`<button class="agregar-secuencia" name="accion" value="cuando_paga" formaction="${action}#lz-comprobante">
            ${icon('mas')} Mensajes para cuando envía un comprobante válido</button>`}`,
    );
    if (draft.receipt && paidSeq && draft.sequences[paidSeq]) {
      const tag = draft.receipt.valid.tag;
      branches.push(
        html`<div class="lz-fila" id="secuencia-${paidSeq}">${sequenceRow(paidSeq, { to: null, label: `${tag ? `Etiqueta «${tag}» · ` : ''}queda pagada` })}</div>`,
      );
      const d = draft.receipt.doubtful;
      branches.push(
        node({
          id: 'lz-dudoso',
          kind: 'dudoso',
          icon: 'lupa',
          type: 'Acción',
          title: 'Lo revisas tú',
          body: html`${d.tag ? html`<p class="lz-pieza">${icon('etiqueta')} <span>Etiqueta «${d.tag}»</span></p>` : ''}
            ${d.notify_self ? html`<p class="lz-pieza">${icon('telefono')} <span>Aviso a tu chat «Yo»</span></p>` : ''}`,
        }),
      );
    }
    const f0 = main.followups[0];
    branches.push(
      node({
        id: `lz-seguimiento-${start}`,
        drawer: `cajon-seguimiento-${start}`,
        kind: 'seguimiento',
        icon: 'reloj',
        type: 'Seguimiento',
        title: 'Si no responde',
        body: f0
          ? html`<p class="lz-pieza">${icon('reloj')} <span>${main.followups.length === 1 ? '1 mensaje' : `${main.followups.length} mensajes`}</span>
              <small>a los ${fmtDuration(f0.delay_min * 60)}</small></p><p class="lz-burbuja">${firstLine(draft.texts[f0.text], 120)}</p>`
          : html`<p class="lz-vacio">Sin seguimiento: no se le vuelve a escribir.</p>`,
      }),
    );
    drawer(`cajon-seguimiento-${start}`, 'reloj', 'Si no responde', p.followupCard(start, main.followups));
    if (p.intentTexts.length) {
      branches.push(
        node({
          id: 'lz-respuestas',
          drawer: 'cajon-respuestas',
          kind: 'respuestas',
          icon: 'chats',
          type: 'Respuestas',
          title: 'Respuestas automáticas',
          body: html`${p.intentTexts.map((t) => html`<p class="lz-pieza"><span>${t.label}</span></p>`)}`,
        }),
      );
      drawer(
        'cajon-respuestas',
        'chats',
        'Respuestas automáticas',
        html`<p class="sutil">Lo que contesta el bot si la clienta dice que ya pagó, que pagará después o que no le interesa.</p>
          ${p.intentTexts.map((t) => html`<label class="respuesta-auto">${t.label} ${t.field}</label>`)}`,
      );
    }
  } else {
    mainItems = sequenceRow(start, { to: 'lz-fin-principal', label: 'Siguiente' });
    mainItems.push(fin('lz-fin-principal', main.end === 'paid' ? 'Termina · queda pagada' : 'Termina'));
  }

  // Otras secuencias (no la principal ni la de «cuando paga»): sueltas, abajo.
  for (const seq of orderedSequences(draft)) {
    if (seq === start || seq === paidSeq) continue;
    const s = draft.sequences[seq]!;
    branches.push(html`<div class="lz-fila" id="secuencia-${seq}">${sequenceRow(seq, { to: null, label: 'Termina' })}</div>`);
    if (s.followups.length) drawer(`cajon-seguimiento-${seq}`, 'reloj', `Seguimiento · ${sequenceTitle(draft, seq)}`, p.followupCard(seq, s.followups));
  }

  const mainLen = main.steps.length;
  return html`<form method="post" action="${action}" class="editor-flujo lz-form" id="editor-flujo" enctype="multipart/form-data"
    ${p.dirty ? 'data-sucio' : ''}>
    ${p.hidden}
    <div class="lz-marco">
      <div class="lz-lienzo" id="lienzo" data-lienzo>
        <div class="lz-mundo">
          <svg class="lz-aristas" aria-hidden="true"></svg>
          <div class="lz-fila lz-principal">
            ${startNode}${mainItems}
            ${branches.length ? html`<div class="lz-ramas">${branches}</div>` : ''}
          </div>
          ${plus}
        </div>
        <p class="lz-pista">Toca un bloque para editarlo · arrastra para moverte · rueda para acercar</p>
        ${exitNode}
        <details class="lz-agregar">
          <summary class="boton primario">${icon('mas')} Bloque</summary>
          <div class="agregar-opciones">
            <span class="sutil">Al final de la secuencia principal:</span>
            ${p.addKinds.map(
              ([k, label]) => html`<button name="accion" value="agregar:${start}:${k}:${mainLen}" formaction="${action}#p-insertar-${start}-${mainLen}">${label}</button>`,
            )}
            ${draft.receipt
              ? ''
              : html`<button name="accion" value="cuando_paga" formaction="${action}#lz-comprobante">Mensajes para cuando paga</button>`}
          </div>
        </details>
        <div class="lz-controles">
          <button type="button" class="boton-icono" data-zoom="mas" title="Acercar" aria-label="Acercar">${icon('mas')}</button>
          <button type="button" class="boton-icono" data-zoom="menos" title="Alejar" aria-label="Alejar">${icon('menos')}</button>
          <button type="button" class="boton-icono" data-zoom="todo" title="Ver todo" aria-label="Ver todo el flujo">${icon('ajustar')}</button>
        </div>
        <div class="lz-mapa" aria-hidden="true"></div>
      </div>
      ${drawers}
    </div>
  </form>`;
}
