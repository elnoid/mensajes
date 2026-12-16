import { createHash } from 'node:crypto';

/**
 * Scripts del navegador (archivos aparte por la CSP: nada de scripts en línea). Se escriben en JS
 * simple, sin dependencias, y el panel funciona sin ellos (salvo mover el lienzo y dibujar sus líneas).
 */

/** Modo claro/oscuro: el del teléfono, o el que elija la persona con el botón sol/luna (se recuerda en este dispositivo). */
export const TEMA_JS = String.raw`(function () {
  var root = document.documentElement;
  try {
    var t = localStorage.getItem('tema');
    if (t === 'oscuro' || t === 'claro') root.setAttribute('data-tema', t);
  } catch (e) {}
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-tema-boton]') : null;
    if (!b) return;
    var actual = root.getAttribute('data-tema') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro');
    var nuevo = actual === 'oscuro' ? 'claro' : 'oscuro';
    root.setAttribute('data-tema', nuevo);
    try { localStorage.setItem('tema', nuevo); } catch (e) {}
  });
})();
`;

/**
 * Lienzo del editor de flujos: mover (arrastrar), acercar/alejar (rueda o botones), dibujar las líneas entre
 * bloques y sus «+», el mapa chico y abrir el panel lateral del bloque elegido (también con #ancla).
 */
