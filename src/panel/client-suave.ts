import { createHash } from 'node:crypto';

/**
 * Cambios suaves en todo el panel (pedido del 2026-12-22: que ningún botón «recargue» la página).
 * Si la respuesta de un botón es la misma página, se compara con la que se ve (idiomorph) y cambia solo
 * lo distinto: quedan el scroll, los desplegables, el foco, los audios y lo escrito en otros formularios.
 * Un POST con error no cambia la página: el aviso aparece junto al formulario. Expone `window.panelSuave`.
 */
export const SUAVE_JS = String.raw`(() => {
  'use strict';
  // Desplegables que se cierran cuando su propio formulario se guardó.
  const SE_CIERRAN = '.meta-editar, .rango, .meta-ads-cambiar, .meta-ads-manual';
  const guardar = (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* sin almacenamiento */ } };
  const leer = (k) => { try { return sessionStorage.getItem(k); } catch { return null; } };

  // ── Campos ──
  const CAMPOS = 'input, textarea, select';
  function valor(c) {
    if (c.type === 'checkbox' || c.type === 'radio') return c.checked ? '1' : '';
    if (c.type === 'file') return Array.from(c.files || []).map((f) => f.name + f.size + f.lastModified).join('|');
    return c.value;
  }
  function modificado(c) {
    if (c.type === 'hidden' || c.type === 'submit') return false;
    if (c.type === 'checkbox' || c.type === 'radio') return c.checked !== c.defaultChecked;
    if (c.type === 'file') return Boolean(c.files && c.files.length);
    if (c.tagName === 'SELECT') {
      const o = Array.from(c.options);
      const marcada = o.map((x) => x.defaultSelected).lastIndexOf(true);
      return c.selectedIndex !== (marcada < 0 ? Math.min(0, o.length - 1) : marcada);
    }
    return c.value !== c.defaultValue;
  }

  // ── Avisos ──
  function quitarAvisos() { document.querySelectorAll('.aviso-flotante, .aviso-form').forEach((a) => a.remove()); }
  function flotante(texto, tipo) {
    quitarAvisos();
    const p = document.createElement('p');
    p.className = 'aviso aviso-' + (tipo || 'error') + ' aviso-flotante';
    p.setAttribute('role', tipo && tipo !== 'error' ? 'status' : 'alert');
    p.textContent = texto;
    (document.querySelector('main') || document.body).prepend(p);
    return p;
  }
  /** Error junto al formulario que se envió (o flotando, si es solo un botón). */
  function avisar(form, texto) {
    const conCampos = form && form.isConnected && form.offsetParent && Array.from(form.querySelectorAll(CAMPOS)).some((c) => c.type !== 'hidden' && c.offsetParent);
    if (!conCampos) return flotante(texto);
    quitarAvisos();
    const p = document.createElement('p');
    p.className = 'aviso aviso-error aviso-form';
    p.setAttribute('role', 'alert');
    p.textContent = texto;
    form.parentNode.insertBefore(p, form);
    p.scrollIntoView({ block: 'nearest' });
    return p;
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('.aviso-flotante');
    if (a && !e.target.closest('button, a')) a.remove();
  });
  function textoDelError(doc) {
    const e = doc.querySelector('[data-error]') || doc.querySelector('main [role="alert"].aviso-error:not(.estado-conexion *)');
    if (!e) return '';
    const lis = Array.from(e.querySelectorAll('li')).map((x) => x.textContent);
    return (lis.length ? lis.join(' · ') : e.textContent).replace(/\s+/g, ' ').trim();
  }

  // ── Comparar y cambiar solo lo distinto ──
  /** enviado: { form, valores } del formulario que se acaba de guardar (sus campos sí se actualizan). */
  function comparar(viejo, nuevo, estilo, enviado) {
    const form = enviado && enviado.form;
    const pisar = Boolean(enviado && enviado.pisar);
    const colas = [];
    let editor = null;
    window.Idiomorph.morph(viejo, nuevo, {
      morphStyle: estilo,
      callbacks: {
        beforeNodeMorphed(a, b) {
          if (a.nodeType !== 1 || b.nodeType !== 1) return true;
          if (a.id === 'editor-flujo' && b.id === a.id) { editor = { viejo: a, nuevo: document.importNode(b, true) }; return false; }
          if (/^(AUDIO|VIDEO)$/.test(a.tagName)) return a.getAttribute('src') !== b.getAttribute('src');
          if (a.matches('[data-adjunto], [data-grabar]')) return false;
          if (!pisar && a.matches(CAMPOS) && a.name && a.name === b.name && modificado(a)) {
            const antes = form && a.form === form && enviado.valores ? enviado.valores.get(a) : undefined;
            if (antes === undefined) return false;
            const ahora = valor(a);
            if (ahora === antes) { if (a.type === 'file') a.value = ''; return true; }
            // Se siguió escribiendo mientras se enviaba: queda solo lo nuevo si lo enviado ya se vació.
            if (a.tagName === 'TEXTAREA' && b.value === '' && ahora.startsWith(antes)) colas.push([a, ahora.slice(antes.length).trimStart()]);
            return false;
          }
          return true;
        },
        beforeAttributeUpdated(attr, el) {
          if (attr === 'open' && el.tagName === 'DETAILS') return Boolean(form && el.contains(form) && el.matches(SE_CIERRAN));
          if (attr === 'class' && el.matches('.lz-cajon')) return false;
          return true;
        },
      },
    });
    colas.forEach((c) => { c[0].value = c[1]; });
    if (editor && window.panelEditor) {
      const propio = form && form.id === 'editor-flujo';
      if (propio || pisar || !editor.viejo.hasAttribute('data-sucio')) window.panelEditor.cambiar(editor.viejo, editor.nuevo);
      else {
        // Otro botón de la página guardó algo (p. ej. el interruptor): lo que se está editando no se toca.
        ['base', 'estado'].forEach((n) => {
          const x = editor.viejo.elements[n], y = editor.nuevo.querySelector('[name="' + n + '"]');
          if (x && y) x.value = y.value;
        });
      }
    }
  }

  window.htmx.defineExtension('suave', {
    isInlineSwap: () => false,
    handleSwap(estilo, target, fragmento, info) {
      if (estilo !== 'suave') return false;
      if (target === document.body) {
        quitarAvisos();
        document.querySelectorAll('main > .aviso-error, .aviso-accion').forEach((a) => a.remove());
        comparar(target, fragmento, 'innerHTML', actual);
        info.elts.push(target);
        return Array.from(target.children);
      }
      comparar(target, fragmento, 'outerHTML', null);
      info.elts.push(target);
      return [target];
    },
  });

  // ── Envíos ──
  const enviando = new Map();
  /** Lo que se está aplicando en este momento (formulario enviado y sus valores). */
  let actual = null;
  /** Quién hizo el pedido (en algunos eventos, detail.elt es donde cae la respuesta). */
  const origen = (d) => (d.requestConfig && d.requestConfig.elt) || d.elt;
  const esPost = (d) => String((d.requestConfig && d.requestConfig.verb) || '').toLowerCase() === 'post';

  // Un solo envío a la vez por formulario, aunque se toque dos veces.
  document.addEventListener('submit', (e) => {
    if (enviando.has(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('htmx:beforeRequest', (e) => {
    const d = e.detail;
    const el = d.elt;
    // La tarjeta de conexión no se refresca mientras uno de sus botones está trabajando.
    if (el.id === 'estado' && Array.from(enviando.keys()).some((f) => el.contains(f))) { e.preventDefault(); return; }
    if (el.tagName === 'A' && !el.matches('.descartar') && hayCambios() && saleDeAqui(d.pathInfo.requestPath)
      && !window.confirm('Tienes cambios sin guardar. ¿Salir y perderlos?')) { e.preventDefault(); return; }
    if (el.tagName !== 'FORM' || !esPost(d)) return;
    const pisar = /\/activar$/.test(d.pathInfo.requestPath);
    if (pisar && hayCambios() && !window.confirm('Tienes cambios sin guardar: al activar otra versión se pierden. ¿Seguir?')) { e.preventDefault(); return; }
    const valores = new Map();
    Array.from(el.elements).forEach((c) => { if (c.name) valores.set(c, valor(c)); });
    const boton = d.requestConfig.triggeringEvent && d.requestConfig.triggeringEvent.submitter;
    if (boton) boton.classList.add('ocupado');
    enviando.set(el, { form: el, valores, boton, pisar });
  });
  document.addEventListener('htmx:afterRequest', (e) => {
    const el = origen(e.detail);
    const x = enviando.get(el);
    if (!x) return;
    if (x.boton) x.boton.classList.remove('ocupado');
    enviando.delete(el);
  });

  const titulo = (texto) => { const m = /<title>([\s\S]*?)<\/title>/.exec(texto); if (!m) return ''; const t = document.createElement('textarea'); t.innerHTML = m[1]; return t.value; };
  const camino = (u) => new URL(u, location.href).pathname.replace(/\/$/, '');

  document.addEventListener('htmx:beforeSwap', (e) => {
    const d = e.detail;
    const elt = origen(d);
    if (elt.id !== 'estado') { actual = null; suave = false; reemplazar = false; arriba = false; }
    const texto = d.serverResponse || '';
    const post = esPost(d);
    const pagina = texto.includes('<main');
    const envio = enviando.get(elt) || null;
    if (d.target !== document.body) {
      if (elt.id === 'estado') {
        if (d.xhr.status >= 400) d.shouldSwap = false;
        else if (d.xhr.status !== 204) d.swapOverride = 'suave';
      } else if (d.xhr.status >= 400) { d.shouldSwap = false; flotante('No se pudo cargar. Inténtalo de nuevo.'); }
      return;
    }
    if (d.xhr.status >= 400 && (post || !pagina)) {
      d.shouldSwap = false;
      if (d.xhr.status === 401 && !pagina) return sesionTerminada(elt);
      const doc = pagina ? new DOMParser().parseFromString(texto, 'text/html') : null;
      if (doc && doc.querySelector('[data-expirada]')) return void renovar(elt);
      const motivo = (doc && textoDelError(doc)) || 'No se pudo completar. Espera un momento e inténtalo de nuevo.';
      if (elt.id === 'editor-flujo' && window.panelEditor) window.panelEditor.error(elt, motivo);
      else avisar(elt, motivo);
      return;
    }
    const url = d.xhr.responseURL || '';
    const redirigido = !post || camino(url) !== camino(d.pathInfo.requestPath);
    const misma = titulo(texto) === document.title && (!redirigido || camino(url) === camino(location.href));
    if (!misma) {
      // Página nueva: sube apenas cambia. htmx lo haría al asentarla (20 ms después) y, si en ese lapso se
      // tocó «Atrás», ese salto atrasado pisaría la altura recién recuperada.
      if (d.boosted && !d.pathInfo.anchor) { d.swapOverride = 'innerHTML show:none'; arriba = true; }
      return;
    }
    const problema = post ? new DOMParser().parseFromString(texto, 'text/html').querySelector('.aviso-flotante.aviso-error') : null;
    if (problema) { d.shouldSwap = false; avisar(elt, problema.textContent.trim()); return; }
    actual = envio || (elt.tagName === 'FORM' ? { form: elt, valores: new Map(Array.from(elt.elements).map((c) => [c, valor(c)])) } : null)
      || (elt.tagName === 'A' ? { form: null, valores: null, pisar: elt.matches('.descartar') || hayCambios() } : null);
    d.swapOverride = 'suave show:none';
    d.panelSuave = true;
    suave = true;
    reemplazar = post;
  });
  let suave = false;
  let reemplazar = false;
  let arriba = false;
  document.addEventListener('htmx:afterSwap', () => { if (arriba) { arriba = false; window.scrollTo(0, 0); } });

  /** La sesión terminó: no se sale de la página, para no perder lo escrito. */
  function sesionTerminada(el) {
    const p = avisar(el, 'Tu sesión terminó. Lo que escribiste sigue aquí: ');
    const a = document.createElement('a');
    a.href = '/login';
    a.target = '_blank';
    a.rel = 'noopener';
    a.setAttribute('hx-boost', 'false');
    a.textContent = 'entra de nuevo en otra pestaña';
    p.append(a, ' y vuelve a tocar el botón.');
  }
  /** Se entró de nuevo en otra pestaña: se toma el permiso nuevo de esta misma página. */
  async function renovar(el) {
    try {
      const r = await fetch(location.href, { headers: { accept: 'text/html' } });
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      const nuevo = doc.querySelector('input[name="_csrf"]');
      if (!nuevo || camino(r.url) !== camino(location.href)) return void sesionTerminada(el);
      document.querySelectorAll('input[name="_csrf"]').forEach((i) => { i.value = nuevo.value; });
      avisar(el, 'Tu sesión se renovó: vuelve a tocar el botón.');
    } catch { avisar(el, 'No se pudo completar (¿sin conexión?). Inténtalo de nuevo.'); }
  }
  document.addEventListener('htmx:sendError', (e) => {
    if (e.detail.elt.id === 'estado') return;
    avisar(e.detail.elt, 'Sin conexión: no se hizo el cambio. Inténtalo de nuevo.');
  });

  // ── Dirección e historial ──
  let vista = '';
  const limpiar = (u) => { const x = new URL(u, location.href); x.searchParams.delete('aviso'); return x; };
  document.addEventListener('htmx:beforeHistoryUpdate', (e) => {
    const h = e.detail.history;
    const u = limpiar(h.path);
    if (suave && !u.hash) u.hash = location.hash;
    h.path = u.pathname + u.search + u.hash;
    if ((suave && reemplazar) || (u.pathname + u.search) === (location.pathname + location.search)) h.type = 'replace';
  });
  ['htmx:pushedIntoHistory', 'htmx:replacedInHistory'].forEach((n) => document.addEventListener(n, () => { vista = location.pathname + location.search; }));
  function quitarAvisoDeLaDireccion() {
    if (!new URLSearchParams(location.search).has('aviso')) return;
    const u = limpiar(location.href);
    try { history.replaceState(history.state, '', u.pathname + u.search + u.hash); } catch { /* nada */ }
  }
  document.addEventListener('htmx:afterSettle', (e) => {
    if (e.detail.target !== document.body && e.target !== document.body) return;
    const era = suave;
    // Los demás scripts leen panelSuave.reciente en este mismo evento.
    window.panelSuave.reciente = era;
    if (era && actual && actual.form && actual.form.matches('.chat-prueba')) {
      const lista = document.querySelector('#conversacion .desplazable');
      const t = document.querySelector('.chat-prueba textarea');
      if (lista) lista.scrollTop = lista.scrollHeight;
      if (t) { t.focus({ preventScroll: true }); t.scrollIntoView({ block: 'nearest' }); }
    }
    actual = null;
    preparar();
  });

  // «Atrás» vuelve a la misma altura.
  const lugar = () => 'altura:' + location.pathname + location.search;
  let enPausa = false;
  let espera = 0;
  window.addEventListener('scroll', () => {
    if (enPausa) return;
    const k = lugar();
    clearTimeout(espera);
    espera = setTimeout(() => { if (!enPausa && lugar() === k) guardar(k, String(window.scrollY)); }, 120);
  }, { passive: true });
  window.addEventListener('popstate', (e) => {
    // Solo cambió el #ancla (p. ej. se cerró una ventana): no se vuelve a pedir la página.
    if (location.pathname + location.search === vista) { e.stopImmediatePropagation(); return; }
    if (hayCambios() && !window.confirm('Tienes cambios sin guardar. ¿Salir y perderlos?')) {
      e.stopImmediatePropagation();
      history.pushState({ htmx: true }, '', vista);
      return;
    }
    enPausa = true;
  }, true);
  document.addEventListener('htmx:historyRestore', () => {
    suave = false;
    window.panelSuave.reciente = false;
    const y = Number(leer(lugar())) || 0;
    setTimeout(() => { window.scrollTo(0, y); enPausa = false; preparar(); }, 0);
  });
  document.addEventListener('htmx:historyCacheMissLoadError', () => location.reload());

  // «Volver» regresa con el período y los números que se estaban viendo.
  document.addEventListener('htmx:configRequest', (e) => {
    const el = e.detail.elt;
    if (el.tagName !== 'A' || !el.closest('.volver') || e.detail.path.includes('?')) return;
    const q = leer('ultima:' + e.detail.path);
    if (q) e.detail.path += q;
  });

  // ── Cambios sin guardar (editor de flujos y prompt de la IA) ──
  function hayCambios() {
    if (document.querySelector('#editor-flujo[data-sucio]')) return true;
    return Array.from(document.querySelectorAll('#contexto textarea[name="texto"], textarea[name="json"]')).some(modificado);
  }
  const saleDeAqui = (path) => {
    const u = new URL(path, location.href);
    return camino(u.href) !== camino(location.href) || u.search !== location.search;
  };
  window.addEventListener('beforeunload', (e) => { if (hayCambios()) e.preventDefault(); });

  // ── Detalles ──
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button[data-confirmar]');
    if (b && !window.confirm(b.dataset.confirmar)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('change', (e) => {
    const f = e.target.form;
    if (!f || !f.matches('[data-auto]')) return;
    if (e.target.name === 'flujo' && f.elements.version) f.elements.version.value = '';
    f.requestSubmit();
  });
  // El selector de número, «Rango» y los menús se cierran tocando fuera o con Esc.
  const MENUS = 'details.selector[open], details.rango[open], details.menu[open], .lz-agregar[open], .lz-mas[open]';
  document.addEventListener('click', (e) => { document.querySelectorAll(MENUS).forEach((d) => { if (!d.contains(e.target)) d.open = false; }); });
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('details.menu a');
    if (a) a.closest('details').open = false;
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll(MENUS).forEach((d) => { d.open = false; }); });

  function preparar() {
    quitarAvisoDeLaDireccion();
    vista = location.pathname + location.search;
    guardar('ultima:' + location.pathname, location.search);
  }
  window.panelSuave = {
    reciente: false,
    modificado,
    flotante,
    avisar,
    /** Cambia el contenido de una parte de la página (el refresco de «Chats»). */
    actualizar(el, nuevo) { comparar(el, nuevo, 'innerHTML', null); },
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', preparar);
  else preparar();
})();
`;

export const SUAVE_JS_VERSION = createHash('sha256').update(SUAVE_JS).digest('hex').slice(0, 10);
