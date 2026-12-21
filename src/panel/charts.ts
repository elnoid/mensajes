import { type Html, html } from './html.js';

/**
 * Gráfico de columnas en HTML (sin JavaScript ni estilos en línea, por la CSP): la altura de cada
 * barra es una clase `alto-N` (0–100 %). Una o dos series (dos barras lado a lado por columna); el
 * detalle de cada columna aparece al pasar el mouse o con el teclado, y hay una tabla con los mismos datos.
 */

export type Column = {
  /** Etiqueta corta bajo la columna ("lun 1"); vacía para no mostrarla. */
  label: string;
  /** Texto completo del día ("lunes 1 de diciembre"), para la tabla y el lector de pantalla. */
  longLabel: string;
  value: number;
  /** Segunda serie (opcional): va a la derecha de la primera, con otro color. */
  value2?: number;
  /** Detalle al pasar el mouse ("3 aportes · $15.000"). */
  detail: string;
};

/** Máximo "redondo" del eje y sus marcas: 0, 2, 4, 6… o 0, 5, 10… (enteros: son conteos). */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!);
  const ticks: number[] = [];
  for (let v = 0; v < max + step; v += step) ticks.push(v);
  return ticks;
}

const pct = (v: number, top: number): number => (top > 0 ? Math.round((v / top) * 100) : 0);

export function columnChart(o: {
  id: string;
  title: string;
  total: string;
  columns: Column[];
  empty: string;
  valueLabel: string;
  /** Nombres de las dos series, para la leyenda (solo con `value2`). */
  series?: [string, string];
  /** Etiqueta junto al título ("Mejor hora: 08:00"). */
  badge?: string;
  /** Encabezado de la primera columna de la tabla ("Día" por defecto). */
  axisLabel?: string;
}): Html {
  const pair = Boolean(o.series);
  const max = Math.max(0, ...o.columns.flatMap((c) => [c.value, c.value2 ?? 0]));
  const ticks = niceTicks(max);
  const top = ticks.at(-1)!;
  // Solo se rotula el valor más alto (la última vez que se alcanzó) de la serie principal (la segunda si hay dos).
  const main = o.columns.map((c) => (pair ? (c.value2 ?? 0) : c.value));
  const mainMax = Math.max(0, ...main);
  const peak = mainMax > 0 ? main.lastIndexOf(mainMax) : -1;
  const bar = (v: number, cls: string, label: boolean) =>
    html`<span class="barra${cls} alto-${pct(v, top)}${v > 0 ? '' : ' cero'}">${label ? html`<b class="valor">${v.toLocaleString('es-CL')}</b>` : ''}</span>`;
  return html`<figure class="grafico" aria-labelledby="${o.id}-titulo">
    <figcaption><span class="grafico-titulo"><h3 id="${o.id}-titulo">${o.title}</h3>${o.badge
        ? html`<span class="etiqueta etiqueta-ok">${o.badge}</span>`
        : ''}</span>
      <span class="grafico-total">${o.total}</span>
      ${o.series
        ? html`<span class="leyenda" aria-hidden="true"><span><i class="muestra serie-a"></i>${o.series[0]}</span>
            <span><i class="muestra serie-b"></i>${o.series[1]}</span></span>`
        : ''}</figcaption>
    ${max === 0
      ? html`<p class="grafico-vacio">${o.empty}</p>`
      : html`<div class="grafico-area">
          <div class="grafico-lineas" aria-hidden="true">
            ${ticks.map((t) => html`<span class="linea abajo-${pct(t, top)}"><em>${t.toLocaleString('es-CL')}</em></span>`)}
          </div>
          <ol class="grafico-columnas">
            ${o.columns.map(
              (c, i) => html`<li tabindex="0" aria-label="${c.longLabel}: ${c.detail}">
                ${pair
                  ? html`<span class="barras">${bar(c.value, ' serie-a', false)}${bar(c.value2 ?? 0, ' serie-b', i === peak)}</span>`
                  : bar(c.value, '', i === peak)}
                <span class="dato-flotante" aria-hidden="true"><strong>${c.longLabel}</strong>${c.detail}</span>
              </li>`,
            )}
          </ol>
        </div>
        <ol class="grafico-x" aria-hidden="true">${o.columns.map((c) => html`<li>${c.label}</li>`)}</ol>`}
    ${max === 0
      ? ''
      : html`<details class="grafico-tabla"><summary>Ver como tabla</summary>
          <table><thead><tr><th>${o.axisLabel ?? 'Día'}</th><th class="num">${o.valueLabel}</th></tr></thead>
            <tbody>${o.columns.map((c) => html`<tr><td>${c.longLabel}</td><td class="num">${c.detail}</td></tr>`)}</tbody></table>
        </details>`}
  </figure>`;
}

/** Clases de altura, posición y ancho (0–100 %) para las barras, las líneas del eje y el embudo. */
export const CHART_CSS = Array.from({ length: 101 }, (_, n) => `.alto-${n}{height:${n}%}.abajo-${n}{bottom:${n}%}.ancho-${n}{width:${n}%}`).join('');