export const LIENZO_JS = String.raw`(function () {
  function abrir(cajon, el) {
    document.querySelectorAll('.lz-cajon.abierto').forEach(function (c) { if (c !== cajon) c.classList.remove('abierto'); });
    document.querySelectorAll('.lz-nodo.elegido').forEach(function (n) { n.classList.remove('elegido'); });
    document.body.classList.toggle('lz-con-cajon', !!cajon);
    if (!cajon) return;
    cajon.classList.add('abierto');
    var nodo = document.querySelector('[data-cajon="' + cajon.id + '"]');
    if (nodo) nodo.classList.add('elegido');
    if (el && el !== cajon) el.scrollIntoView({ block: 'center' });
  }
  function abrirDesdeAncla() {
    var id = decodeURIComponent(location.hash.slice(1));
    var el = id ? document.getElementById(id) : null;
    abrir(el ? (el.classList.contains('lz-cajon') ? el : el.closest('.lz-cajon')) : null, el);
  }
  // Al volver de «Revisar cambios» o de agregar algo, se reabre el bloque que estaba abierto; si
  // hubo un error y hay un mensaje vacío, se abre ese.
  function abrirAlVolver() {
    var guardado = null;
    try { guardado = sessionStorage.getItem('lienzo-cajon'); sessionStorage.removeItem('lienzo-cajon'); } catch (e) {}
    if (location.hash || !document.querySelector('.lz-form')) return;
    var vacio = null;
    if (document.querySelector('[role="alert"]')) {
      document.querySelectorAll('.lz-cajon textarea').forEach(function (t) { if (!vacio && !t.value.trim()) vacio = t; });
    }
    if (vacio) return abrir(vacio.closest('.lz-cajon'), vacio);
    var cajon = guardado ? document.getElementById(guardado) : null;
    if (cajon && cajon.classList.contains('lz-cajon')) abrir(cajon, null);
  }
  document.addEventListener('submit', function (ev) {
    var f = ev.target;
    if (!f.classList || !f.classList.contains('lz-form')) return;
    var abierto = document.querySelector('.lz-form .lz-cajon.abierto');
    try { if (abierto) sessionStorage.setItem('lienzo-cajon', abierto.id); } catch (e) {}
  });
  function cerrar() {
    if (location.hash && location.hash !== '#lienzo') location.hash = 'lienzo';
    abrir(null, null);
  }
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href="#lienzo"]') : null;
    if (a) abrir(null, null);
  });
  // La ventana del bloque se cierra también con Esc o tocando fuera de ella.
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && document.querySelector('.lz-cajon.abierto, .lz-cajon:target')) cerrar();
  });
  document.addEventListener('pointerdown', function (ev) {
    var abierta = document.querySelector('.lz-cajon.abierto, .lz-cajon:target');
    if (!abierta || abierta.contains(ev.target)) return;
    var r = abierta.getBoundingClientRect();
    if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) return;
    ev.preventDefault();
    cerrar();
  });

  // Subir y bajar mensajes sin recargar: se mueven en la página y se anota la posición en "pos:<id>";
  // el orden se guarda con «Guardar cambios» (o con cualquier otro botón del editor).
  function posDe(li) { return li && li.querySelector(':scope > input[name^="pos:"]'); }
  function vecino(li, dir) {
    var x = dir === 'arriba' ? li.previousElementSibling : li.nextElementSibling;
    while (x && !posDe(x)) x = dir === 'arriba' ? x.previousElementSibling : x.nextElementSibling;
    return x;
  }
  function marcarBordes(lista) {
    var pasos = [].filter.call(lista.children, function (li) { return posDe(li); });
    pasos.forEach(function (li, k) {
      var arriba = li.querySelector(':scope > .paso-barra [data-mover="arriba"]');
      var abajo = li.querySelector(':scope > .paso-barra [data-mover="abajo"]');
      if (arriba) arriba.disabled = k === 0;
      if (abajo) abajo.disabled = k === pasos.length - 1;
    });
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('button[data-mover]') : null;
    if (!b) return;
    var li = b.closest('li');
    if (!posDe(li)) return;
    ev.preventDefault();
    var dir = b.getAttribute('data-mover');
    var otro = vecino(li, dir);
    if (!otro) return;
    if (dir === 'arriba') li.parentNode.insertBefore(li, otro);
    else li.parentNode.insertBefore(otro, li);
    var a = posDe(li), c = posDe(otro), t = a.value;
    a.value = c.value;
    c.value = t;
    marcarBordes(li.parentNode);
    if (!b.disabled) b.focus();
    li.scrollIntoView({ block: 'nearest' });
  });

  // «Subir archivo» sin recargar: se envía el formulario por detrás y se reemplaza solo ese mensaje
  // (con el archivo nuevo elegido) y el borrador. Si algo falla, se muestra el error en el mensaje.
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('button[name="accion"][value^="cargar:"]') : null;
    if (!b || !b.form || !window.fetch || !window.DOMParser) return;
    var form = b.form, id = b.value.slice('cargar:'.length);
    var archivo = form.querySelector('input[type="file"][name="subir:' + id + '"]');
    ev.preventDefault();
    if (!archivo || !archivo.files || !archivo.files.length) { if (archivo) archivo.click(); return; }
    var datos = new FormData(form);
    datos.set('accion', b.value);
    form.querySelectorAll('input[type="file"]').forEach(function (f) { if (f !== archivo) datos.delete(f.name); });
    var antes = b.innerHTML;
    b.disabled = true;
    b.textContent = 'Subiendo…';
    function avisar(li, texto) {
      var viejo = li.querySelector(':scope > .aviso-subida');
      if (viejo) viejo.remove();
      var d = document.createElement('div');
      d.className = 'aviso aviso-error aviso-subida';
      d.setAttribute('role', 'alert');
      d.textContent = texto;
      li.appendChild(d);
    }
    fetch(form.action, { method: 'POST', body: datos, credentials: 'same-origin' })
      .then(function (r) { return r.text(); })
      .then(function (texto) {
        var doc = new DOMParser().parseFromString(texto, 'text/html');
        var nuevo = doc.getElementById('p-' + id), actual = document.getElementById('p-' + id);
        var borrador = doc.querySelector('input[name="borrador"]');
        if (borrador && form.elements.borrador) form.elements.borrador.value = borrador.value;
        if (nuevo && actual) {
          actual.replaceWith(document.importNode(nuevo, true));
          actual = document.getElementById('p-' + id);
          marcarBordes(actual.parentNode);
        } else {
          b.disabled = false;
          b.innerHTML = antes;
        }
        var alerta = doc.querySelector('[role="alert"]');
        if (alerta && actual) avisar(actual, alerta.textContent.replace(/\s+/g, ' ').trim());
        else if (!nuevo && actual) avisar(actual, 'No se pudo subir el archivo. Inténtalo de nuevo.');
      })
      .catch(function () {
        b.disabled = false;
        b.innerHTML = antes;
        var li = document.getElementById('p-' + id);
        if (li) avisar(li, 'No se pudo subir el archivo (¿sin conexión?). Inténtalo de nuevo.');
      });
  });

  function iniciar() {
    document.querySelectorAll('.hilo').forEach(function (ol) { if (ol.querySelector(':scope > li > input[name^="pos:"]')) marcarBordes(ol); });
    var lz = document.querySelector('[data-lienzo]');
    abrirDesdeAncla();
    abrirAlVolver();
    if (!lz) return;
    var mundo = lz.querySelector('.lz-mundo');
    var svg = lz.querySelector('.lz-aristas');
    var mapa = lz.querySelector('.lz-mapa');
    var vista = null;
    var fMapa = 1;
    var clave = 'lienzo:' + location.pathname.replace(/\/revisar$/, '');
    var s = 1, x = 0, y = 0;
    var guardado = null;
    try { guardado = JSON.parse(sessionStorage.getItem(clave) || 'null'); } catch (e) {}

    function limitar(v, a, b) { return Math.min(b, Math.max(a, v)); }
    function aplicar() {
      mundo.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')';
      try { sessionStorage.setItem(clave, JSON.stringify({ s: s, x: x, y: y })); } catch (e) {}
      if (vista) {
        vista.style.left = (-x / s) * fMapa + 'px';
        vista.style.top = (-y / s) * fMapa + 'px';
        vista.style.width = (lz.clientWidth / s) * fMapa + 'px';
        vista.style.height = (lz.clientHeight / s) * fMapa + 'px';
      }
    }
    function verTodo() {
      var w = mundo.offsetWidth, h = mundo.offsetHeight, W = lz.clientWidth, H = lz.clientHeight;
      s = limitar(Math.min((W - 48) / w, (H - 48) / h), 0.5, 1);
      x = w * s < W ? (W - w * s) / 2 : 24;
      y = h * s < H ? (H - h * s) / 2 : 24;
      aplicar();
    }
    function zoom(cx, cy, factor) {
      var r = lz.getBoundingClientRect();
      var px = cx - r.left, py = cy - r.top;
      var ns = limitar(s * factor, 0.3, 1.6);
      x = px - ((px - x) * ns) / s;
      y = py - ((py - y) * ns) / s;
      s = ns;
      aplicar();
    }
    function punto(el) {
      var r = el.getBoundingClientRect(), m = mundo.getBoundingClientRect();
      return { x: (r.left + r.width / 2 - m.left) / s, y: (r.top + r.height / 2 - m.top) / s };
    }
    function caja(el) {
      var r = el.getBoundingClientRect(), m = mundo.getBoundingClientRect();
      return { x: (r.left - m.left) / s, y: (r.top - m.top) / s, w: r.width / s, h: r.height / s };
    }
    function dibujar() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      svg.setAttribute('width', mundo.offsetWidth);
      svg.setAttribute('height', mundo.offsetHeight);
      lz.querySelectorAll('[data-a]').forEach(function (p) {
        var destino = document.getElementById(p.getAttribute('data-a'));
        if (!destino) return;
        var a = punto(p), b = punto(destino.querySelector('.lz-entrada') || destino);
        var k = Math.max(48, Math.abs(b.x - a.x) / 2);
        var linea = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        linea.setAttribute('d', 'M' + a.x + ',' + a.y + ' C' + (a.x + k) + ',' + a.y + ' ' + (b.x - k) + ',' + b.y + ' ' + b.x + ',' + b.y);
        if (p.getAttribute('data-c')) linea.setAttribute('class', p.getAttribute('data-c'));
        svg.appendChild(linea);
        var mas = p.getAttribute('data-mas') ? document.getElementById(p.getAttribute('data-mas')) : null;
        if (mas) {
          mas.style.left = (a.x + 3 * (a.x + k) + 3 * (b.x - k) + b.x) / 8 + 'px';
          mas.style.top = (a.y + 3 * a.y + 3 * b.y + b.y) / 8 + 'px';
          mas.classList.add('listo');
        }
      });
      if (mapa) {
        mapa.textContent = '';
        fMapa = Math.min(mapa.clientWidth / mundo.offsetWidth, mapa.clientHeight / mundo.offsetHeight);
        lz.querySelectorAll('.lz-nodo, .lz-fin').forEach(function (n) {
          var c = caja(n), i = document.createElement('i');
          i.style.left = c.x * fMapa + 'px'; i.style.top = c.y * fMapa + 'px';
          i.style.width = c.w * fMapa + 'px'; i.style.height = c.h * fMapa + 'px';
          mapa.appendChild(i);
        });
        vista = document.createElement('b');
        mapa.appendChild(vista);
      }
      aplicar();
    }

    // Mover: arrastrando con el mouse o el dedo (desde cualquier parte que no sea un control).
    var inicio = null, moviendo = false;
    lz.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      if (ev.target.closest('button, input, textarea, select, summary, label, .lz-mas, .lz-controles, .lz-mapa')) return;
      inicio = { cx: ev.clientX, cy: ev.clientY, x: x, y: y, id: ev.pointerId };
      moviendo = false;
    });
    lz.addEventListener('pointermove', function (ev) {
      if (!inicio || ev.pointerId !== inicio.id) return;
      var dx = ev.clientX - inicio.cx, dy = ev.clientY - inicio.cy;
      if (!moviendo && Math.abs(dx) + Math.abs(dy) > 6) {
        moviendo = true;
        lz.classList.add('moviendo');
        try { lz.setPointerCapture(ev.pointerId); } catch (e) {}
      }
      if (!moviendo) return;
      x = inicio.x + dx;
      y = inicio.y + dy;
      aplicar();
    });
    function soltar() { inicio = null; lz.classList.remove('moviendo'); }
    lz.addEventListener('pointerup', soltar);
    lz.addEventListener('pointercancel', soltar);
    lz.addEventListener('click', function (ev) { if (moviendo) { ev.preventDefault(); ev.stopPropagation(); moviendo = false; } }, true);
    // La rueda solo acerca o aleja (hacia el puntero); para moverse se arrastra con el mouse.
    lz.addEventListener('wheel', function (ev) {
      if (ev.target.closest('.lz-mas[open], textarea')) return;
      ev.preventDefault();
      var d = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
      zoom(ev.clientX, ev.clientY, Math.exp(-limitar(d, -120, 120) * 0.0015));
    }, { passive: false });

    lz.querySelectorAll('[data-zoom]').forEach(function (b) {
      b.addEventListener('click', function () {
        var r = lz.getBoundingClientRect(), modo = b.getAttribute('data-zoom');
        if (modo === 'todo') verTodo();
        else zoom(r.left + r.width / 2, r.top + r.height / 2, modo === 'mas' ? 1.2 : 1 / 1.2);
      });
    });
    if (mapa) {
      mapa.addEventListener('click', function (ev) {
        var r = mapa.getBoundingClientRect();
        x = lz.clientWidth / 2 - ((ev.clientX - r.left) / fMapa) * s;
        y = lz.clientHeight / 2 - ((ev.clientY - r.top) / fMapa) * s;
        aplicar();
      });
    }
    // Al abrir un «+» de una línea, se cierran los demás.
    lz.querySelectorAll('.lz-mas').forEach(function (d) {
      d.addEventListener('toggle', function () {
        if (d.open) lz.querySelectorAll('.lz-mas[open]').forEach(function (o) { if (o !== d) o.open = false; });
      });
    });

    if (guardado && guardado.s) { s = guardado.s; x = guardado.x; y = guardado.y; dibujar(); }
    else { dibujar(); verTodo(); }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(dibujar);
    lz.querySelectorAll('img').forEach(function (img) { if (!img.complete) img.addEventListener('load', dibujar); });
    alCambiarTamano = aplicar;
    lz.classList.add('listo');
  }

  var alCambiarTamano = null;
  window.addEventListener('resize', function () { if (alCambiarTamano) alCambiarTamano(); });
  window.addEventListener('hashchange', abrirDesdeAncla);
  // El panel cambia de página sin recargar (hx-boost): al llegar contenido nuevo al <body>, se arma de nuevo.
  function alCambiarPagina(ev) {
    if (ev.detail && ev.detail.target !== document.body && ev.type !== 'htmx:historyRestore') return;
    alCambiarTamano = null;
    iniciar();
  }
  document.addEventListener('htmx:afterSettle', alCambiarPagina);
  document.addEventListener('htmx:historyRestore', alCambiarPagina);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
`;

export const TEMA_JS_VERSION = createHash('sha256').update(TEMA_JS).digest('hex').slice(0, 10);
export const LIENZO_JS_VERSION = createHash('sha256').update(LIENZO_JS).digest('hex').slice(0, 10);
