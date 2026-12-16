import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readMetaConfig, removeMetaConfig, saveMetaConfig, tokenHint } from '../../ads/config.js';
import { MetaAdsError, normalizeAdAccountId } from '../../ads/types.js';
import { getConnection } from '../../db/repos/connections.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { accountDir } from '../../flows/loader.js';
import { field, type PanelContext } from '../context.js';
import { fmtDateTime, html } from '../html.js';
import { icon } from '../icons.js';
import { csrfField } from '../layout.js';
import { requireConnection } from './connections.js';

/** "950", "1.020,5" → pesos por unidad; null si no sirve. */
export function parseRate(raw: string): number | null {
  const t = raw.replace(/[\s$]/g, '');
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,4})?$|^\d+([.,]\d{1,4})?$/.test(t)) return null;
  const n = t.includes(',') ? Number(t.replace(/\./g, '').replace(',', '.')) : Number(t.replace(/\.(?=\d{3}(\D|$))/g, ''));
  return n > 0 && n < 1_000_000 ? n : null;
}

/**
 * Conexión con Meta Ads de la cuenta dueña del número: número de cuenta publicitaria y token de
 * solo lectura (ads_read). El panel verifica el token con Meta antes de guardarlo y nunca lo muestra.
 */
export function metaAdsRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const dataDir = ctx.opts.dataDir ?? 'data';
  const dirOf = (conn: string) => accountDir(dataDir, getConnection(db, conn)!.owner_id);

  const pageFor = (req: FastifyRequest, reply: FastifyReply, conn: string, o: { error?: string; cuenta?: string; tasa?: string } = {}) => {
    const cfg = readMetaConfig(dirOf(conn));
    const csrf = csrfField(req.session?.csrf_token);
    const available = Boolean(ctx.opts.metaAds);
    const form = html`<form method="post" action="/c/${conn}/meta-ads" class="formulario meta-ads-form">${csrf}
        <label>Número de cuenta publicitaria <input name="cuenta" required autocomplete="off" inputmode="numeric"
          value="${o.cuenta ?? cfg?.cuenta ?? ''}" placeholder="Ej.: act_1234567890"></label>
        <label>Token de acceso ${cfg ? html`<small>(déjalo vacío para mantener el actual, ${tokenHint(cfg.token)})</small>` : ''}
          <input name="token" type="password" ${cfg ? '' : 'required'} autocomplete="off" spellcheck="false"></label>
        <label>Pesos chilenos por 1 unidad de la moneda de la cuenta <small>(solo si la cuenta publicitaria no está en pesos; p. ej., 950 por 1 USD)</small>
          <input name="tasa" inputmode="decimal" autocomplete="off" value="${o.tasa ?? (cfg && cfg.moneda !== 'CLP' ? String(cfg.pesosPorUnidad).replace('.', ',') : '')}"></label>
        <button class="primario">${cfg ? 'Guardar cambios' : 'Conectar Meta Ads'}</button>
      </form>`;
    return ctx.render(req, reply, {
      title: 'Meta Ads',
      current: { id: conn, section: 'resumen' },
      body: html`<p class="volver"><a href="/c/${conn}">${icon('volver')} Resumen</a></p>
        <div class="encabezado"><h1>Meta Ads</h1></div>
        <div class="meta-ads">
          <section class="tarjeta">
            ${o.error ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${o.error}</p>` : ''}
            ${!available
              ? html`<p class="aviso aviso-info">Este panel no puede consultar Meta Ads.</p>`
              : cfg
                ? html`<h2>Conectada</h2>
                  <dl class="datos">
                    <dt>Cuenta</dt><dd>${cfg.nombre} (${cfg.cuenta})</dd>
                    <dt>Moneda</dt><dd>${cfg.moneda}${cfg.moneda === 'CLP' ? '' : ` · $${cfg.pesosPorUnidad.toLocaleString('es-CL')} por 1 ${cfg.moneda}`}</dd>
                    <dt>Zona horaria</dt><dd>${cfg.zona || '—'}</dd>
                    <dt>Token</dt><dd>${tokenHint(cfg.token)}</dd>
                    <dt>Conectada el</dt><dd>${fmtDateTime(cfg.conectadaEl)}</dd>
                  </dl>
                  ${cfg.zona && cfg.zona !== getConnection(db, conn)!.timezone
                    ? html`<p class="aviso aviso-info">La cuenta publicitaria cuenta los días en ${cfg.zona} y el panel en
                        ${getConnection(db, conn)!.timezone}: el gasto de cada día puede no calzar justo con las ventas.</p>`
                    : ''}
                  <details class="meta-ads-cambiar"><summary>Cambiar la conexión</summary>${form}</details>
                  <form method="post" action="/c/${conn}/meta-ads/quitar" class="meta-quitar">${csrf}
                    <button class="enlace peligro-enlace">Desconectar Meta Ads</button></form>`
                : html`<h2>Conecta tu cuenta publicitaria</h2>
                  <p>Con la conexión, el Resumen muestra cuánto invertiste en anuncios, cuánto te quedó y el ROAS
                    (ventas ÷ inversión). El panel solo lee el gasto: no crea ni cambia anuncios.</p>
                  <ol class="pasos-meta">
                    <li>En el Administrador de anuncios, copia el número de tu cuenta publicitaria (empieza con «act_» o son solo números).</li>
                    <li>En la configuración del negocio de Meta: Usuarios › Usuarios del sistema, crea uno (o usa el tuyo), asígnale la
                      cuenta publicitaria y genera un token con el permiso <strong>ads_read</strong>.</li>
                    <li>Pega los dos aquí. El panel los verifica con Meta antes de guardar.</li>
                  </ol>
                  ${form}`}
            <p class="sutil acceso-pie">El token se guarda en el servidor, fuera de la base de datos, y nunca se muestra completo.</p>
          </section>
        </div>`,
    });
  };

  app.get('/c/:conn/meta-ads', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return pageFor(req, reply, conn);
  });

  app.post('/c/:conn/meta-ads', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const client = ctx.opts.metaAds;
    const dir = dirOf(conn);
    const prev = readMetaConfig(dir);
    const rawAccount = field(req.body, 'cuenta');
    const rawRate = field(req.body, 'tasa').trim();
    const fail = (error: string) => {
      reply.code(400);
      return pageFor(req, reply, conn, { error, cuenta: rawAccount, tasa: rawRate });
    };
    if (!client) return fail('Este panel no puede consultar Meta Ads.');
    const account = normalizeAdAccountId(rawAccount);
    if (!account) return fail('Escribe el número de la cuenta publicitaria: «act_» seguido de números, o solo los números.');
    const token = field(req.body, 'token').trim() || prev?.token || '';
    if (token.length < 10) return fail('Pega el token de acceso de Meta.');
    let info;
    try {
      info = await client.account(account, token);
    } catch (e) {
      return fail(e instanceof MetaAdsError ? e.message : 'No se pudo verificar la cuenta con Meta.');
    }
    let rate = 1;
    if (info.currency !== 'CLP') {
      const r = parseRate(rawRate);
      if (r === null) {
        return fail(`Tu cuenta publicitaria usa ${info.currency}: escribe cuántos pesos chilenos vale 1 ${info.currency} para calcular el ROAS.`);
      }
      rate = r;
    }
    saveMetaConfig(dir, {
      cuenta: account,
      token,
      nombre: info.name,
      moneda: info.currency,
      zona: info.timezone,
      pesosPorUnidad: rate,
      conectadaEl: ctx.now().toISOString(),
    });
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'meta_ads_conectar', detail: { cuenta: account, moneda: info.currency }, at: ctx.now() });
    return reply.redirect(`/c/${conn}?aviso=meta_ads_conectada`, 303);
  });

  app.post('/c/:conn/meta-ads/quitar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    removeMetaConfig(dirOf(conn));
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'meta_ads_desconectar', at: ctx.now() });
    return reply.redirect(`/c/${conn}/meta-ads?aviso=meta_ads_desconectada`, 303);
  });
}
