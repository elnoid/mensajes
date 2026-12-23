import { createHash } from 'node:crypto';
import { CHART_CSS } from './charts.js';

/**
 * Hoja de estilos del panel (se sirve en /static/panel.css; sin estilos en línea por la CSP).
 * Identidad neutra: sirve para cualquier negocio; cada conexión se distingue por su color e iniciales.
 */
export const CSS = `
@font-face { font-family: "Figtree"; font-style: normal; font-display: swap; font-weight: 300 900;
  src: url("/static/figtree.woff2") format("woff2"); }

:root {
  --fondo: #f3f2f8; --tarjeta: #ffffff; --texto: #22202e; --sutil: #6c6880; --borde: #e4e1ee; --carril: #e9e7f2;
  --acento: #6d4fd8; --acento-texto: #ffffff; --acento-suave: #eee9ff;
  --serie: #6d4fd8; --serie-2: #c9bcf5;
  --ok: #15803d; --ok-suave: #dcfce7; --alerta: #c2410c; --alerta-suave: #ffedd5;
  --info: #2f5f9a; --info-suave: #e3edf9; --gris-suave: #efeef4;
  --entrante: #ffffff; --saliente: #ece8ff; --ia: #e3f0fb; --humano: #fdf3d8;
  --radio: 14px; --radio-chico: 10px; --sombra: 0 1px 2px rgb(34 32 46 / 6%), 0 4px 14px rgb(34 32 46 / 5%);
  --c0: #6d4fd8; --c1: #c2552d; --c2: #2f8f6b; --c3: #3b6fd6; --c4: #b0407a; --c5: #8a6a12; --c6: #0f7f8f; --c7: #5f6b7a;
  --a0: #eee9ff; --a0t: #5a3fc0; --a1: #fde4d6; --a1t: #9a3d17; --a2: #d9f2e6; --a2t: #1d6b4c;
  --a3: #dde8fb; --a3t: #2b56ad; --a4: #f8dcea; --a4t: #8e2d5f; --a5: #f6ecc9; --a5t: #6f5409;
  --fuente: "Figtree", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, "Cascadia Mono", Consolas, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-tema="claro"]) {
    --fondo: #16151d; --tarjeta: #1f1d29; --texto: #ecebf3; --sutil: #a4a0b8; --borde: #312e40; --carril: #1b1a24;
    --acento: #b4a1ff; --acento-texto: #16151d; --acento-suave: #2d2650;
    --serie: #9b84f2; --serie-2: #5f5299;
    --ok: #86efac; --ok-suave: #173322; --alerta: #fdba74; --alerta-suave: #3d2614;
    --info: #9cc3f5; --info-suave: #1b2b40; --gris-suave: #2a2836;
    --entrante: #262433; --saliente: #2d2650; --ia: #1d2d3d; --humano: #3a3220;
    --sombra: none;
    --a0: #2d2650; --a0t: #c9bcff; --a1: #3d2418; --a1t: #f4b08c; --a2: #173322; --a2t: #8fdcb4;
    --a3: #1b2b40; --a3t: #a8c6f6; --a4: #3a1c2c; --a4t: #f2a7cb; --a5: #362c12; --a5t: #e8cb7a;
    color-scheme: dark;
  }
}
:root[data-tema="oscuro"] {
    --fondo: #16151d; --tarjeta: #1f1d29; --texto: #ecebf3; --sutil: #a4a0b8; --borde: #312e40; --carril: #1b1a24;
    --acento: #b4a1ff; --acento-texto: #16151d; --acento-suave: #2d2650;
    --serie: #9b84f2; --serie-2: #5f5299;
    --ok: #86efac; --ok-suave: #173322; --alerta: #fdba74; --alerta-suave: #3d2614;
    --info: #9cc3f5; --info-suave: #1b2b40; --gris-suave: #2a2836;
    --entrante: #262433; --saliente: #2d2650; --ia: #1d2d3d; --humano: #3a3220;
    --sombra: none;
    --a0: #2d2650; --a0t: #c9bcff; --a1: #3d2418; --a1t: #f4b08c; --a2: #173322; --a2t: #8fdcb4;
    --a3: #1b2b40; --a3t: #a8c6f6; --a4: #3a1c2c; --a4t: #f2a7cb; --a5: #362c12; --a5t: #e8cb7a;
    color-scheme: dark;
}

* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--fondo); color: var(--texto); font: 15px/1.5 var(--fuente);
  -webkit-font-smoothing: antialiased; }
a { color: var(--acento); }
h1 { font-size: 1.45rem; margin: .2rem 0 1rem; line-height: 1.25; font-weight: 750; letter-spacing: -.01em; }
h2 { font-size: 1.08rem; margin: 0 0 .75rem; font-weight: 700; }
h3 { font-size: .95rem; margin: 1rem 0 .5rem; font-weight: 700; }
code { font-family: var(--mono); font-size: .86em; background: var(--gris-suave); padding: .05rem .3rem; border-radius: 4px; }
main { max-width: 1280px; margin: 0 auto; padding: 1.25rem max(16px, env(safe-area-inset-left)) 3rem; }
.sutil, small { color: var(--sutil); font-weight: normal; }
small { display: block; font-size: .82rem; }
.vacio { color: var(--sutil); }
.oculto { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.demo { background: var(--acento); color: var(--acento-texto); text-align: center; padding: .3rem 1rem; font-size: .85rem; font-weight: 600; }
.icono { width: 1.15em; height: 1.15em; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round;
  stroke-linejoin: round; flex: none; vertical-align: -.2em; }

/* ── Cabecera ── */
.cabecera { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: .75rem 1.25rem;
  padding: .6rem max(16px, env(safe-area-inset-left)); background: var(--tarjeta); border-bottom: 1px solid var(--borde); }
.marca { font-weight: 800; text-decoration: none; color: var(--texto); letter-spacing: -.02em; font-size: 1.05rem; }
.selector { position: relative; }
.selector summary { list-style: none; display: inline-flex; align-items: center; gap: .5rem; cursor: pointer;
  padding: .3rem .7rem .3rem .3rem; border-radius: 999px; background: var(--gris-suave); font-weight: 650; max-width: 100%; }
.selector summary::-webkit-details-marker { display: none; }
.selector summary:hover { background: var(--acento-suave); }
.selector-nombre { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 16rem; }
.selector-lista { position: absolute; left: 0; top: calc(100% + 6px); min-width: 260px; list-style: none; margin: 0; padding: .35rem;
  background: var(--tarjeta); border: 1px solid var(--borde); border-radius: var(--radio-chico); box-shadow: 0 10px 30px rgb(20 16 40 / 16%); }
.selector-lista a { display: flex; align-items: center; gap: .6rem; padding: .45rem .55rem; border-radius: 8px; color: var(--texto); text-decoration: none; }
.selector-lista a:hover, .selector-lista a.activa { background: var(--acento-suave); }
.selector-lista small { font-size: .78rem; }
.selector-lista li:last-child { border-top: 1px solid var(--borde); margin-top: .3rem; padding-top: .3rem; }
.selector-lista li:last-child a { color: var(--sutil); font-size: .9rem; }
.marca-conexion { width: 28px; height: 28px; border-radius: 50%; display: inline-grid; place-items: center; flex: none;
  color: #fff; font-size: .7rem; font-weight: 800; letter-spacing: .02em; background: var(--c0); }
.marca-conexion.grande { width: 44px; height: 44px; border-radius: 12px; font-size: .95rem; }
.color-0 { background: var(--c0); } .color-1 { background: var(--c1); } .color-2 { background: var(--c2); } .color-3 { background: var(--c3); }
.color-4 { background: var(--c4); } .color-5 { background: var(--c5); } .color-6 { background: var(--c6); } .color-7 { background: var(--c7); }
.secciones { display: flex; gap: .2rem; }
.secciones a { display: inline-flex; align-items: center; gap: .4rem; padding: .4rem .8rem; border-radius: 999px;
  color: var(--sutil); text-decoration: none; font-weight: 550; }
.secciones a:hover { color: var(--texto); background: var(--gris-suave); }
.secciones a.activa { background: var(--acento-suave); color: var(--acento); font-weight: 700; }
.usuario { margin-left: auto; display: flex; align-items: center; gap: .9rem; }
.usuario form { margin: 0; }
.usuario .atras { display: none; }
.usuario a, .boton-icono { display: inline-flex; align-items: center; gap: .35rem; color: var(--sutil); text-decoration: none;
  background: none; border: 0; padding: .3rem .2rem; font: inherit; cursor: pointer; }
.usuario a:hover, .boton-icono:hover { color: var(--texto); }
.nombre { color: var(--texto); font-weight: 600; }
.contador { display: inline-block; min-width: 1.3rem; padding: 0 .35rem; border-radius: 999px; background: var(--alerta);
  color: #fff; font-size: .75rem; text-align: center; font-weight: 700; line-height: 1.3rem; }
.punto { width: .55rem; height: .55rem; border-radius: 50%; background: var(--sutil); flex: none; display: inline-block; }
.punto-ok { background: #22c55e; }

@media (max-width: 760px) {
  .marca, .ocultar-movil, .usuario a.ocultar-movil { display: none; }
  .cabecera { gap: .5rem; }
  .selector { min-width: 0; }
  .selector-nombre { max-width: 52vw; min-width: 0; }
  .usuario { flex: none; }
  .usuario .atras { display: inline-flex; font-weight: 600; }
  body:has(.atras) .volver { display: none; }
  body:has(.secciones) main { padding-bottom: calc(5rem + env(safe-area-inset-bottom)); }
  .secciones { position: fixed; left: 0; right: 0; bottom: 0; z-index: 30; display: grid; grid-template-columns: repeat(5, 1fr);
    background: var(--tarjeta); border-top: 1px solid var(--borde); padding: .25rem .25rem max(.35rem, env(safe-area-inset-bottom)); }
  .secciones a { flex-direction: column; gap: .1rem; font-size: .72rem; padding: .35rem 0; border-radius: 10px; }
  .secciones a.activa { background: none; }
  .secciones a .icono { width: 1.4rem; height: 1.4rem; }
  .secciones a.activa .icono { background: var(--acento-suave); border-radius: 999px; padding: .1rem .9rem; width: 3.2rem; }
  /* Al medio y más grande, «Resumen» como botón principal: Embudo y Flujos a su izquierda, Chats y Número a su derecha. */
  .secciones .seccion-embudo { order: 1; }
  .secciones .seccion-flujos { order: 2; }
  .secciones .seccion-resumen { order: 3; justify-content: center; padding: 0; }
  .secciones .seccion-chats { order: 4; }
  .secciones .seccion-numero { order: 5; }
  .secciones .seccion-resumen span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .secciones .seccion-resumen .icono, .secciones .seccion-resumen.activa .icono { box-sizing: border-box; width: 3.4rem; height: 3.4rem; padding: .85rem;
    margin-top: -1.1rem; border-radius: 50%; background: var(--acento); color: var(--acento-texto); box-shadow: 0 0 0 4px var(--tarjeta); }
  .secciones .seccion-resumen.activa .icono { box-shadow: 0 0 0 3px var(--tarjeta), 0 0 0 5px var(--acento); }
}

/* ── Piezas comunes ── */
.tarjeta { background: var(--tarjeta); border: 1px solid var(--borde); border-radius: var(--radio); padding: 1rem 1.15rem;
  box-shadow: var(--sombra); margin-bottom: 1rem; }
.columnas { display: grid; gap: 1rem; grid-template-columns: 1fr; }
@media (min-width: 900px) {
  .columnas { grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); align-items: start; }
  .columnas-chat, .columnas-editor, .columnas-embudo { grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr); }
}
@media (max-width: 899px) { .columnas-chat .lateral { order: -1; } }
.grilla { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
a.tarjeta { display: block; color: inherit; text-decoration: none; }
a.tarjeta:hover { border-color: var(--acento); }
.tarjetas-lista { list-style: none; padding: 0; margin: 0; }
.tarjetas-lista h2 { margin-bottom: .25rem; }
.lateral .tarjeta { margin-bottom: 1rem; }

.estado { display: inline-block; font-size: .78rem; font-weight: 650; padding: .1rem .6rem; border-radius: 999px;
  vertical-align: middle; margin-left: .3rem; }
.estado-ok { background: var(--ok-suave); color: var(--ok); }
.estado-alerta { background: var(--alerta-suave); color: var(--alerta); }
.estado-neutro { background: var(--gris-suave); color: var(--sutil); }
.codigo-vincular { margin: 1rem 0; text-align: center; font: 700 clamp(1.7rem, 9vw, 2.4rem)/1.2 var(--mono); letter-spacing: .08em;
  white-space: nowrap; user-select: all; }
.instalar { margin: 1rem 0 0; }
.instalar .ancho-completo { display: inline-flex; align-items: center; gap: .45rem; margin-top: 0; }
.instalar .pasos-solicitud { margin: 1rem 0 0; }
.instalar p { margin: .8rem 0 0; }
.instalar [hidden], [data-push-mensaje][hidden] { display: none; }
.qr { margin: 1rem 0; text-align: center; }
.qr svg { width: min(280px, 100%); height: auto; background: #fff; border-radius: 8px; }
.qr figcaption { font-size: .85rem; color: var(--sutil); }
.datos { display: grid; grid-template-columns: auto 1fr; gap: .25rem 1rem; margin: 0; }
.datos dt { color: var(--sutil); }
.datos dd { margin: 0; }
.datos-grandes { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: .6rem; margin-bottom: 1rem; }
.dato { display: flex; flex-direction: column; padding: .75rem .85rem; border-radius: var(--radio-chico); background: var(--fondo);
  color: inherit; text-decoration: none; border: 1px solid transparent; }
a.dato:hover { border-color: var(--acento); }
.dato strong { font-size: 1.6rem; line-height: 1.1; font-variant-numeric: tabular-nums; font-weight: 750; }
.dato span { color: var(--sutil); font-size: .88rem; }

.aviso { display: flex; gap: .5rem; align-items: flex-start; padding: .65rem .9rem; border-radius: var(--radio-chico); margin: 0 0 1rem; }
.aviso > ul { margin: .3rem 0 0; padding-left: 1.2rem; }
.aviso:has(> ul) { display: block; }
.aviso-ok { background: var(--ok-suave); color: var(--ok); }
.aviso-error { background: var(--alerta-suave); color: var(--alerta); }
.aviso-info { background: var(--info-suave); color: var(--info); }
.aviso a { color: inherit; font-weight: 600; }
.aviso-flotante { position: fixed; z-index: 70; left: 50%; top: 4.2rem; transform: translateX(-50%); width: max-content;
  max-width: calc(100vw - 32px); box-shadow: 0 8px 24px rgb(20 16 40 / 18%); font-weight: 600; }
.aviso-flotante.aviso-error { cursor: pointer; }
.aviso-flotante .enlace { margin-left: .6rem; }
.aviso-flotante.aviso-ok, .aviso-flotante.aviso-info { animation: aviso-sale .4s ease-in 5s forwards; }
@keyframes aviso-sale { to { opacity: 0; visibility: hidden; transform: translate(-50%, -8px); } }
@media (prefers-reduced-motion: reduce) { .aviso-flotante.aviso-ok, .aviso-flotante.aviso-info { animation-duration: .01s; } }

button, .boton { font: inherit; font-weight: 600; padding: .45rem .95rem; border-radius: var(--radio-chico); border: 1px solid var(--borde);
  background: var(--tarjeta); color: var(--texto); cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: .4rem; }
button:hover, .boton:hover { border-color: var(--acento); }
button.ocupado { opacity: .6; cursor: progress; }
button.primario, .boton.primario { background: var(--acento); border-color: var(--acento); color: var(--acento-texto); }
button.peligro { color: var(--alerta); border-color: var(--alerta); }
button.enlace { background: none; border: none; padding: 0; color: var(--acento); text-decoration: underline; font-weight: 500; }
button:disabled { opacity: .5; cursor: not-allowed; }
input, select, textarea { font: inherit; color: var(--texto); background: var(--tarjeta); border: 1px solid var(--borde);
  border-radius: var(--radio-chico); padding: .45rem .65rem; width: 100%; }
input:focus, select:focus, textarea:focus, button:focus-visible, a:focus-visible, summary:focus-visible {
  outline: 2px solid var(--acento); outline-offset: 1px; }
textarea { resize: vertical; line-height: 1.45; }
textarea.codigo { font-family: var(--mono); font-size: .85rem; }
input[type=checkbox] { width: auto; accent-color: var(--acento); }
.formulario { display: flex; flex-direction: column; gap: .9rem; }
.formulario label { display: flex; flex-direction: column; gap: .3rem; font-weight: 550; }
.formulario fieldset { border: 1px solid var(--borde); border-radius: var(--radio-chico); padding: .8rem 1rem 1rem;
  display: flex; flex-direction: column; gap: 1rem; }
.formulario legend { font-weight: 700; padding: 0 .3rem; }
.campo-titulo { font-family: var(--mono); font-size: .9rem; }
.numeros { display: grid; gap: .8rem; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); }
.numeros label { font-weight: 400; font-size: .92rem; }
.ayuda { color: var(--sutil); font-size: .9rem; margin: 0; }
.en-linea { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; margin: 0; }
.en-linea input, .en-linea select { width: auto; flex: 1 1 140px; }
.fila-acciones { display: flex; flex-wrap: wrap; gap: 1rem; align-items: flex-start; }
.check { display: flex; gap: .5rem; align-items: center; font-weight: 400; }

.etiqueta { display: inline-block; font-size: .74rem; font-weight: 600; padding: .08rem .55rem; border-radius: 999px;
  background: var(--gris-suave); color: var(--sutil); }
.etiqueta-flujo { background: var(--info-suave); color: var(--info); }
.etiqueta-pausa, .etiqueta-alerta { background: var(--alerta-suave); color: var(--alerta); }
.etiqueta-ok { background: var(--ok-suave); color: var(--ok); }
.etiqueta-gris { background: var(--gris-suave); color: var(--sutil); }
.etiquetas-editables { list-style: none; padding: 0; margin: 0 0 .8rem; display: flex; flex-wrap: wrap; gap: .5rem .9rem; }
.etiquetas-editables li { display: flex; gap: .35rem; align-items: center; }
.etiquetas-editables form { margin: 0; font-size: .82rem; }

/* ── Chats: bandeja ── */
.encabezado { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem 1rem; margin-bottom: 1rem; }
.encabezado h1 { margin: 0; }
.encabezado .sutil { font-size: .9rem; }
.encabezado .acciones { margin-left: auto; display: flex; gap: .4rem; flex-wrap: wrap; align-items: center; font-size: .88rem; }
.encabezado .acciones .boton { padding: .3rem .75rem; font-size: .85rem; }
.filtros { display: flex; flex-wrap: wrap; gap: .6rem; align-items: center; margin-bottom: 1rem; }
.buscador { position: relative; flex: 1 1 240px; max-width: 360px; }
.buscador .icono { position: absolute; left: .85rem; top: 50%; transform: translateY(-50%); color: var(--sutil); }
.buscador input { padding-left: 2.4rem; border-radius: 999px; background: var(--tarjeta); }
.filtros select { width: auto; border-radius: 999px; padding: .4rem .8rem; }
.filtros label { display: inline-flex; align-items: center; gap: .4rem; font-size: .88rem; color: var(--sutil); }
.alcance { display: flex; width: max-content; max-width: 100%; overflow-x: auto; scrollbar-width: none; margin: 0 0 1rem; }
.alcance a { white-space: nowrap; flex: none; }
.avatar { width: 30px; height: 30px; border-radius: 50%; display: inline-grid; place-items: center; font-size: .72rem; font-weight: 750; flex: none;
  background: var(--a0); color: var(--a0t); }
.avatar.grande { width: 44px; height: 44px; font-size: .95rem; }
.avatar.mediano { width: 40px; height: 40px; font-size: .85rem; }
.av-0 { background: var(--a0); color: var(--a0t); } .av-1 { background: var(--a1); color: var(--a1t); } .av-2 { background: var(--a2); color: var(--a2t); }
.av-3 { background: var(--a3); color: var(--a3t); } .av-4 { background: var(--a4); color: var(--a4t); } .av-5 { background: var(--a5); color: var(--a5t); }
.tono-alerta { color: var(--alerta); } .tono-acento { color: var(--acento); } .tono-ok { color: var(--ok); } .tono-gris { color: var(--sutil); }

.menu { position: relative; }
.menu > summary { list-style: none; cursor: pointer; }
.menu > summary::-webkit-details-marker { display: none; }
.menu-caja { position: absolute; right: 0; top: calc(100% + 6px); z-index: 15; min-width: 150px; padding: .4rem; background: var(--tarjeta);
  border: 1px solid var(--borde); border-radius: var(--radio-chico); box-shadow: 0 10px 30px rgb(20 16 40 / 16%); }
.menu-caja > a { display: block; padding: .4rem .6rem; border-radius: 8px; text-decoration: none; color: var(--texto); }
.menu-caja > a:hover { background: var(--acento-suave); }

/* Tres columnas de alto completo; cada una se desplaza por su cuenta. */
body:has(.bandeja) { height: 100dvh; display: flex; flex-direction: column; overflow: hidden; }
body:has(.bandeja) main { flex: 1; min-height: 0; width: 100%; max-width: none; padding: 0; display: flex; flex-direction: column; }
body:has(.bandeja) main > .aviso { margin: .5rem .8rem; flex: none; }
.bandeja { flex: 1; min-height: 0; display: grid; grid-template-columns: 340px minmax(0, 1fr); }
.bandeja.con-chat { grid-template-columns: 340px minmax(0, 1fr) 290px; }
.bandeja > * { min-height: 0; min-width: 0; }
.bandeja-lista { overflow-y: auto; background: var(--tarjeta); border-right: 1px solid var(--borde); position: relative; }
.bandeja-filtros { padding: .8rem .9rem .2rem; }
.bandeja-titulo { display: flex; align-items: center; justify-content: space-between; margin-bottom: .6rem; }
.bandeja-titulo h1, .bandeja-titulo .titulo { margin: 0; font-size: 1.3rem; font-weight: 750; }
.bandeja-filtros .alcance { margin-bottom: .6rem; }
.bandeja-filtros .filtros { margin: 0; gap: .4rem; }
.bandeja-filtros .buscador { flex: 1 1 100%; max-width: none; }
.bandeja-filtros .buscador input { background: var(--gris-suave); }
.mas-filtros { width: 100%; }
.mas-filtros summary { cursor: pointer; font-size: .85rem; color: var(--sutil); list-style: none; display: inline-flex; gap: .35rem; align-items: center; padding: .2rem 0; }
.mas-filtros summary::-webkit-details-marker { display: none; }
.mas-filtros-caja { display: grid; gap: .4rem; padding: .3rem 0 .5rem; }
.mas-filtros-caja label { justify-content: space-between; }
.mas-filtros-caja select { width: 62%; }
.vistas { position: sticky; top: 0; z-index: 5; display: flex; gap: .25rem; padding: .5rem .9rem; overflow-x: auto; scrollbar-width: none;
  background: var(--tarjeta); border-bottom: 1px solid var(--borde); }
.vistas a { flex: none; padding: .25rem .5rem; border-radius: 999px; font-size: .8rem; font-weight: 600; text-decoration: none;
  color: var(--sutil); background: var(--gris-suave); white-space: nowrap; }
.vistas a:hover { color: var(--texto); }
.vistas a.activa { background: var(--acento); color: var(--acento-texto); }
.vistas .n { font-variant-numeric: tabular-nums; }
.aviso-bot-enlace { margin: 0; padding: .5rem .9rem; font-size: .85rem; background: var(--alerta-suave); }
.aviso-bot-enlace a { color: var(--alerta); font-weight: 600; text-decoration: none; }
.resumen-lista { margin: 0; padding: .45rem .9rem; font-size: .8rem; }
.bandeja-nada { padding: 1.5rem .9rem; margin: 0; text-align: center; }
.ver-mas { text-align: center; margin: .8rem 0 1.2rem; }
.chats { list-style: none; margin: 0; padding: 0; }
.ficha { display: flex; gap: .7rem; padding: .65rem .9rem; color: inherit; text-decoration: none; border-top: 1px solid var(--borde); }
.ficha:hover { background: var(--gris-suave); }
.ficha.actual { background: var(--acento-suave); }
.ficha:focus-visible { outline: 2.5px solid var(--acento); outline-offset: -3px; }
.ficha-cuerpo { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: .1rem; }
.ficha-cabeza { display: flex; align-items: center; gap: .55rem; min-width: 0; }
.ficha-nombre { font-weight: 650; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ficha.nueva .ficha-nombre { font-weight: 800; }
.ficha-cabeza time { margin-left: auto; font-size: .74rem; color: var(--sutil); white-space: nowrap; }
.ficha-previa { flex: 1; min-width: 0; font-size: .86rem; color: var(--sutil); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ficha.nueva .ficha-previa { color: var(--texto); }
.ficha-nuevos { flex: none; min-width: 1.3rem; padding: 0 .35rem; border-radius: 999px; background: var(--acento); color: var(--acento-texto);
  font-size: .72rem; font-weight: 750; text-align: center; line-height: 1.3rem; }
.ficha-estado { font-size: .8rem; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.ficha-estado.tono-gris { font-weight: 500; }
.ficha-pie { display: flex; gap: .3rem; flex-wrap: wrap; align-items: center; margin-top: .15rem; }
.ficha-pie .etiqueta { font-size: .72rem; }
.ficha-numero { display: inline-flex; align-items: center; gap: .25rem; font-size: .72rem; font-weight: 600; color: var(--acento);
  border: 1px solid var(--acento); border-radius: 999px; padding: 0 .5rem; }
.bandeja-vacia { display: grid; place-content: center; text-align: center; color: var(--sutil); padding: 2rem; }
.bandeja-vacia .icono { width: 2.4rem; height: 2.4rem; }
.bandeja .lateral { overflow-y: auto; background: var(--tarjeta); border-left: 1px solid var(--borde); padding: .4rem 1rem 1.5rem; }
.bandeja .lateral > section { padding: .9rem 0; border-bottom: 1px solid var(--borde); }
.bandeja .lateral > section:last-child { border-bottom: none; }
.bandeja .lateral h2 { font-size: .95rem; margin-bottom: .5rem; }
.bandeja .lateral h3 { font-size: .85rem; }
.bandeja .lateral p { margin: 0 0 .6rem; font-size: .88rem; }
.bandeja .lateral textarea { width: 100%; resize: vertical; margin-bottom: .4rem; }
.bandeja .lateral button:not(.enlace), .bandeja .lateral input, .bandeja .lateral select, .bandeja .lateral textarea { font-size: .88rem; }
.bandeja .lateral .en-linea { display: flex; gap: .4rem; }
.bandeja .lateral .en-linea > input:not([type=hidden]), .bandeja .lateral .en-linea select { flex: 1; min-width: 0; }
.cerrar-detalles, .ver-detalles, .chat-cabecera .volver { display: none; }

@media (max-width: 1180px) {
  .bandeja.con-chat { grid-template-columns: 320px minmax(0, 1fr); }
  .ver-detalles { display: inline-flex; }
  .bandeja .lateral { display: none; }
  .bandeja .lateral:target { display: block; position: fixed; inset: 0 0 0 auto; width: min(360px, 100%); z-index: 40; box-shadow: 0 0 40px rgb(20 16 40 / 30%); }
  .cerrar-detalles { display: inline-flex; padding: .7rem 0; }
}
@media (max-width: 760px) {
  .bandeja, .bandeja.con-chat { grid-template-columns: minmax(0, 1fr); }
  .bandeja-vacia, .con-chat .bandeja-lista { display: none; }
  .bandeja-lista { border-right: none; padding-bottom: 5rem; }
  .chat-cabecera .volver { display: inline-flex; }
  /* Con un chat abierto, la conversación usa toda la pantalla. */
  body:has(.con-chat) .cabecera, body:has(.con-chat) .demo { display: none; }
}

/* ── Conversación ── */
.conversacion { background: var(--carril); display: flex; flex-direction: column; }
.chat-cabecera { display: flex; align-items: center; gap: .7rem; padding: .55rem .9rem; background: var(--tarjeta); border-bottom: 1px solid var(--borde); }
.chat-quien { min-width: 0; flex: 1; }
.chat-quien h1 { margin: 0; font-size: 1.08rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chat-quien .sutil { display: block; font-size: .82rem; }
.chat-acciones { display: flex; gap: .4rem; align-items: center; flex: none; }
.chat-acciones form { margin: 0; }
.chat-acciones button, .chat-acciones .boton { padding: .35rem .8rem; font-size: .88rem; }
.ventana { margin: 0; padding: .35rem .9rem; font-size: .82rem; color: var(--info); background: var(--info-suave); }
.ventana.pronto { color: var(--alerta); background: var(--alerta-suave); font-weight: 600; }
.iniciar-flujo { display: flex; flex-wrap: wrap; gap: .4rem .6rem; align-items: center; margin: 0; }
.iniciar-flujo select { flex: 1 1 9rem; width: auto; min-width: 0; }
#chat-flujo .iniciar-flujo { padding: .45rem .9rem; font-size: .88rem; border-top: 1px solid var(--borde); }
#chat-flujo .iniciar-flujo span { flex: 1 1 11rem; }
#lado-flujo .iniciar-flujo { margin-top: .6rem; }
.pendiente { display: flex; gap: .6rem; justify-content: space-between; margin: 0; padding: .35rem .9rem; font-size: .84rem; color: var(--alerta); background: var(--alerta-suave); }
.dia { align-self: center; margin: .5rem 0 .2rem; }
.dia span { font-size: .75rem; font-weight: 650; color: var(--sutil); background: var(--tarjeta); border: 1px solid var(--borde);
  border-radius: 999px; padding: .1rem .7rem; }
/* column-reverse: el desplazamiento parte abajo, en el mensaje más reciente (sin JavaScript). */
.desplazable { display: flex; flex-direction: column-reverse; max-height: 75vh; overflow-y: auto; }
.conversacion .desplazable { flex: 1; min-height: 0; max-height: none; padding: .8rem .9rem; }
.conversacion .desplazable > #hilo { margin-bottom: auto; }
.mensajes { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .55rem; }
.mensaje { max-width: 85%; display: flex; flex-direction: column; align-items: flex-start; align-self: flex-start; }
.mensaje.saliente { align-self: flex-end; align-items: flex-end; }
.burbuja { padding: .5rem .75rem; border-radius: 14px; white-space: pre-wrap; overflow-wrap: anywhere;
  background: var(--entrante); border: 1px solid var(--borde); }
.saliente .burbuja { background: var(--saliente); border-color: transparent; }
.por-ai .burbuja { background: var(--ia); }
.por-human .burbuja { background: var(--humano); }
.con-media { padding: .3rem; max-width: 280px; }
.con-media img, .con-media video { display: block; max-width: 100%; max-height: 340px; border-radius: 10px; }
.con-media img { min-height: 40px; }
.con-media .pie-media { display: block; padding: .35rem .4rem .15rem; }
.con-audio { padding: .35rem; }
.con-audio audio { display: block; width: 250px; max-width: 100%; }
.archivo { display: inline-flex; gap: .4rem; align-items: center; font-weight: 600; }
.grupo-flujo { align-self: stretch; }
.grupo-flujo > details > summary { cursor: pointer; list-style: none; width: max-content; max-width: 100%; margin-left: auto; font-size: .82rem; color: var(--sutil);
  background: var(--saliente); border-radius: 999px; padding: .3rem .8rem; }
.grupo-flujo > details > summary::-webkit-details-marker { display: none; }
.grupo-flujo .mensajes { margin-top: .55rem; }
.comprobante { margin: .3rem 0 0; font-size: .85rem; }
div.comprobante { background: var(--tarjeta); border: 1px solid var(--borde); border-radius: 12px; padding: .5rem .7rem; }
.comprobante p { margin: 0 0 .4rem; }
p.comprobante.valido { color: var(--ok); font-weight: 600; }
.comprobante form { display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; margin: 0; }
.comprobante label { display: inline-flex; gap: .35rem; align-items: center; }
.comprobante input { width: 6rem; padding: .3rem .5rem; }
.comprobante button, .comprobante .boton { padding: .3rem .75rem; font-size: .85rem; }
.comprobante button.valido { background: var(--ok); border-color: var(--ok); color: var(--tarjeta); }
.mensaje .meta { font-size: .74rem; color: var(--sutil); margin-top: .15rem; }
/* «Probar la IA»: notas de lo que haría el bot y el formulario de la clienta. */
.nota-prueba { align-self: center; max-width: 92%; text-align: center; }
.nota-prueba span { display: inline-block; font-size: .8rem; color: var(--sutil); background: var(--tarjeta);
  border: 1px dashed var(--borde); border-radius: var(--radio-chico); padding: .3rem .7rem; }
.chat-prueba { margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--borde); }
.acciones-fila { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; }
.historial { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: .45rem; }
.historial .sutil { display: block; font-size: .85rem; }
.historial form { display: inline; }

/* ── Tablas, embudo, editor, cuentas ── */
.tabla-scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: .93rem; }
th, td { text-align: left; padding: .5rem .55rem; border-bottom: 1px solid var(--borde); vertical-align: top; }
thead th { color: var(--sutil); font-weight: 650; font-size: .8rem; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.barra-col { width: 28%; min-width: 80px; }
.paso-espera td, .paso-recordatorio td, .paso-seguimiento td { color: var(--sutil); }
.conteos { list-style: none; padding: 0; margin: 0; }
.conteos li { display: flex; justify-content: space-between; gap: 1rem; padding: .3rem 0; border-bottom: 1px dashed var(--borde); }
.conteos strong { font-variant-numeric: tabular-nums; }
.diferencias td { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 12rem; }
.diferencias .antes { background: var(--alerta-suave); }
.diferencias .despues { background: var(--ok-suave); }
.diff-lineas { list-style: none; margin: 0 0 1rem; padding: .4rem 0; border: 1px solid var(--borde); border-radius: var(--radio-chico);
  font-size: .9rem; max-height: 32rem; overflow: auto; }
.diff-lineas li { white-space: pre-wrap; overflow-wrap: anywhere; padding: .05rem .7rem .05rem 1.6rem; position: relative; }
.diff-lineas li > span[aria-hidden] { position: absolute; left: .55rem; font-weight: 700; }
.diff-igual { color: var(--sutil); }
.diff-mas { background: var(--ok-suave); }
.diff-menos { background: var(--alerta-suave); text-decoration: line-through; text-decoration-color: color-mix(in srgb, currentColor 40%, transparent); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
details summary { cursor: pointer; color: var(--acento); }
details[open] { padding-top: .4rem; }
.selector[open] { padding-top: 0; }
.selector summary { color: var(--texto); }
.pestanas-chicas { display: flex; gap: 1.25rem; margin: 0 0 1rem; }
.pestanas-chicas a { padding: .5rem .1rem; text-decoration: none; color: var(--sutil); border-bottom: 2px solid transparent; }
.pestanas-chicas a.activa { color: var(--texto); border-color: var(--acento); font-weight: 650; }
.htmx-request { opacity: .6; transition: opacity .2s; }

/* ── Resumen ── */
.segmentos { display: inline-flex; background: var(--gris-suave); border-radius: 999px; padding: 3px; }
.segmentos a { padding: .3rem .9rem; border-radius: 999px; color: var(--sutil); text-decoration: none; font-weight: 600; font-size: .88rem; }
.segmentos a.activa { background: var(--tarjeta); color: var(--texto); box-shadow: var(--sombra); }
.encabezado .rango { position: relative; }
.rango summary { list-style: none; cursor: pointer; padding: .3rem .9rem; border-radius: 999px; background: var(--gris-suave);
  color: var(--sutil); font-weight: 600; font-size: .88rem; }
.rango summary::-webkit-details-marker { display: none; }
.rango summary.activa, .rango[open] summary { background: var(--tarjeta); color: var(--texto); box-shadow: var(--sombra); }
.rango-form { position: absolute; right: 0; top: calc(100% + .4rem); z-index: 10; display: flex; flex-wrap: wrap; align-items: flex-end;
  gap: .6rem; width: max-content; max-width: min(92vw, 420px); padding: .8rem; background: var(--tarjeta); border: 1px solid var(--borde);
  border-radius: var(--radio); box-shadow: var(--sombra); }
.rango-form label { display: flex; flex-direction: column; gap: .2rem; font-size: .82rem; color: var(--sutil); font-weight: 600; }
/* ── Resumen de ventas: un tablero que cabe en la pantalla (gráfico al medio, detalle a la derecha) ── */
.tablero-ventas { display: flex; flex-direction: column; gap: .7rem; }
.tablero-ventas .tarjeta { margin: 0; }
.tv-cabeza { margin-bottom: 0; }
.tv-cabeza h1 { font-size: 1.25rem; margin: 0; }
.tv-cabeza .alcance { margin: 0 0 0 auto; }
.tv-cabeza .segmentos a, .tv-cabeza .rango summary { padding: .22rem .75rem; font-size: .82rem; }
.sobretitulo { color: var(--sutil); font-size: .68rem; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; line-height: 1.3; }
.kpis-fila { display: flex; gap: .5rem; }
.kpi { background: var(--tarjeta); border: 1px solid var(--borde); border-radius: var(--radio-chico); padding: .5rem .7rem;
  box-shadow: var(--sombra); display: flex; flex-direction: column; gap: .05rem; min-width: 0; flex: 1 1 0; }
.kpi > span { color: var(--sutil); font-size: .74rem; font-weight: 600; overflow-wrap: anywhere; }
.kpi strong { font-size: 1.2rem; line-height: 1.2; font-weight: 750; font-variant-numeric: tabular-nums; letter-spacing: -.01em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kpi small { font-size: .68rem; color: var(--sutil); line-height: 1.3; }
.kpi-principal { flex: 2.1 1 0; background: var(--acento-suave); border-color: transparent; }
.kpi-principal .monto { font-size: 1.85rem; line-height: 1.05; font-weight: 800; letter-spacing: -.03em; color: var(--texto); }
.kpi-conversion strong { color: var(--acento); }
.tv-cuerpo { display: grid; gap: .7rem; grid-template-columns: minmax(0, 1.75fr) minmax(320px, 1fr); align-items: stretch; }
@media (max-width: 1240px) { .tv-cuerpo { grid-template-columns: minmax(0, 1.4fr) minmax(360px, 1fr); } }
.grafico-tarjeta { display: flex; flex-direction: column; min-width: 0; }
.tv-lado { display: flex; flex-direction: column; gap: .7rem; min-width: 0; }
.tv-lado .tarjeta { padding: .7rem .85rem; }
.tv-lado h2 { font-size: .92rem; margin: 0 0 .4rem; }
.tabla-chica table { font-size: .8rem; }
.tabla-chica th, .tabla-chica td { padding: .3rem .4rem; }
.tabla-chica thead th { font-size: .7rem; }
.tabla-chica .campana { font-size: .68rem; }
.tabla-chica .etiqueta { font-size: .68rem; }
.tabla-chica .nota-tabla { font-size: .7rem; line-height: 1.35; margin: -.2rem 0 .4rem; }
@media (min-width: 1000px) and (min-height: 600px) {
  /* El tablero ocupa justo el alto de la ventana: el gráfico crece y el detalle de la derecha se desplaza solo. */
  body:has(.tablero-ventas) { height: 100dvh; display: flex; flex-direction: column; overflow: hidden; }
  body:has(.tablero-ventas) main { flex: 1; min-height: 0; width: 100%; max-width: 1480px; padding-top: .8rem; padding-bottom: .8rem;
    display: flex; flex-direction: column; }
  .tablero-ventas { flex: 1; min-height: 0; }
  .tv-cuerpo { flex: 1; min-height: 0; }
  .grafico-tarjeta { min-height: 0; overflow: auto; }
  .grafico-tarjeta .grafico { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .grafico-tarjeta .grafico-area { flex: 1; height: auto; min-height: 140px; }
  .grafico-tarjeta .grafico-vacio { flex: 1; display: grid; place-items: center; }
  .tv-lado { min-height: 0; overflow-y: auto; padding-right: 2px; }
  .avisos-ventas { max-height: 5.2rem; overflow-y: auto; }
}
@media (max-width: 999px) {
  .kpis-fila { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kpi-principal { grid-column: span 2; }
  .tv-cuerpo { grid-template-columns: minmax(0, 1fr); }
  .tv-cabeza .alcance { margin: 0; }
}
.nota-grafico { font-size: .7rem; margin: .4rem 0 0; }
.tabla-flujos h2 { margin-top: 0; }
.tabla-flujos p.vacio { margin: 0; }
.etiqueta-ia { display: inline-flex; align-items: center; gap: .25rem; background: var(--acento-suave); color: var(--acento); }
.etiqueta-ia svg { width: .85rem; height: .85rem; }
.avisos-ventas { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .3rem; }
.avisos-ventas .aviso { margin: 0; align-items: center; flex-wrap: wrap; padding: .35rem .7rem; font-size: .8rem; }
.avisos-ventas .aviso span { flex: 1 1 16rem; }
.avisos-ventas .aviso a { color: inherit; font-weight: 700; white-space: nowrap; }
.meta h2 { margin: 0; font-size: 1rem; }
.meta > p.sutil { margin: .3rem 0 .2rem; font-size: .75rem; line-height: 1.4; }
.meta-cabeza { display: flex; align-items: baseline; flex-wrap: wrap; gap: .3rem .7rem; }
.meta-cabeza strong { font-size: .92rem; font-variant-numeric: tabular-nums; }
.meta-cabeza .sutil { font-size: .75rem; }
.meta-avance { margin-top: .45rem; }
.meta-avance .pista { height: .5rem; }
.meta-avance p { margin: .35rem 0 0; font-size: .8rem; font-variant-numeric: tabular-nums; }
.relleno.cumplida { background: var(--ok); }
.meta-cumplida { display: inline-flex; align-items: center; gap: .25rem; color: var(--ok); font-weight: 700; }
.meta-cumplida svg { width: 1rem; height: 1rem; }
.meta-editar { margin-top: .4rem; }
.meta-editar summary { font-weight: 600; font-size: .78rem; color: var(--acento); }
.meta-form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: .6rem; margin-top: .6rem; }
.meta-form label { display: flex; flex-direction: column; gap: .2rem; font-size: .82rem; color: var(--sutil); font-weight: 600; }
.meta-form input { width: 8rem; }
.meta-form select { width: auto; }
.tv-lado .meta-form { gap: .4rem; }
.tv-lado .meta-form label { font-size: .72rem; }
.tv-lado .meta-form input, .tv-lado .meta-form select, .tv-lado .meta-form button { padding: .3rem .5rem; font-size: .8rem; }
.meta-quitar { margin-top: .6rem; font-size: .85rem; }
.indicadores { display: flex; gap: .6rem; flex-wrap: wrap; }
.roas { background: var(--ok-suave); }
.roas strong { color: var(--ok); }
.roas-bajo { background: var(--alerta-suave); }
.roas-bajo strong { color: var(--alerta); }
.kpi-negativo strong { color: var(--alerta); }
.texto-alerta { color: var(--alerta); }
.nota-tabla { font-size: .85rem; margin: -.3rem 0 .6rem; }
.campana { display: block; color: var(--sutil); font-size: .78rem; }
tr.fila-pierde td.num:last-child { color: var(--alerta); font-weight: 700; }
.meta-ads { max-width: 760px; }
.meta-ads .tarjeta { margin: 0; }
.meta-ads h2 { margin-top: 0; }
.pasos-meta { padding-left: 1.2rem; display: flex; flex-direction: column; gap: .4rem; }
.meta-ads-form small { font-weight: 400; }
.meta-ads-cambiar { margin: .8rem 0; }
.meta-ads-cambiar summary { font-weight: 600; color: var(--acento); }
.meta-ads-facebook { margin: 1rem 0 .4rem; }
.boton-facebook { padding: .6rem 1.2rem; }
.meta-ads-manual { margin: 1rem 0 .4rem; }
.meta-ads-manual summary { font-weight: 600; color: var(--acento); cursor: pointer; }
.meta-ads-manual > :not(summary) { margin-top: .8rem; }
.cuentas-meta { gap: .5rem; }
.formulario .opcion-cuenta { flex-direction: row; align-items: flex-start; gap: .65rem; padding: .55rem .7rem; font-weight: 400;
  border: 1px solid var(--borde); border-radius: var(--radio-chico); cursor: pointer; }
.formulario .opcion-cuenta:has(input:checked) { border-color: var(--acento); }
.opcion-cuenta input { width: auto; margin-top: .2rem; accent-color: var(--acento); }
.opcion-cuenta span { display: flex; flex-direction: column; }
.opcion-cuenta small { color: var(--sutil); }
.numero-pagina { display: grid; gap: 1rem; grid-template-columns: minmax(0, 1fr) minmax(260px, 340px); align-items: start; }
.numero-pagina .tarjeta { margin: 0; }
.estado-conexion h2 { display: flex; align-items: center; gap: .3rem; flex-wrap: wrap; }
.conexion-cabeza { display: flex; align-items: center; gap: .75rem; margin-bottom: .75rem; }
.conexion-cabeza strong { display: block; font-size: 1.05rem; }
.conexion-cabeza .estado { margin-left: 0; }
.conexion-datos { display: flex; flex-wrap: wrap; gap: .25rem 1rem; color: var(--sutil); font-size: .9rem; margin-bottom: .5rem; }
.conexion-datos strong { color: var(--texto); }
@media (max-width: 1000px) {
  .numero-pagina { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 700px) {
  .encabezado .rango { flex-basis: 100%; }
  .rango-form { position: static; width: auto; max-width: none; margin-top: .5rem; }
}

/* ── Gráfico de columnas (una o dos series) ── */
.grafico { margin: 0; }
.grafico figcaption { display: flex; align-items: baseline; justify-content: space-between; gap: .5rem 1rem; flex-wrap: wrap; margin-bottom: .9rem; }
.grafico h3 { margin: 0; font-size: 1rem; }
.grafico-titulo { display: inline-flex; align-items: center; gap: .6rem; flex-wrap: wrap; }
.grafico-total { color: var(--sutil); font-size: .88rem; font-variant-numeric: tabular-nums; }
.grafico-vacio { color: var(--sutil); text-align: center; padding: 2.5rem 1rem; border: 1px dashed var(--borde); border-radius: 12px; margin: 0; }
.grafico-area { position: relative; height: 170px; margin: 1.4rem 0 0 2rem; }
.grafico-lineas { position: absolute; inset: 0; }
.grafico-lineas .linea { position: absolute; left: 0; right: 0; border-top: 1px solid var(--borde); }
.grafico-lineas em { position: absolute; right: calc(100% + .45rem); top: -.55em; font-style: normal; font-size: .72rem; color: var(--sutil);
  font-variant-numeric: tabular-nums; line-height: 1; }
.grafico-columnas, .grafico-x { list-style: none; margin: 0; padding: 0; display: flex; gap: 2px; }
.grafico-columnas { position: absolute; inset: 0; align-items: stretch; }
.grafico-columnas li { flex: 1 1 0; min-width: 0; position: relative; display: flex; align-items: flex-end; justify-content: center; outline: none; }
.grafico-columnas li:hover, .grafico-columnas li:focus-visible { background: var(--gris-suave); border-radius: 6px 6px 0 0; }
.grafico-columnas li:focus-visible { box-shadow: 0 0 0 2px var(--acento); }
.barra { position: relative; display: block; width: 100%; max-width: 24px; background: var(--serie); border-radius: 4px 4px 0 0; }
.barra.cero { background: none; }
.barras { display: flex; align-items: flex-end; justify-content: center; gap: 2px; width: 100%; max-width: 30px; height: 100%; }
.barras .barra { flex: 1 1 0; max-width: 14px; }
.serie-a { background: var(--serie-2); }
.serie-b { background: var(--serie); }
.leyenda { display: inline-flex; gap: .8rem; font-size: .8rem; color: var(--sutil); flex-basis: 100%; }
.leyenda > span { display: inline-flex; align-items: center; gap: .3rem; }
.muestra { display: inline-block; width: .7rem; height: .7rem; border-radius: 3px; }
.barra .valor { position: absolute; bottom: calc(100% + .2rem); left: 50%; transform: translateX(-50%); font-size: .75rem;
  font-weight: 700; color: var(--texto); font-variant-numeric: tabular-nums; }
.dato-flotante { display: none; position: absolute; z-index: 5; bottom: calc(100% + .4rem); left: 50%; transform: translateX(-50%);
  width: max-content; max-width: 220px; background: var(--texto); color: var(--fondo); border-radius: 8px; padding: .4rem .6rem;
  font-size: .78rem; line-height: 1.35; box-shadow: 0 6px 18px rgb(20 16 40 / 22%); pointer-events: none; }
.dato-flotante strong { display: block; font-weight: 700; }
.grafico-columnas li:hover .dato-flotante, .grafico-columnas li:focus-visible .dato-flotante { display: block; }
.grafico-columnas li:first-child .dato-flotante { left: 0; transform: none; }
.grafico-columnas li:last-child .dato-flotante { left: auto; right: 0; transform: none; }
.grafico-x { margin: .35rem 0 0 2rem; }
.grafico-x li { flex: 1 1 0; min-width: 0; text-align: center; font-size: .72rem; color: var(--sutil); white-space: nowrap; overflow: visible; }
.grafico-tabla { margin-top: .75rem; font-size: .88rem; }
.grafico-tabla summary { font-weight: 600; font-size: .85rem; }
.grafico-tabla table { margin-top: .4rem; }

/* ── Embudo ── */
.embudo-principal { display: flex; flex-direction: column; gap: 1rem; min-width: 0; }
.embudo-principal .tarjeta { margin: 0; }
.etapas { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .35rem; }
.etapa { display: flex; flex-direction: column; gap: .35rem; padding: .55rem .7rem; border-radius: var(--radio-chico); background: var(--fondo); }
.etapa-texto { display: flex; align-items: baseline; gap: .6rem; }
.etapa-texto span { flex: 1; min-width: 0; font-weight: 550; }
.etapa-texto strong { font-size: 1.25rem; font-variant-numeric: tabular-nums; }
.etapa-texto em { font-style: normal; color: var(--sutil); font-size: .85rem; min-width: 3.2rem; text-align: right; font-variant-numeric: tabular-nums; }
.etapa .pista { height: .7rem; }
.caida { color: var(--sutil); font-size: .82rem; padding: 0 .7rem; }
.caida span { font-size: .7rem; }
.pista { display: block; width: 100%; height: .55rem; border-radius: 999px; background: var(--gris-suave); overflow: hidden; }
.relleno { display: block; height: 100%; background: var(--serie); border-radius: 999px; }
.secuencia-titulo { margin: 1.2rem 0 .3rem; font-size: .95rem; }
.secuencia-titulo:first-of-type { margin-top: .6rem; }
table.embudo td { vertical-align: middle; }
table.embudo td:first-child { overflow-wrap: anywhere; }
.tipo { display: inline-block; font-size: .72rem; font-weight: 650; padding: .1rem .45rem; border-radius: 999px; margin-right: .3rem;
  background: var(--acento-suave); color: var(--acento); white-space: nowrap; }
.tipo-espera, .tipo-recordatorio, .tipo-seguimiento { background: var(--gris-suave); color: var(--sutil); }
@media (max-width: 600px) {
  table.embudo .barra-col { display: none; }
  table.embudo th, table.embudo td { padding: .5rem .35rem; }
  .tipo { display: table; margin: 0 0 .2rem; }
}

/* ── Flujos: lista y editor ── */
.volver { margin: 0 0 .5rem; }
.volver a { display: inline-flex; align-items: center; gap: .25rem; color: var(--sutil); text-decoration: none; font-weight: 600; font-size: .9rem; }
.volver a:hover { color: var(--texto); }
.flujos-lista { list-style: none; margin: 0 0 1rem; padding: 0; display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); }
.flujos-lista .tarjeta { margin: 0; height: 100%; }
.flujo-tarjeta { position: relative; display: flex; flex-direction: column; gap: .55rem; }
.flujo-tarjeta:hover { border-color: var(--acento); }
.flujo-enlace { color: var(--texto); text-decoration: none; min-width: 0; }
.flujo-enlace::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
.flujo-tarjeta .interruptor-form { position: relative; z-index: 1; }
/* Interruptor encendido (verde) / apagado (rojo) */
.interruptor-form { margin: 0; display: inline-flex; }
button.interruptor { display: inline-flex; align-items: center; padding: 0; border: 0; border-radius: 999px; background: none;
  cursor: pointer; }
.interruptor-riel { position: relative; width: 2.9rem; height: 1.6rem; border-radius: 999px; flex: none; transition: background .2s; }
.interruptor-perilla { position: absolute; top: .2rem; left: .2rem; width: 1.2rem; height: 1.2rem; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 3px rgb(0 0 0 / 30%); transition: transform .2s; }
button.interruptor.encendido .interruptor-riel { background: #16a34a; }
button.interruptor.encendido .interruptor-perilla { transform: translateX(1.3rem); }
button.interruptor.apagado .interruptor-riel { background: #dc2626; }
button.interruptor:focus-visible { outline: 2.5px solid var(--acento); outline-offset: 2px; }
.encabezado .interruptor-form { align-self: center; }
.flujo-tarjeta-cabeza { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
.flujo-tarjeta-cabeza strong { font-size: 1.1rem; }
.flujo-tarjeta .sutil { font-size: .85rem; }
.frases { display: flex; flex-wrap: wrap; gap: .35rem; }
.frase { background: var(--gris-suave); border-radius: 999px; padding: .1rem .6rem; font-size: .85rem; }
.flujos-intro { margin: -.4rem 0 1rem; }
.donde-lista { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; font-size: .85rem; }
.donde-lista > .icono { color: var(--sutil); width: 1rem; height: 1rem; }
.donde-numero { border: 1px solid var(--borde); border-radius: 999px; padding: .05rem .55rem; }
.donde-numero.donde-actual { border-color: var(--acento); color: var(--acento); font-weight: 600; }
.donde-casillas { list-style: none; margin: 0; padding: 0; display: grid; gap: .5rem; }
.formulario label.casilla { flex-direction: row; display: flex; align-items: flex-start; gap: .55rem; font-weight: 500; cursor: pointer; }
.casilla input { margin-top: .2rem; width: 1.05rem; height: 1.05rem; flex: none; }
.casilla small { display: block; color: var(--sutil); font-size: .8rem; }
.formulario label.casilla:has(input:disabled) { cursor: default; }
.donde .formulario { gap: .75rem; margin-top: .7rem; }
.crear-flujo h2 { margin-bottom: .2rem; }
.crear-flujo-form { flex-direction: row; flex-wrap: wrap; align-items: flex-end; margin-top: .8rem; }
.crear-flujo-form label { flex: 1 1 220px; }

.editor-principal { min-width: 0; }
.editor-flujo .tarjeta { margin-bottom: 1rem; }
.editor-flujo h2 { margin: 0; }
.editor-flujo small { font-weight: 400; color: var(--sutil); font-size: .82rem; }
.inicio-campos { display: grid; gap: 1rem; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); margin-top: .8rem; }
.inicio-campos label { display: flex; flex-direction: column; gap: .3rem; font-weight: 600; }
.secuencia-cabeza { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; margin-bottom: .8rem; }
.secuencia-cabeza p { margin: .15rem 0 0; font-size: .88rem; }
button.peligro-texto { color: var(--alerta); font-size: .85rem; white-space: nowrap; }
.hilo { list-style: none; margin: 0; padding: .9rem; display: flex; flex-direction: column; gap: .75rem; background: var(--fondo);
  border-radius: 14px; }
.hilo-titulo { display: flex; align-items: center; gap: .35rem; font-size: .9rem; color: var(--sutil); margin: 1rem 0 .5rem; }
.paso-editor { align-self: flex-end; width: min(100%, 560px); display: flex; flex-direction: column; gap: .35rem; scroll-margin-top: 5rem; }
.paso-barra { display: flex; align-items: center; flex-wrap: wrap; gap: .3rem .6rem; font-size: .82rem; color: var(--sutil); }
.paso-barra .tipo { margin: 0; display: inline-flex; align-items: center; gap: .25rem; }
.paso-barra .tipo .icono { width: .9rem; height: .9rem; }
.tiempo { display: inline-flex; align-items: center; gap: .35rem; flex-wrap: wrap; }
.tiempo-campo { display: inline-flex; gap: .25rem; }
.tiempo-campo input, .tiempo-campo select { width: auto; padding: .15rem .35rem; font-size: .82rem; border-radius: 8px; }
.tiempo-campo .numero-corto { width: 3.6rem; text-align: right; font-variant-numeric: tabular-nums; }
.paso-acciones { margin-left: auto; display: inline-flex; gap: .1rem; }
.paso-acciones .boton-icono { padding: .3rem; border: none; background: none; border-radius: 8px; color: var(--sutil); }
.paso-acciones .boton-icono:hover:not(:disabled) { background: var(--gris-suave); color: var(--texto); }
.paso-acciones .boton-icono[value^="borrar"]:hover { color: var(--alerta); }
.paso-acciones .boton-icono:disabled { opacity: .3; }
.paso-acciones .icono { width: 1.05rem; height: 1.05rem; }
/* Con mouse, los botones de cada mensaje aparecen al pasar por encima (menos ruido); en el celular siempre se ven. */
@media (hover: hover) {
  .paso-acciones { opacity: 0; transition: opacity .12s; }
  .paso-editor:hover > .paso-barra .paso-acciones, .paso-editor:focus-within > .paso-barra .paso-acciones,
  .recordatorios li:hover .paso-acciones, .recordatorios li:focus-within .paso-acciones { opacity: 1; }
}
.burbuja-editor { background: var(--saliente); border: 1px solid transparent; border-radius: 14px 14px 4px 14px; padding: .6rem .8rem;
  resize: none; field-sizing: content; min-height: 3.2rem; line-height: 1.45; box-shadow: 0 1px 1px rgb(20 16 40 / 8%); }
.burbuja-editor:hover { border-color: var(--borde); }
.adjunto { display: flex; align-items: center; gap: .5rem; background: var(--saliente); border-radius: 14px 14px 4px 14px; padding: .5rem .7rem; }
.adjunto .icono { flex: none; color: var(--acento); width: 1.3rem; height: 1.3rem; }
.adjunto select, .adjunto input { background: var(--tarjeta); }
.nombre-pdf { display: flex; flex-direction: column; gap: .2rem; font-size: .82rem; color: var(--sutil); }
.paso-espera { align-self: stretch; width: 100%; border: 1px dashed var(--borde-fuerte, var(--borde)); border-radius: 14px; padding: .65rem .8rem;
  background: var(--tarjeta); }
.espera-linea { margin: 0; font-size: .9rem; display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; }
.espera-linea select { width: auto; padding: .15rem .4rem; font-size: .85rem; }
.recordatorios { list-style: none; margin: .4rem 0 0; padding: 0 0 0 1rem; display: flex; flex-direction: column; gap: .6rem;
  border-left: 2px solid var(--gris-suave); }
.recordatorios li { display: flex; flex-direction: column; gap: .3rem; scroll-margin-top: 5rem; }
button.agregar-chico { align-self: flex-start; font-size: .85rem; text-decoration: none; display: inline-flex; align-items: center; gap: .25rem; }
.agregar-chico .icono { width: .95rem; height: .95rem; }
.fin-secuencia { font-size: .85rem; margin: .7rem 0 0; }
/* «+» entre mensajes: agrega un bloque en esa posición */
.hilo > li.insertar { align-self: stretch; display: block; margin: -.35rem 0; scroll-margin-top: 5rem; }
.insertar details { display: block; }
.insertar summary { list-style: none; cursor: pointer; display: flex; align-items: center; width: 100%; height: 1.9rem; border-radius: 10px;
  border: 1.5px dashed var(--borde); color: var(--sutil); background: transparent; opacity: .75; transition: opacity .15s, background .15s; }
.insertar summary::before, .insertar summary::after { content: ""; flex: 1; height: 1.5px; margin: 0 .75rem; background: var(--borde); }
.insertar summary::-webkit-details-marker { display: none; }
.insertar summary .icono { width: 1.05rem; height: 1.05rem; flex: none; }
.hilo:hover .insertar summary, .insertar summary:focus-visible, .insertar details[open] summary { opacity: 1; }
.insertar summary:hover, .insertar details[open] summary { border-color: var(--acento); color: var(--acento); background: var(--acento-suave); }
.insertar summary:hover::before, .insertar summary:hover::after, .insertar details[open] summary::before,
  .insertar details[open] summary::after { background: var(--acento); opacity: .35; }
.insertar .agregar-opciones { justify-content: center; margin-top: .45rem; }
.hilo > li.insertar-final { margin-top: .2rem; padding: .7rem; border: 1.5px dashed var(--borde); border-radius: 12px; text-align: center; }
.insertar-final .sutil { font-size: .82rem; }
.insertar-final .agregar-opciones { margin-top: .4rem; }
label.espera-no { display: flex; gap: .5rem; align-items: flex-start; font-size: .88rem; margin: .2rem 0; }
label.espera-no input { margin-top: .2rem; }
details.agregar { margin-top: .8rem; scroll-margin-top: 5rem; }
details.agregar summary { display: inline-flex; align-items: center; gap: .35rem; cursor: pointer; list-style: none; font-weight: 600;
  color: var(--acento); border: 1.5px dashed var(--acento); border-radius: var(--radio-chico); padding: .45rem .9rem; }
details.agregar summary::-webkit-details-marker { display: none; }
details.agregar[open] summary { background: var(--acento-suave); }
.agregar-opciones { display: flex; flex-wrap: wrap; gap: .4rem; margin-top: .6rem; }
.agregar-opciones button { font-size: .88rem; padding: .35rem .75rem; }
button.agregar-secuencia { width: 100%; justify-content: center; border: 1.5px dashed var(--borde); background: none; color: var(--sutil);
  padding: .8rem; margin-bottom: 1rem; }
button.agregar-secuencia:hover { color: var(--acento); border-color: var(--acento); }
.respuestas-auto summary { cursor: pointer; display: flex; flex-direction: column; gap: .15rem; }
.respuestas-auto summary .sutil { font-size: .88rem; }
.respuesta-auto { display: flex; flex-direction: column; gap: .35rem; margin-top: .9rem; font-size: .88rem; color: var(--sutil); font-weight: 600; }
.respuesta-auto .burbuja-editor { color: var(--texto); font-weight: 400; font-size: .95rem; }
.barra-guardar { position: sticky; bottom: 0; z-index: 10; display: flex; align-items: center; gap: 1rem; padding: .75rem 1rem;
  background: var(--tarjeta); border: 1px solid var(--borde); border-radius: var(--radio); box-shadow: 0 -4px 16px rgb(20 16 40 / 8%); }
.ayuda-formato { list-style: none; margin: 0 0 .8rem; padding: 0; display: flex; flex-direction: column; gap: .3rem; font-size: .9rem; }
.variables { display: flex; flex-wrap: wrap; gap: .35rem; margin: .5rem 0 0; }
.variables code { background: var(--gris-suave); border-radius: 6px; padding: .1rem .4rem; }
.historial li { display: flex; flex-direction: column; gap: .1rem; padding-bottom: .45rem; border-bottom: 1px dashed var(--borde); }
.historial-acciones { display: inline-flex; gap: .8rem; font-size: .88rem; }
.adjunto-columna { flex-direction: column; align-items: stretch; }
.adjunto-fila { display: flex; align-items: center; gap: .5rem; }
.vista-imagen { display: block; max-width: 100%; max-height: 260px; width: auto; object-fit: contain; border-radius: 10px;
  align-self: flex-start; background: var(--gris-suave); }
.adjunto audio { width: 100%; height: 2.4rem; }
.seguimiento-editor .paso-barra .tipo { font-weight: 600; }
.seguimiento-editor .tiempo-campo select, .seguimiento-editor .tiempo-campo input { background: var(--tarjeta); }
button.agregar-boton { margin-top: .8rem; border: 1.5px dashed var(--acento); color: var(--acento); background: none; scroll-margin-top: 5rem; }
button.agregar-boton:hover { background: var(--acento-suave); }
.boton-chico { padding: .3rem .7rem; font-size: .85rem; white-space: nowrap; }
.boton-chico .icono { width: 1rem; height: 1rem; }
.version-actual { display: flex; align-items: flex-start; justify-content: space-between; gap: .75rem; }
.version-actual > span { display: flex; flex-direction: column; gap: .1rem; }
.version-actual .sutil { font-size: .85rem; }
.version-actual .etiqueta { margin-left: .3rem; }
.version-actual strong { display: inline; }
.versiones-anteriores { margin-top: .8rem; font-size: .9rem; }
.versiones-anteriores summary { cursor: pointer; color: var(--sutil); font-weight: 600; }
.versiones-anteriores .historial { margin-top: .6rem; }
.banco .formulario { gap: .6rem; margin-top: .7rem; }
.banco .ayuda code { font-size: .8rem; }
.ejemplo summary { cursor: pointer; color: var(--acento); font-size: .88rem; font-weight: 600; }
.ejemplo pre { margin: .5rem 0; padding: .6rem .75rem; background: var(--fondo); border-radius: var(--radio-chico); font-family: inherit;
  font-size: .88rem; line-height: 1.5; white-space: pre-wrap; }
.banco button { align-self: flex-start; }
.subir { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; font-size: .85rem; }
.subir label { flex: 1 1 200px; min-width: 0; }
.subir input[type=file] { padding: .25rem; font-size: .82rem; background: var(--tarjeta); color: var(--sutil); }
.subir input[type=file]::file-selector-button { font: inherit; font-weight: 600; border: 1px solid var(--borde); border-radius: 8px;
  background: var(--fondo); color: var(--texto); padding: .25rem .6rem; margin-right: .5rem; cursor: pointer; }
.subir button { padding: .3rem .7rem; font-size: .85rem; }
.subir .icono { width: 1rem; height: 1rem; }
@media (max-width: 760px) {
  .inicio-campos { grid-template-columns: minmax(0, 1fr); }
  .hilo { padding: .6rem; }
  .barra-guardar { bottom: calc(4.4rem + env(safe-area-inset-bottom)); }
  .paso-barra .tiempo { order: 3; width: 100%; }
  .tiempo-campo .numero-corto { width: 3rem; }
}
/* ── Entrar y pedir cuenta ── */
.acceso { max-width: 400px; margin: clamp(1rem, 7vh, 4.5rem) auto 2rem; }
.acceso-ancho { max-width: 500px; }
.acceso-marca { display: flex; align-items: center; gap: .7rem; margin: 0 0 1.1rem .2rem; }
.acceso-marca strong { display: block; font-size: 1.15rem; font-weight: 800; letter-spacing: -.02em; line-height: 1.2; }
.acceso-marca small { font-size: .85rem; }
.acceso-logo { width: 42px; height: 42px; flex: none; }
.acceso-tarjeta { padding: 1.5rem 1.5rem 1.2rem; margin: 0; }
.acceso-tarjeta h1 { margin: 0 0 1.1rem; }
.acceso-tarjeta .formulario small { font-weight: 400; }
.ancho-completo { width: 100%; justify-content: center; padding-top: .6rem; padding-bottom: .6rem; margin-top: .2rem; }
.acceso-pie { margin: 1.2rem -1.5rem 0; padding: 1rem 1.5rem 0; border-top: 1px solid var(--borde); color: var(--sutil);
  font-size: .9rem; text-align: center; }
.dos-campos { display: grid; gap: .9rem; grid-template-columns: 1fr 1fr; }
.opcional { font-size: .78rem; font-weight: 500; color: var(--sutil); background: var(--gris-suave); border-radius: 999px;
  padding: .05rem .5rem; margin-left: .25rem; }
.pasos-solicitud { list-style: none; margin: 0 0 1.2rem; padding: 0; display: flex; flex-direction: column; gap: .45rem; font-size: .9rem; }
.pasos-solicitud li { display: flex; gap: .6rem; align-items: flex-start; }
.pasos-solicitud li > span:first-child { width: 1.45rem; height: 1.45rem; border-radius: 50%; flex: none; display: grid; place-items: center;
  background: var(--acento-suave); color: var(--acento); font-size: .76rem; font-weight: 800; margin-top: .05rem; }
@media (max-width: 480px) { .dos-campos { grid-template-columns: 1fr; } .acceso-tarjeta { padding: 1.2rem 1.1rem 1rem; }
  .acceso-pie { margin: 1.1rem -1.1rem 0; padding: .9rem 1.1rem 0; } }

/* ── Cuentas ── */
.titulo-con-contador { display: flex; align-items: center; gap: .5rem; }
.persona { display: flex; align-items: center; gap: .7rem; min-width: 0; }
.persona strong { display: flex; align-items: center; flex-wrap: wrap; gap: .35rem; font-weight: 700; }
.persona small { font-size: .84rem; overflow-wrap: anywhere; }
.solicitud { border: 1px solid var(--borde); border-radius: var(--radio-chico); padding: 1rem; background: var(--fondo); }
.solicitud + .solicitud { margin-top: .8rem; }
.solicitud blockquote { margin: .8rem 0 0; padding: .5rem .8rem; background: var(--tarjeta); border-radius: var(--radio-chico);
  border-left: 3px solid var(--acento); color: var(--texto); font-size: .92rem; }
.elegir-acceso { border: 0; padding: 0; margin: 1rem 0 0; min-width: 0; }
.elegir-acceso legend { font-size: .82rem; font-weight: 700; color: var(--sutil); text-transform: uppercase; letter-spacing: .04em;
  padding: 0; margin-bottom: .5rem; }
.chips-acceso { display: flex; flex-wrap: wrap; gap: .5rem; }
.chip-acceso { display: inline-flex; align-items: center; gap: .5rem; padding: .4rem .8rem .4rem .55rem; border-radius: 999px; cursor: pointer;
  border: 1px solid var(--borde); background: var(--tarjeta); font-weight: 600; font-size: .9rem; line-height: 1.2; }
.chip-acceso:hover { border-color: var(--acento); }
.chip-acceso:has(input:checked) { border-color: var(--acento); background: var(--acento-suave); color: var(--acento); }
.chip-acceso:has(input:focus-visible) { outline: 2px solid var(--acento); outline-offset: 1px; }
.chip-acceso small { display: inline; font-size: .78rem; margin-left: .2rem; }
.chip-acceso .marca-conexion { width: 22px; height: 22px; font-size: .58rem; }
.chip-todas .icono { color: var(--acento); }
.solicitud-acciones { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; }
.cuentas-lista { list-style: none; margin: 0; padding: 0; }
.cuenta { padding: .85rem 0; border-top: 1px solid var(--borde); }
.cuenta:first-child { border-top: 0; padding-top: .2rem; }
.cuenta-fila { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem 1rem; }
.cuenta-fila .persona { flex: 1 1 220px; }
.cuenta-acceso { display: flex; flex-wrap: wrap; gap: .35rem; }
.cuenta-apagada .persona, .cuenta-apagada .cuenta-acceso { opacity: .6; }
.chip-leer { display: inline-flex; align-items: center; gap: .35rem; padding: .15rem .6rem .15rem .25rem; border-radius: 999px;
  background: var(--gris-suave); font-size: .84rem; font-weight: 600; }
.chip-leer .marca-conexion { width: 20px; height: 20px; font-size: .55rem; }
.chip-leer > .icono:first-child { margin-left: .3rem; color: var(--acento); }
.cuenta-cambiar { margin: .5rem 0 0 calc(30px + .7rem); }
.cuenta-cambiar summary { font-size: .88rem; font-weight: 600; width: max-content; }
.cuenta-cambiar form { margin-top: .2rem; }
.cuenta-cambiar .solicitud-acciones { justify-content: flex-start; }
@media (max-width: 760px) { .cuenta-cambiar { margin-left: 0; } .solicitud-acciones { justify-content: stretch; }
  .solicitud-acciones button { flex: 1; justify-content: center; } }
.etiqueta-admin { background: var(--acento-suave); color: var(--acento); }
.uso { display: inline-flex; align-items: center; padding: .15rem .6rem; border-radius: 999px; font-size: .8rem; font-weight: 700;
  border: 1px solid var(--borde); color: var(--sutil); white-space: nowrap; text-decoration: none; }
.uso-lleno { border-color: var(--alerta); color: var(--alerta); }
.cuenta-ia { display: inline-flex; align-items: center; gap: .3rem; font-size: .8rem; color: var(--sutil); white-space: nowrap; }
.cuenta-ia svg { width: 14px; height: 14px; }
.cuenta-ia-no { color: var(--alerta); }
.ajuste label.casilla, .solicitud label.casilla { display: flex; align-items: flex-start; gap: .55rem; font-weight: 500; cursor: pointer; }
.contador-suave { background: var(--gris-suave); color: var(--texto); }
.cuenta-ajustes { display: grid; gap: .9rem 1.5rem; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); margin-top: .6rem;
  padding: .9rem 1rem; border: 1px solid var(--borde); border-radius: var(--radio-chico); background: var(--fondo); }
.ajuste { min-width: 0; display: flex; flex-direction: column; gap: .5rem; }
.ajuste h3 { margin: 0; font-size: .78rem; font-weight: 700; color: var(--sutil); text-transform: uppercase; letter-spacing: .04em; }
.ajuste p { margin: 0; }
.ajuste-acciones { grid-column: 1 / -1; }
.ajuste-acciones .en-linea button { flex: 0 1 auto; }
.numeros-cuenta { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .35rem; }
.numeros-cuenta li { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
.numeros-cuenta form { margin: 0; }
input.numero-tope { flex: 0 0 5.5rem; width: 5.5rem; }
.numeros-sueltos { list-style: none; margin: .8rem 0 0; padding: 0; }
.numeros-sueltos li { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem 1rem; padding: .7rem 0; border-top: 1px solid var(--borde); }
.numeros-sueltos li:first-child { border-top: 0; }
.numero-suelto { display: flex; align-items: center; gap: .6rem; flex: 1 1 200px; color: var(--texto); text-decoration: none; font-weight: 650; min-width: 0; }
.numero-suelto small { font-size: .8rem; }
.numeros-sueltos form { flex: 1 1 260px; }
.grupo-numeros { margin-bottom: 1.6rem; }
.grupo-numeros .grilla > .tarjeta { margin-bottom: 0; }
.grupo-titulo { display: flex; align-items: center; flex-wrap: wrap; gap: .55rem; font-size: 1rem; margin: 0 0 .7rem; }
.grupo-titulo > span:nth-child(2) { display: inline-flex; align-items: center; gap: .35rem; }
.avatar-vacio { width: 30px; height: 30px; border-radius: 50%; display: inline-grid; place-items: center; flex: none;
  border: 1.5px dashed var(--borde); color: var(--sutil); font-size: .8rem; font-weight: 750; }
.vacio-grande { text-align: center; padding: 2rem 1.2rem; }
.vacio-grande h2 { margin-bottom: .4rem; }
@media (max-width: 760px) { .numeros-sueltos form button { flex: 0 0 auto; } .ajuste-acciones .en-linea button { flex: 1 1 100%; } }
/* ── Números: agregar, conectar, desvincular, eliminar ── */
.agregar-tarjeta, a.agregar-tarjeta { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: .3rem; min-height: 150px;
  text-align: center; text-decoration: none; color: var(--acento); background: none; box-shadow: none;
  border: 1.5px dashed var(--borde); }
a.agregar-tarjeta:hover { border-color: var(--acento); background: var(--acento-suave); }
.agregar-tarjeta .icono { width: 1.6rem; height: 1.6rem; }
.agregar-tarjeta strong { font-size: 1rem; }
.grilla > .tarjeta { margin-bottom: 0; }
.agregar-lleno { color: var(--sutil); }
.agregar-lleno:hover { border-color: var(--borde); background: none; }
.agregar-numero { margin-top: .5rem; }
.agregar-api { margin-top: 1.2rem; border-top: 1px solid var(--borde); padding-top: 1rem; }
.agregar-api summary { cursor: pointer; font-weight: 600; margin-bottom: .6rem; }
.avisos-bot { border-left: 4px solid var(--c-espera, #f59e0b); }
.avisos-bot h2 .n { display: inline-block; min-width: 1.4rem; margin-left: .35rem; padding: 0 .4rem; border-radius: 999px;
  background: var(--acento-suave); color: var(--acento); font-size: .8rem; text-align: center; }
.avisos-bot ul { list-style: none; margin: 0 0 .8rem; padding: 0; display: grid; gap: .6rem; }
.avisos-bot li { border-bottom: 1px solid var(--borde); padding-bottom: .5rem; }
.avisos-bot li p { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
.avisos-bot li small { color: var(--sutil); }
.lista-estado { list-style: none; margin: 0; padding: 0; display: grid; gap: .5rem; }
.lista-estado li { display: flex; gap: .5rem; align-items: flex-start; }
.lista-estado li.ok svg { color: #16a34a; }
.lista-estado li.falta svg { color: var(--alerta); }
input.copiable { width: 100%; font-family: ui-monospace, monospace; font-size: .85rem; margin-top: .25rem; }
.pasos-solicitud label { display: block; margin-top: .5rem; }
.responder { border-top: 1px solid var(--borde); background: var(--tarjeta); padding: .6rem .9rem max(.6rem, env(safe-area-inset-bottom)); }
.responder textarea { width: 100%; resize: vertical; }
.responder form { margin: 0; }
.rapidas { display: flex; flex-wrap: wrap; gap: .35rem; margin-bottom: .5rem; }
.rapida, .rapidas-editar > summary { display: inline-block; font: inherit; font-size: .8rem; font-weight: 600; padding: .2rem .65rem; border-radius: 999px;
  border: 1px solid var(--borde); background: var(--gris-suave); color: var(--texto); text-decoration: none; cursor: pointer; }
.rapida:hover { border-color: var(--acento); }
.rapidas-editar > summary { background: none; color: var(--acento); }
.rapidas-editar .menu-caja { right: auto; left: 0; top: auto; bottom: calc(100% + 6px); width: min(330px, 80vw); max-height: 60vh; overflow-y: auto; padding: .7rem; }
.rapidas-editar ul { list-style: none; margin: 0 0 .6rem; padding: 0; display: grid; gap: .4rem; }
.rapidas-editar li { display: flex; justify-content: space-between; gap: .6rem; font-size: .85rem; }
.rapidas-editar label { display: block; margin-bottom: .4rem; font-size: .85rem; }
.rapidas-editar small { margin-bottom: .4rem; }
.escribir-fila { display: flex; gap: .45rem; align-items: flex-end; }
.escribir-texto { flex: 1; min-width: 0; margin: 0; }
.escribir-texto textarea { display: block; resize: none; min-height: 2.5rem; max-height: 180px; border-radius: 18px; padding: .5rem .85rem; }
.boton-redondo { display: inline-grid; place-items: center; width: 2.5rem; height: 2.5rem; padding: 0; border-radius: 50%; flex: none; cursor: pointer;
  border: 1px solid var(--borde); background: var(--tarjeta); color: var(--sutil); position: relative; }
.boton-redondo[hidden], .adjunto[hidden] { display: none; }
.boton-redondo:hover { color: var(--acento); border-color: var(--acento); }
.boton-redondo:focus-within { outline: 2.5px solid var(--acento); }
.boton-redondo input[type=file] { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; font-size: 0; }
.boton-redondo.grabando { background: var(--alerta); color: var(--tarjeta); border-color: var(--alerta); }
.escribir-fila .primario { height: 2.5rem; border-radius: 999px; }
.adjunto { margin: 0 0 .4rem; font-size: .85rem; }
.pausar-al-enviar { display: flex; gap: .4rem; align-items: center; margin: .45rem 0 0; font-size: .8rem; color: var(--sutil); }
.pausar-al-enviar input { width: auto; flex: none; }
.responder-pie { display: flex; justify-content: space-between; align-items: center; gap: .6rem; margin-top: .4rem; flex-wrap: wrap; }
.responder > .sutil { font-size: .85rem; margin: .5rem 0 0; }
.responder-plantilla label { display: block; margin-top: .4rem; }
.responder-plantilla input:not([type=checkbox]), .responder-plantilla textarea { width: 100%; }
.responder-plantilla .pausar-al-enviar { display: flex; margin: 0; }
.responder-plantilla button { margin-top: .6rem; }
.mensaje.por-human .burbuja { border-left: 3px solid var(--acento); }
.plantilla-meta { margin-top: .5rem; font-size: .9rem; }
.plantilla-meta summary { cursor: pointer; color: var(--sutil); }
.plantilla-meta label { display: block; margin-top: .4rem; }
.plantilla-meta input, .plantilla-meta textarea { width: 100%; }
.plantilla-campos { display: grid; grid-template-columns: 1fr 6rem; gap: .5rem; }
.uso-texto { margin: -.6rem 0 1rem; font-size: .9rem; }
.estado-accion { display: flex; align-items: center; flex-wrap: wrap; gap: .4rem .8rem; margin: 0 0 .8rem; }
.estado-accion small { font-size: .8rem; }
.numero-acciones ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .6rem; }
.numero-acciones a { font-weight: 600; text-decoration: none; }
.numero-acciones a:hover { text-decoration: underline; }
.numero-acciones small { font-size: .8rem; }
a.peligro-enlace { color: var(--alerta); }
.confirmar { max-width: 560px; }
.confirmar .persona { margin: 0 0 1rem; }
.confirmar-lista { margin: 0; padding-left: 1.2rem; display: flex; flex-direction: column; gap: .4rem; }
.confirmar .solicitud-acciones { margin-top: 1.4rem; }
.confirmar .solicitud-acciones .boton { text-decoration: none; }
/* ── Modo claro/oscuro: botón sol/luna ── */
.tema-boton .icono { width: 1.15rem; height: 1.15rem; }
.tema-boton .i-sol { display: none; }
:root[data-tema="oscuro"] .tema-boton .i-sol { display: inline; }
:root[data-tema="oscuro"] .tema-boton .i-luna { display: none; }
@media (prefers-color-scheme: dark) {
  :root:not([data-tema="claro"]) .tema-boton .i-sol { display: inline; }
  :root:not([data-tema="claro"]) .tema-boton .i-luna { display: none; }
}

/* ── Editor de flujos en lienzo ── */
:root { --lz-punto: #d6d2e4; --lz-linea: #a9a3c2; --lz-ok: #5fb98a; --lz-alerta: #e0925f; --lz-ambar: #c9ab52; --lz-rosa: #c97aa3; }
:root[data-tema="oscuro"] { --lz-punto: #2c2a3a; --lz-linea: #5d5875; --lz-ok: #4f9e76; --lz-alerta: #c27a4e; --lz-ambar: #a98f45; --lz-rosa: #a8668a; }
@media (prefers-color-scheme: dark) {
  :root:not([data-tema="claro"]) { --lz-punto: #2c2a3a; --lz-linea: #5d5875; --lz-ok: #4f9e76; --lz-alerta: #c27a4e; --lz-ambar: #a98f45; --lz-rosa: #a8668a; }
}
body:has(.lz-form) { overflow-x: clip; }
.barra-editor { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem 1rem; margin: 0 0 1rem; position: sticky; top: 3.6rem;
  z-index: 15; background: var(--fondo); padding: .4rem 0; }
.barra-editor .descartar { color: var(--sutil); }
.barra-editor button.primario { display: inline-flex; align-items: center; gap: .35rem; }
.barra-editor button.primario .icono { width: 1rem; height: 1rem; }
.barra-editor .pestanas-chicas { margin: 0; }
.barra-editor-acciones { margin-left: auto; display: flex; flex-wrap: wrap; gap: .5rem; }
.barra-editor-acciones .boton { text-decoration: none; display: inline-flex; align-items: center; gap: .35rem; }
.barra-editor-acciones .icono { width: 1rem; height: 1rem; }
.lz-form { margin-inline: calc(50% - 50vw + max(16px, env(safe-area-inset-left))); }
.lz-marco { position: relative; }
.lz-lienzo { position: relative; overflow: hidden; height: clamp(420px, calc(100dvh - 17rem), 1100px); border: 1px solid var(--borde);
  border-radius: var(--radio); background-color: var(--fondo); background-image: radial-gradient(var(--lz-punto) 1.2px, transparent 1.2px);
  background-size: 22px 22px; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
.lz-lienzo.moviendo { cursor: grabbing; }
.lz-mundo { position: absolute; left: 0; top: 0; transform-origin: 0 0; padding: 40px 60px 60px; width: max-content; }
.lz-lienzo:not(.listo) .lz-mundo { position: relative; }
.lz-aristas { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.lz-aristas path { fill: none; stroke: var(--lz-linea); stroke-width: 2; }
.lz-aristas path.ok { stroke: var(--lz-ok); } .lz-aristas path.alerta { stroke: var(--lz-alerta); }
.lz-aristas path.ambar { stroke: var(--lz-ambar); } .lz-aristas path.rosa { stroke: var(--lz-rosa); }
.lz-fila { display: flex; align-items: center; gap: 90px; }
.lz-ramas { display: flex; flex-direction: column; align-items: flex-start; gap: 36px; }
.lz-fines { align-self: stretch; display: flex; flex-direction: column; justify-content: flex-end; gap: 18px; padding-top: 160px; margin-left: -40px; }
.lz-nodo { position: relative; width: 290px; background: var(--tarjeta); border: 1px solid var(--borde); border-radius: 16px; box-shadow: var(--sombra);
  cursor: pointer; transition: border-color .15s; }
.lz-nodo:hover { border-color: var(--acento); }
.lz-nodo.elegido, .lz-nodo:has(.lz-abrir:focus-visible) { outline: 2.5px solid var(--acento); outline-offset: 2px; }
.lz-espera, .lz-inicio, .lz-dudoso, .lz-respuestas, .lz-seguimiento { width: 270px; }
.lz-dudoso { cursor: default; }
.lz-dudoso:hover { border-color: var(--borde); }
.lz-abrir { position: absolute; inset: 0; z-index: 1; border-radius: 16px; }
.lz-abrir:focus-visible { outline: none; }
.lz-cabeza { display: flex; align-items: center; gap: .6rem; padding: .7rem .85rem .5rem; }
.lz-icono { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; flex: none; background: var(--info-suave); color: var(--info); }
.lz-icono .icono { width: 1rem; height: 1rem; }
.lz-inicio .lz-icono { background: var(--acento-suave); color: var(--acento); }
.lz-espera .lz-icono { background: var(--a5); color: var(--a5t); }
.lz-comprobante .lz-icono { background: var(--ok-suave); color: var(--ok); }
.lz-dudoso .lz-icono { background: var(--alerta-suave); color: var(--alerta); }
.lz-seguimiento .lz-icono { background: var(--a4); color: var(--a4t); }
.lz-titulos { display: flex; flex-direction: column; min-width: 0; }
.lz-tipo { font-size: .68rem; color: var(--sutil); font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
.lz-titulos strong { font-size: .93rem; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lz-cuerpo { padding: .1rem .7rem .7rem; display: flex; flex-direction: column; gap: .4rem; }
.lz-cuerpo:empty { display: none; }
.lz-burbuja { margin: 0; background: var(--saliente); border-radius: 12px 12px 12px 4px; padding: .45rem .6rem; font-size: .8rem; line-height: 1.35;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere;
  white-space: normal; max-height: calc(2.7em + .9rem); }
.lz-pieza { margin: 0; display: flex; align-items: center; gap: .45rem; background: var(--gris-suave); border-radius: 10px; padding: .4rem .55rem;
  font-size: .8rem; min-width: 0; }
.lz-pieza .icono { width: .95rem; height: .95rem; flex: none; color: var(--sutil); }
.lz-pieza span { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lz-pieza small { margin-left: auto; color: var(--sutil); font-size: .74rem; white-space: nowrap; }
.lz-foto { display: block; width: 100%; height: 90px; object-fit: cover; border-radius: 10px; background: var(--gris-suave); pointer-events: none; }
.lz-frases { margin: 0; display: flex; flex-wrap: wrap; gap: .35rem; }
.lz-frase { background: var(--acento-suave); color: var(--acento); font-weight: 600; font-size: .8rem; padding: .2rem .6rem; border-radius: 999px; }
.lz-vacio { margin: 0; font-size: .8rem; color: var(--sutil); }
.lz-boton { position: relative; z-index: 2; font-size: .8rem; padding: .35rem .6rem; border-style: dashed; justify-content: center; }
.lz-salidas { border-top: 1px solid var(--borde); padding: .35rem 0; }
.lz-salida { position: relative; display: flex; align-items: center; padding: .28rem 1.3rem .28rem .85rem; font-size: .78rem; color: var(--sutil);
  font-weight: 600; }
.lz-puerto { position: absolute; right: -7px; top: 50%; width: 13px; height: 13px; margin-top: -6.5px; border-radius: 50%; background: var(--tarjeta);
  border: 2.5px solid var(--lz-linea); z-index: 2; }
.lz-puerto.ok { border-color: var(--lz-ok); } .lz-puerto.alerta { border-color: var(--lz-alerta); }
.lz-puerto.ambar { border-color: var(--lz-ambar); } .lz-puerto.rosa { border-color: var(--lz-rosa); }
.lz-entrada { position: absolute; left: -7px; top: 26px; width: 13px; height: 13px; border-radius: 50%; background: var(--lz-linea);
  border: 2.5px solid var(--tarjeta); z-index: 2; }
.lz-fin { position: relative; display: inline-flex; align-items: center; gap: .4rem; background: var(--tarjeta); border: 1px dashed var(--borde);
  border-radius: 999px; padding: .4rem .8rem .4rem .9rem; font-size: .8rem; color: var(--sutil); font-weight: 600; white-space: nowrap; }
.lz-fin .icono { width: .95rem; height: .95rem; }
.lz-fin .lz-entrada { top: 50%; margin-top: -6.5px; }
.lz-mas { position: absolute; z-index: 3; display: none; transform: translate(-50%, -12px); }
.lz-mas.listo { display: block; }
.lz-mas summary { list-style: none; width: 24px; height: 24px; border-radius: 50%; border: 1.5px dashed var(--lz-linea); background: var(--tarjeta);
  color: var(--acento); display: grid; place-items: center; cursor: pointer; margin: 0 auto; }
.lz-mas summary::-webkit-details-marker { display: none; }
.lz-mas summary .icono { width: .85rem; height: .85rem; }
.lz-mas[open] summary, .lz-mas summary:hover { border-color: var(--acento); background: var(--acento-suave); }
.lz-mas .agregar-opciones { position: absolute; left: 50%; top: 30px; transform: translateX(-50%); width: 240px; justify-content: center; margin: 0;
  padding: .6rem; background: var(--tarjeta); border: 1px solid var(--borde); border-radius: 12px; box-shadow: 0 10px 30px rgb(20 16 40 / 18%); }
.lz-pista { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); margin: 0; background: var(--tarjeta); border: 1px solid var(--borde);
  border-radius: 999px; padding: .3rem .9rem; font-size: .82rem; color: var(--sutil); box-shadow: var(--sombra); white-space: nowrap; pointer-events: none; }
.lz-agregar { position: absolute; left: 12px; top: 12px; z-index: 5; }
.lz-agregar summary { list-style: none; display: inline-flex; align-items: center; gap: .35rem; border-radius: 999px; padding: .5rem 1rem;
  box-shadow: 0 8px 20px rgb(109 79 216 / 28%); cursor: pointer; }
.lz-agregar summary::-webkit-details-marker { display: none; }
.lz-agregar .icono { width: 1rem; height: 1rem; }
.lz-agregar .agregar-opciones { flex-direction: column; align-items: stretch; width: 230px; padding: .7rem; background: var(--tarjeta);
  border: 1px solid var(--borde); border-radius: 12px; box-shadow: 0 10px 30px rgb(20 16 40 / 18%); }
.lz-agregar .agregar-opciones .sutil { font-size: .8rem; }
.lz-nodo.lz-salir { position: absolute; left: 12px; top: 64px; width: 220px; z-index: 4; }
.lz-salir .lz-icono { background: var(--alerta-suave); color: var(--alerta); }
.lz-salir .lz-frases { max-height: 3.6rem; overflow: hidden; }
.lz-controles { position: absolute; right: 12px; bottom: 12px; display: flex; flex-direction: column; gap: 8px; z-index: 5; }
.lz-controles .boton-icono { width: 40px; height: 40px; justify-content: center; border-radius: 12px; border: 1px solid var(--borde);
  background: var(--tarjeta); color: var(--texto); box-shadow: var(--sombra); }
.lz-controles .icono { width: 1.1rem; height: 1.1rem; }
.lz-mapa { position: absolute; left: 12px; bottom: 12px; width: 190px; height: 80px; background: var(--tarjeta); border: 1px solid var(--borde);
  border-radius: 12px; box-shadow: var(--sombra); overflow: hidden; z-index: 5; cursor: pointer; }
.lz-lienzo:not(.listo) .lz-mapa, .lz-lienzo:not(.listo) .lz-controles, .lz-lienzo:not(.listo) .lz-pista { display: none; }
.lz-lienzo:not(.listo) { overflow: auto; cursor: default; touch-action: auto; }
.lz-mapa i { position: absolute; background: var(--acento-suave); border-radius: 2px; }
.lz-mapa b { position: absolute; border: 2px solid var(--acento); border-radius: 4px; }
/* Panel lateral de cada bloque */
.lz-cajon { display: none; position: fixed; z-index: 60; top: 50%; left: 50%; transform: translate(-50%, -50%);
  width: min(760px, calc(100vw - 32px)); max-height: min(88dvh, 940px); flex-direction: column; background: var(--tarjeta);
  border: 1px solid var(--borde); border-radius: 18px; box-shadow: 0 0 0 100vmax rgb(15 12 30 / 45%), 0 24px 60px rgb(15 12 30 / 35%); }
body.lz-con-cajon { overflow: hidden; }
html:not(.con-js) .lz-cajon:target, .lz-cajon.abierto { display: flex; }
.lz-capa { position: fixed; inset: 0; z-index: 80; cursor: progress; }
.paso-editor:focus { outline: none; }
.lz-cajon-cabeza { display: flex; align-items: center; gap: .6rem; padding: .85rem 1rem; border-bottom: 1px solid var(--borde); }
.lz-cajon-cabeza h2 { margin: 0; font-size: 1.05rem; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lz-cerrar { width: 34px; height: 34px; justify-content: center; border-radius: 9px; background: var(--gris-suave); }
.lz-cajon-cuerpo { flex: 1; overflow: auto; overflow-x: hidden; padding: 1rem; overscroll-behavior: contain; }
.lz-cajon-cuerpo > .tarjeta { box-shadow: none; }
.lz-cajon-cuerpo .hilo { padding: .6rem; }
.lz-cajon-cuerpo .paso-editor { width: 100%; }
.lz-cajon-cuerpo .inicio-campos { margin-top: 0; }
.lz-cajon-pie { display: flex; align-items: center; gap: .8rem; padding: .8rem 1rem; border-top: 1px solid var(--borde); }
.lz-cajon-pie .boton { text-decoration: none; }
.lz-cajon-pie button.primario { display: inline-flex; align-items: center; gap: .35rem; }
.lz-cajon-pie button.primario .icono { width: 1rem; height: 1rem; }
.lz-cajon-pie button.peligro-texto { margin-left: auto; }
@media (max-width: 760px) {
  .lz-form { margin-inline: -4px; }
  .lz-lienzo { height: calc(100dvh - 30rem); min-height: 320px; }
  .barra-editor { top: 3.4rem; }
  .lz-mapa, .lz-pista { display: none; }
  .lz-nodo.lz-salir { left: auto; right: 12px; top: 12px; width: 200px; }
  .lz-cajon { width: 100vw; height: 100dvh; max-height: none; border: 0; border-radius: 0; padding-bottom: env(safe-area-inset-bottom); }
  .barra-editor-acciones { margin-left: 0; }
}
/* Ventana de un bloque: barra fija para agregar y cada tipo de mensaje con su color */
:root { --c-texto: #3b82f6; --c-audio: #8b5cf6; --c-imagen: #10b981; --c-pdf: #ef4444; --c-espera: #f59e0b; }
.lz-agregar-barra { position: sticky; top: -1rem; z-index: 3; display: flex; flex-wrap: wrap; gap: .45rem; margin: -1rem -1rem .9rem;
  padding: .75rem 1rem; background: var(--tarjeta); border-bottom: 1px solid var(--borde); }
.lz-agregar-barra button { display: inline-flex; align-items: center; gap: .35rem; padding: .42rem .75rem; font-size: .85rem; font-weight: 600;
  border-radius: 10px; }
.lz-agregar-barra .icono { width: 1rem; height: 1rem; }
.lz-agregar-barra .agregar-texto .icono { color: var(--c-texto); }
.lz-agregar-barra .agregar-audio .icono { color: var(--c-audio); }
.lz-agregar-barra .agregar-imagen .icono { color: var(--c-imagen); }
.lz-agregar-barra .agregar-pdf .icono { color: var(--c-pdf); }
.lz-agregar-barra .agregar-espera .icono { color: var(--c-espera); }
.lz-cajon-cuerpo .hilo { background: none; padding: 0; gap: .9rem; }
.lz-cajon-cuerpo .paso-editor { --c: var(--c-texto); align-self: stretch; padding: .65rem .8rem .8rem; border: 1.5px solid var(--c);
  border-left-width: 5px; border-radius: 14px; background: var(--tarjeta); scroll-margin-top: 4.5rem; }
.lz-cajon-cuerpo .paso-voice { --c: var(--c-audio); }
.lz-cajon-cuerpo .paso-image { --c: var(--c-imagen); }
.lz-cajon-cuerpo .paso-document { --c: var(--c-pdf); }
.lz-cajon-cuerpo .paso-espera { --c: var(--c-espera); }
.lz-cajon-cuerpo .paso-editor > .paso-barra .tipo { background: none; padding: 0; color: var(--c); font-size: .85rem; font-weight: 700; }
.lz-cajon-cuerpo .paso-editor .burbuja-editor { border-radius: 10px; }
.lz-fin-ancla { display: block; scroll-margin-top: 4.5rem; }
@media (max-width: 760px) {
  .lz-agregar-barra { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; }
  .lz-agregar-barra button { flex: none; }
}
/* ── Celular: app instalada y pantallas táctiles ── */
.sin-red body::before { content: "Sin conexión: lo que ves puede estar desactualizado"; display: block; padding: .35rem 1rem; text-align: center;
  background: var(--alerta-suave); color: var(--alerta); font-size: .85rem; font-weight: 600; }
.sin-conexion { max-width: 420px; margin: 12vh auto 0; text-align: center; }
@media (pointer: coarse) {
  /* Con menos de 16 px, el iPhone hace zoom solo al tocar un campo (por eso el !important: gana a cada tamaño chico). */
  input:not([type=checkbox], [type=radio], [type=file]), select, textarea { font-size: 16px !important; }
  /* Alto cómodo para el dedo. El lienzo queda fuera: su tamaño depende del acercamiento. */
  button:not(.enlace, .interruptor, .lz-lienzo *), .boton:not(.lz-lienzo *), .segmentos a, .vistas a, .rapida, .rango summary, .menu > summary,
  .mas-filtros > summary, .menu-caja a, .selector-lista a, .volver a { min-height: 40px; }
  .segmentos a, .vistas a, .rapida, .rango summary, .menu > summary, .mas-filtros > summary, .menu-caja a, .volver a { display: inline-flex; align-items: center; }
  .menu-caja a { display: flex; }
  .vistas a { gap: .3rem; }
  .boton-icono, .usuario a { min-width: 40px; min-height: 40px; justify-content: center; }
  .usuario { gap: .2rem; }
  .chat-cabecera { gap: .5rem; }
  .chat-cabecera .volver { margin: 0 -.5rem 0 -.7rem; }
  .chat-acciones button, .chat-acciones .boton { padding-inline: .6rem; }
  button.enlace, .ajuste-acciones a, .meta-ads-cambiar > summary, .meta-ads-manual > summary, .cuenta-cambiar > summary,
  .aviso-bot-enlace a, .historial-acciones a { padding-block: .5rem; }
  .interruptor { position: relative; }
  .interruptor::after { content: ""; position: absolute; inset: -8px -4px; }
}
${CHART_CSS}
`;

/** Huella del CSS: cambia la URL de la hoja de estilos con cada versión, así el navegador nunca usa una vieja. */
export const CSS_VERSION = createHash('sha256').update(CSS).digest('hex').slice(0, 10);
