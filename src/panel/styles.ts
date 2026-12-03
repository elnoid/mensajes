/** Hoja de estilos del panel (se sirve en /static/panel.css; sin estilos en línea por la CSP). */
export const CSS = `
:root {
  --fondo: #f6f3ee; --tarjeta: #fffdf9; --texto: #2b2622; --sutil: #6f655c; --borde: #e3dcd2;
  --acento: #b5542f; --acento-texto: #fff; --acento-suave: #f6e4da;
  --ok: #2f7a4f; --ok-suave: #e1f0e6; --alerta: #a1471d; --alerta-suave: #fbe5d6;
  --info: #2f5f7a; --info-suave: #e1ecf3; --gris-suave: #ece7e0;
  --entrante: #ffffff; --saliente: #e6f2e9; --ia: #eae8f6; --humano: #fbf1d9;
  --radio: 10px; --sombra: 0 1px 2px rgb(60 40 20 / 8%), 0 2px 8px rgb(60 40 20 / 5%);
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --fondo: #1d1a17; --tarjeta: #26221e; --texto: #ece6de; --sutil: #a89d91; --borde: #3a342e;
    --acento: #e07a51; --acento-texto: #1d1a17; --acento-suave: #3b2a21;
    --ok: #7fc79a; --ok-suave: #1f3327; --alerta: #f0a070; --alerta-suave: #3d2a1d;
    --info: #8fbfdc; --info-suave: #1f2e38; --gris-suave: #302b26;
    --entrante: #2c2722; --saliente: #22342a; --ia: #2b2a3d; --humano: #3a3220;
    --sombra: none; color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--fondo); color: var(--texto);
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
a { color: var(--acento); }
h1 { font-size: 1.5rem; margin: .2rem 0 1rem; line-height: 1.25; }
h2 { font-size: 1.1rem; margin: 0 0 .75rem; }
h3 { font-size: .95rem; margin: 1rem 0 .5rem; }
code { font-family: ui-monospace, Consolas, monospace; font-size: .88em; background: var(--gris-suave);
  padding: .05rem .3rem; border-radius: 4px; }
main { max-width: 1200px; margin: 0 auto; padding: 1rem 16px 3rem; }
.sutil, small { color: var(--sutil); font-weight: normal; }
small { display: block; font-size: .82rem; }
.vacio { color: var(--sutil); }
.demo { background: var(--info); color: var(--tarjeta); text-align: center; padding: .35rem 1rem; font-size: .9rem; }

.barra { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1.25rem; padding: .6rem 16px;
  background: var(--tarjeta); border-bottom: 1px solid var(--borde); }
.marca { font-weight: 700; text-decoration: none; color: var(--texto); letter-spacing: .02em; }
.marca::before { content: "✂ "; color: var(--acento); }
.conexiones { display: flex; flex-wrap: wrap; gap: .25rem; list-style: none; margin: 0; padding: 0; }
.conexiones a { display: inline-flex; align-items: center; gap: .4rem; padding: .25rem .6rem; border-radius: 999px;
  text-decoration: none; color: var(--texto); }
.conexiones a.activa, .conexiones a:hover { background: var(--acento-suave); }
.punto { width: .55rem; height: .55rem; border-radius: 50%; background: var(--sutil); }
.punto-ok { background: var(--ok); }
.usuario { margin-left: auto; display: flex; align-items: center; gap: .9rem; }
.usuario form { margin: 0; }
.contador { display: inline-block; min-width: 1.3rem; padding: 0 .35rem; border-radius: 999px; background: var(--acento);
  color: var(--acento-texto); font-size: .8rem; text-align: center; font-weight: 600; }

.pestanas { display: flex; flex-wrap: wrap; align-items: baseline; gap: .25rem 1rem; margin: 0 0 1.25rem;
  border-bottom: 1px solid var(--borde); }
.conexion-actual { font-weight: 700; margin-right: .5rem; }
.pestanas a, .pestanas-chicas a { padding: .5rem .1rem; text-decoration: none; color: var(--sutil);
  border-bottom: 2px solid transparent; }
.pestanas a.activa, .pestanas-chicas a.activa { color: var(--texto); border-color: var(--acento); font-weight: 600; }
.pestanas-chicas { display: flex; gap: 1.25rem; margin: 0 0 1rem; }

.tarjeta { background: var(--tarjeta); border: 1px solid var(--borde); border-radius: var(--radio); padding: 1rem 1.1rem;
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

.estado { display: inline-block; font-size: .8rem; font-weight: 600; padding: .1rem .55rem; border-radius: 999px;
  vertical-align: middle; margin-left: .3rem; }
.estado-ok { background: var(--ok-suave); color: var(--ok); }
.estado-alerta { background: var(--alerta-suave); color: var(--alerta); }
.estado-neutro { background: var(--gris-suave); color: var(--sutil); }
.qr { margin: 1rem 0; text-align: center; }
.qr svg { width: min(280px, 100%); height: auto; background: #fff; border-radius: 8px; }
.qr figcaption { font-size: .85rem; color: var(--sutil); }
.datos { display: grid; grid-template-columns: auto 1fr; gap: .25rem 1rem; margin: 0; }
.datos dt { color: var(--sutil); }
.datos dd { margin: 0; }
.datos-grandes { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: .6rem; margin-bottom: 1rem; }
.dato { display: flex; flex-direction: column; padding: .7rem .8rem; border-radius: 8px; background: var(--fondo);
  color: inherit; text-decoration: none; border: 1px solid transparent; }
a.dato:hover { border-color: var(--acento); }
.dato strong { font-size: 1.6rem; line-height: 1.1; font-variant-numeric: tabular-nums; }
.dato span { color: var(--sutil); font-size: .88rem; }

.aviso { padding: .65rem .9rem; border-radius: 8px; margin: 0 0 1rem; }
.aviso ul { margin: .3rem 0 0; padding-left: 1.2rem; }
.aviso-ok { background: var(--ok-suave); color: var(--ok); }
.aviso-error { background: var(--alerta-suave); color: var(--alerta); }
.aviso-info { background: var(--info-suave); color: var(--info); }
.aviso a { color: inherit; font-weight: 600; }

button, .boton { font: inherit; padding: .45rem .95rem; border-radius: 8px; border: 1px solid var(--borde);
  background: var(--tarjeta); color: var(--texto); cursor: pointer; text-decoration: none; display: inline-block; }
button:hover, .boton:hover { border-color: var(--acento); }
button.primario { background: var(--acento); border-color: var(--acento); color: var(--acento-texto); font-weight: 600; }
button.peligro { color: var(--alerta); border-color: var(--alerta); }
button.enlace { background: none; border: none; padding: 0; color: var(--acento); text-decoration: underline; }
button:disabled { opacity: .5; cursor: not-allowed; }
input, select, textarea { font: inherit; color: var(--texto); background: var(--tarjeta); border: 1px solid var(--borde);
  border-radius: 8px; padding: .45rem .6rem; width: 100%; }
input:focus, select:focus, textarea:focus, button:focus-visible, a:focus-visible { outline: 2px solid var(--acento); outline-offset: 1px; }
textarea { resize: vertical; line-height: 1.45; }
textarea.codigo { font-family: ui-monospace, Consolas, monospace; font-size: .85rem; }
input[type=checkbox] { width: auto; }
.formulario { display: flex; flex-direction: column; gap: .9rem; }
.formulario label { display: flex; flex-direction: column; gap: .3rem; font-weight: 500; }
.formulario fieldset { border: 1px solid var(--borde); border-radius: 8px; padding: .8rem 1rem 1rem;
  display: flex; flex-direction: column; gap: 1rem; }
.formulario legend { font-weight: 700; padding: 0 .3rem; }
.campo-titulo { font-family: ui-monospace, Consolas, monospace; font-size: .9rem; }
.numeros { display: grid; gap: .8rem; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); }
.numeros label { font-weight: 400; font-size: .92rem; }
.ayuda { color: var(--sutil); font-size: .9rem; margin: 0; }
.acceso { max-width: 420px; margin: 2rem auto; }
.en-linea { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; margin: 0; }
.en-linea input, .en-linea select { width: auto; flex: 1 1 140px; }
.fila-acciones { display: flex; flex-wrap: wrap; gap: 1rem; align-items: flex-start; }
.check { display: flex; gap: .5rem; align-items: center; font-weight: 400; }
.acceso-conexiones fieldset { border: 1px solid var(--borde); border-radius: 8px; margin: 0 0 .6rem; }

.filtros { display: grid; gap: .6rem; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); margin-bottom: 1rem; }
.filtros label { display: flex; flex-direction: column; gap: .2rem; font-size: .88rem; color: var(--sutil); }
.chats { list-style: none; margin: 0; padding: 0; background: var(--tarjeta); border: 1px solid var(--borde);
  border-radius: var(--radio); overflow: hidden; }
.chats li + li { border-top: 1px solid var(--borde); }
.chats a { display: block; padding: .7rem 1rem; color: inherit; text-decoration: none; }
.chats a:hover { background: var(--acento-suave); }
.chat-cabecera { display: flex; flex-wrap: wrap; gap: .2rem .7rem; align-items: baseline; }
.chat-cabecera time { margin-left: auto; color: var(--sutil); font-size: .85rem; white-space: nowrap; }
.chat-ultimo { margin: .15rem 0 .3rem; color: var(--sutil); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-etiquetas { display: flex; flex-wrap: wrap; gap: .3rem; }
.etiqueta { display: inline-block; font-size: .78rem; padding: .05rem .5rem; border-radius: 999px;
  background: var(--acento-suave); color: var(--texto); }
.etiqueta-flujo { background: var(--info-suave); color: var(--info); }
.etiqueta-pausa { background: var(--alerta-suave); color: var(--alerta); }
.etiqueta-gris { background: var(--gris-suave); color: var(--sutil); }
.etiquetas-editables { list-style: none; padding: 0; margin: 0 0 .8rem; display: flex; flex-wrap: wrap; gap: .5rem .9rem; }
.etiquetas-editables li { display: flex; gap: .35rem; align-items: center; }
.etiquetas-editables form { margin: 0; font-size: .82rem; }

.mensajes { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .55rem;
  max-height: 75vh; overflow-y: auto; }
.mensaje { max-width: 85%; display: flex; flex-direction: column; }
.mensaje.saliente { align-self: flex-end; align-items: flex-end; }
.burbuja { padding: .5rem .75rem; border-radius: 12px; white-space: pre-wrap; overflow-wrap: anywhere;
  background: var(--entrante); border: 1px solid var(--borde); }
.saliente .burbuja { background: var(--saliente); }
.por-ai .burbuja { background: var(--ia); }
.por-human .burbuja { background: var(--humano); }
.mensaje .meta { font-size: .75rem; color: var(--sutil); margin-top: .15rem; }
.historial { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: .45rem; }
.historial .sutil { display: block; font-size: .85rem; }
.historial form { display: inline; }

.tabla-scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: .93rem; }
th, td { text-align: left; padding: .45rem .5rem; border-bottom: 1px solid var(--borde); vertical-align: top; }
thead th { color: var(--sutil); font-weight: 600; font-size: .82rem; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
tr.secuencia th { background: var(--fondo); font-size: .85rem; }
.barra-col { width: 30%; min-width: 90px; }
progress { width: 100%; height: .7rem; appearance: none; border: none; border-radius: 999px; background: var(--gris-suave); overflow: hidden; }
progress::-webkit-progress-bar { background: var(--gris-suave); border-radius: 999px; }
progress::-webkit-progress-value { background: var(--acento); border-radius: 999px; }
progress::-moz-progress-bar { background: var(--acento); border-radius: 999px; }
.paso-espera td, .paso-recordatorio td, .paso-seguimiento td { color: var(--sutil); }
.conteos { list-style: none; padding: 0; margin: 0; }
.conteos li { display: flex; justify-content: space-between; gap: 1rem; padding: .3rem 0; border-bottom: 1px dashed var(--borde); }
.conteos strong { font-variant-numeric: tabular-nums; }
.diferencias td { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 12rem; }
.diferencias .antes { background: var(--alerta-suave); }
.diferencias .despues { background: var(--ok-suave); }
.solicitud { border-top: 1px solid var(--borde); padding: .8rem 0; }
.solicitud blockquote { margin: .4rem 0 .6rem; padding: .3rem .7rem; border-left: 3px solid var(--acento); color: var(--sutil); }
details summary { cursor: pointer; color: var(--acento); }
details[open] { padding-top: .4rem; }
.htmx-request { opacity: .6; transition: opacity .2s; }
`;
