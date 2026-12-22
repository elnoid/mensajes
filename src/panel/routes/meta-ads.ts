import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  readMetaConfig,
  readPendingToken,
  removeMetaConfig,
  removePendingToken,
  saveMetaConfig,
  savePendingToken,
  tokenHint,
} from '../../ads/config.js';
import { ensureRates, rateOn } from '../../ads/fx.js';
import { META_LOGIN_RETURN_PATH } from '../../ads/login.js';
import { sharedAdAccounts } from '../../ads/shared-accounts.js';
import { type AdAccountInfo, MetaAdsError, normalizeAdAccountId } from '../../ads/types.js';
import { ConnectionIdSchema } from '../../core/config.js';
import { getConnection } from '../../db/repos/connections.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { canAccessConnection } from '../../db/repos/panel-users.js';
import { accountDir } from '../../flows/loader.js';
import { field, type PanelContext } from '../context.js';
import { dayKey, fmtDateTime, type Html, html } from '../html.js';
import { icon } from '../icons.js';
import { csrfField } from '../layout.js';
import { errorPage } from '../server.js';
import { requireConnection } from './connections.js';

/** «dólar a $952,3» · «1 EUR = $1.050». */
export function fxText(currency: string, clp: number): string {
  const v = `$${clp.toLocaleString('es-CL', { maximumFractionDigits: 2 })}`;
  return currency === 'USD' ? `dólar a ${v}` : `1 ${currency} = ${v}`;
}

/**
 * `state` de «Conectar con Facebook»: el número y una firma atada a la sesión, para que la vuelta
 * de Facebook solo se acepte en la misma sesión que la pidió y para ese número.
 */
export function loginState(csrfToken: string, conn: string): string {
  return `${conn}.${createHmac('sha256', csrfToken).update(`meta-ads:${conn}`).digest('base64url')}`;
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const EXPIRED = 'Pasó demasiado tiempo desde que aprobaste en Facebook. Vuelve a pulsar «Conectar con Facebook».';
const BAD_RETURN = 'Esta aprobación de Facebook no corresponde a tu sesión. Vuelve a la página Meta Ads y pulsa «Conectar con Facebook».';

/**
 * Conexión con Meta Ads de la cuenta dueña del número: cuenta publicitaria y token de solo lectura
 * (ads_read). Se conecta con «Conectar con Facebook» (si la app de Meta está configurada) o pegando
 * un token. El panel verifica el token con Meta antes de guardarlo y nunca lo muestra.
 */
export function metaAdsRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const dataDir = ctx.opts.dataDir ?? 'data';
  const dirOf = (conn: string) => accountDir(dataDir, getConnection(db, conn)!.owner_id);

  const facebookButton = (conn: string, label = 'Conectar con Facebook') =>
    html`<a class="boton primario boton-facebook" href="/c/${conn}/meta-ads/facebook" hx-boost="false">${label}</a>`;

  /** Último cierre de esa moneda en pesos (lo busca si falta); null si está en pesos o no se pudo saber. */
  const currentRate = async (currency: string) => {
    if (currency === 'CLP') return null;
    const today = dayKey(ctx.now(), 'America/Santiago');
    for (const err of await ensureRates(db, ctx.opts.fx, currency, today, ctx.now())) {
      ctx.opts.log.warn({ err, moneda: currency }, 'no se pudo buscar el valor de la moneda');
    }
    return rateOn(db, currency, today);
  };

  const pageFor = async (req: FastifyRequest, reply: FastifyReply, conn: string, o: { error?: string; cuenta?: string } = {}) => {
    const cfg = readMetaConfig(dirOf(conn));
    const rate = cfg ? await currentRate(cfg.moneda) : null;
    const csrf = csrfField(req.session?.csrf_token);
    const available = Boolean(ctx.opts.metaAds);
    const withFacebook = available && Boolean(ctx.opts.metaLogin);
    const form = html`<form method="post" action="/c/${conn}/meta-ads" class="formulario meta-ads-form">${csrf}
        <label>Número de cuenta publicitaria <input name="cuenta" required autocomplete="off" inputmode="numeric"
          value="${o.cuenta ?? cfg?.cuenta ?? ''}" placeholder="Ej.: act_1234567890"></label>
        <label>Token de acceso ${cfg ? html`<small>(déjalo vacío para mantener el actual, ${tokenHint(cfg.token)})</small>` : ''}
          <input name="token" type="password" ${cfg ? '' : 'required'} autocomplete="off" spellcheck="false"></label>
        <button class="primario">${cfg ? 'Guardar cambios' : 'Conectar Meta Ads'}</button>
      </form>`;
    const manual = html`<ol class="pasos-meta">
        <li>En el Administrador de anuncios, copia el número de tu cuenta publicitaria (empieza con «act_» o son solo números).</li>
        <li>En la configuración del negocio de Meta: Usuarios › Usuarios del sistema, crea uno (o usa el tuyo), asígnale la
          cuenta publicitaria y genera un token con el permiso <strong>ads_read</strong>.</li>
        <li>Pega los dos aquí. El panel los verifica con Meta antes de guardar.</li>
      </ol>
      ${form}`;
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
                    <dt>Moneda</dt><dd>${cfg.moneda}${cfg.moneda === 'CLP' ? '' : ` · ${fxText(cfg.moneda, rate?.clp ?? cfg.pesosPorUnidad)}`}
                      ${rate
                        ? html`<small class="sutil">Último cierre (${rate.day.split('-').reverse().join('-')}, ${rate.source === 'banco'
                            ? 'Banco Central'
                            : html`<a href="https://www.exchangerate-api.com" rel="noopener" target="_blank">Exchange Rate API</a>`}).
                            Se actualiza solo; el gasto de cada día usa el cierre disponible ese día.</small>`
                        : cfg.moneda === 'CLP'
                          ? ''
                          : html`<small class="sutil">No se pudo buscar el valor de hoy: se usa el último conocido.</small>`}</dd>
                    <dt>Zona horaria</dt><dd>${cfg.zona || '—'}</dd>
                    <dt>Token</dt><dd>${tokenHint(cfg.token)}</dd>
                    <dt>Conectada el</dt><dd>${fmtDateTime(cfg.conectadaEl)}</dd>
                  </dl>
                  ${cfg.zona && cfg.zona !== getConnection(db, conn)!.timezone
                    ? html`<p class="aviso aviso-info">La cuenta publicitaria cuenta los días en ${cfg.zona} y el panel en
                        ${getConnection(db, conn)!.timezone}: el gasto de cada día puede no calzar justo con las ventas.</p>`
                    : ''}
                  <details class="meta-ads-cambiar"><summary>Cambiar la conexión</summary>
                    ${withFacebook
                      ? html`<p>${facebookButton(conn, 'Elegir otra cuenta con Facebook')}</p>
                        <details class="meta-ads-manual"><summary>Pegar un token</summary>${form}</details>`
                      : form}
                  </details>
                  <form method="post" action="/c/${conn}/meta-ads/quitar" class="meta-quitar"
                    hx-confirm="¿Desconectar Meta Ads? Se borra el token del servidor.">${csrf}
                    <button class="enlace peligro-enlace">Desconectar Meta Ads</button></form>`
                : html`<h2>Conecta tu cuenta publicitaria</h2>
                  <p>Con la conexión, el Resumen muestra cuánto invertiste en anuncios, cuánto te quedó y el ROAS
                    (ventas ÷ inversión). El panel solo lee el gasto: no crea ni cambia anuncios.</p>
                  ${withFacebook
                    ? html`<p class="meta-ads-facebook">${facebookButton(conn)}</p>
                      <p class="sutil">Facebook te pregunta qué cuentas publicitarias compartir con el panel; después eliges una aquí.</p>
                      <details class="meta-ads-manual"><summary>Conectar pegando un token</summary>${manual}</details>`
                    : manual}`}
            <p class="sutil acceso-pie">El token se guarda en el servidor, fuera de la base de datos, y nunca se muestra completo.</p>
          </section>
        </div>`,
    });
  };

  /**
   * Verifica la cuenta con Meta, busca el valor de la moneda si no está en pesos y guarda la conexión.
   * `fail` muestra el error en la página desde donde se pidió.
   */
  const connect = async (
    req: FastifyRequest,
    reply: FastifyReply,
    conn: string,
    a: { account: string; token: string; via: 'token' | 'facebook' },
    fail: (error: string) => FastifyReply | Promise<FastifyReply>,
  ) => {
    const client = ctx.opts.metaAds!;
    let info: AdAccountInfo;
    try {
      info = await client.account(a.account, a.token);
    } catch (e) {
      return fail(e instanceof MetaAdsError ? e.message : 'No se pudo verificar la cuenta con Meta.');
    }
    let rate = 1;
    if (info.currency !== 'CLP') {
      const r = await currentRate(info.currency);
      if (!r) return fail(`No se pudo buscar cuántos pesos vale 1 ${info.currency}. Intenta de nuevo en unos minutos.`);
      rate = r.clp;
    }
    const dir = dirOf(conn);
    const prev = readMetaConfig(dir);
    saveMetaConfig(dir, {
      cuenta: a.account,
      token: a.token,
      nombre: info.name,
      moneda: info.currency,
      zona: info.timezone,
      pesosPorUnidad: rate,
      // Renovar el token de la misma cuenta no reinicia los avisos de anuncios.
      conectadaEl: prev?.cuenta === a.account ? prev.conectadaEl : ctx.now().toISOString(),
    });
    removePendingToken(dir);
    logPanelAction(db, {
      userId: req.user!.id,
      connectionId: conn,
      action: 'meta_ads_conectar',
      detail: { cuenta: a.account, moneda: info.currency, via: a.via },
      at: ctx.now(),
    });
    return reply.redirect(`/c/${conn}?aviso=meta_ads_conectada`, 303);
  };

  app.get('/c/:conn/meta-ads', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return pageFor(req, reply, conn);
  });

  app.post('/c/:conn/meta-ads', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const prev = readMetaConfig(dirOf(conn));
    const rawAccount = field(req.body, 'cuenta');
    const fail = (error: string) => {
      reply.code(400);
      return pageFor(req, reply, conn, { error, cuenta: rawAccount });
    };
    if (!ctx.opts.metaAds) return fail('Este panel no puede consultar Meta Ads.');
    const account = normalizeAdAccountId(rawAccount);
    if (!account) return fail('Escribe el número de la cuenta publicitaria: «act_» seguido de números, o solo los números.');
    const token = field(req.body, 'token').trim() || prev?.token || '';
    if (token.length < 10) return fail('Pega el token de acceso de Meta.');
    return connect(req, reply, conn, { account, token, via: 'token' }, fail);
  });

  app.post('/c/:conn/meta-ads/quitar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    removeMetaConfig(dirOf(conn));
    removePendingToken(dirOf(conn));
    logPanelAction(db, { userId: req.user!.id, connectionId: conn, action: 'meta_ads_desconectar', at: ctx.now() });
    return reply.redirect(`/c/${conn}/meta-ads?aviso=meta_ads_desconectada`, 303);
  });

  // ── Conectar con Facebook ──────────────────────────────────────────────────────────────────

  app.get('/c/:conn/meta-ads/facebook', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const login = ctx.opts.metaLogin;
    if (!login || !ctx.opts.metaAds || !req.session) return reply.redirect(`/c/${conn}/meta-ads`, 303);
    return reply.redirect(login.authorizeUrl(loginState(req.session.csrf_token, conn)), 303);
  });

  // Facebook vuelve siempre a la misma dirección (la registrada en la app de Meta); el número va en `state`.
  app.get(META_LOGIN_RETURN_PATH, async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : '');
    const state = str('state');
    const conn = state.slice(0, Math.max(0, state.indexOf('.')));
    const login = ctx.opts.metaLogin;
    const client = ctx.opts.metaAds;
    if (
      !login ||
      !client ||
      !req.session ||
      !req.user ||
      !ConnectionIdSchema.safeParse(conn).success ||
      !sameText(state, loginState(req.session.csrf_token, conn)) ||
      !canAccessConnection(db, req.user, conn)
    ) {
      return errorPage(ctx, req, reply, 400, BAD_RETURN);
    }
    if (str('error')) return reply.redirect(`/c/${conn}/meta-ads?aviso=meta_ads_cancelada`, 303);
    const fail = (error: string) => {
      reply.code(400);
      return pageFor(req, reply, conn, { error });
    };
    const code = str('code');
    if (!code) return fail(EXPIRED);
    let token: string;
    let accounts: AdAccountInfo[];
    try {
      token = await login.exchangeCode(code);
    } catch (e) {
      return fail(e instanceof MetaAdsError ? e.message : 'No se pudo conectar con Facebook.');
    }
    try {
      accounts = await sharedAdAccounts(client, login, token);
    } catch (e) {
      if (e instanceof MetaAdsError && (e.kind === 'permiso' || e.kind === 'cuenta') && e.detail.startsWith('Meta dice')) {
        return fail(`Facebook aprobó la conexión, pero Meta no dejó ver tus cuentas publicitarias. ${e.detail}`.trim());
      }
      return fail(e instanceof MetaAdsError ? e.message : 'No se pudo consultar Meta.');
    }
    const only = accounts.length === 1 ? accounts[0]! : null;
    if (only && only.currency === 'CLP' && only.active !== false) {
      return connect(req, reply, conn, { account: only.id, token, via: 'facebook' }, fail);
    }
    savePendingToken(dirOf(conn), token, ctx.now());
    return reply.redirect(`/c/${conn}/meta-ads/elegir`, 303);
  });

  const choosePage = async (req: FastifyRequest, reply: FastifyReply, conn: string, o: { error?: string; cuenta?: string } = {}) => {
    const token = readPendingToken(dirOf(conn), ctx.now());
    if (!token || !ctx.opts.metaAds) {
      // Ya conectada (p. ej., recargó esta página después de elegir): sin aviso de vencido.
      if (readMetaConfig(dirOf(conn))) return reply.redirect(`/c/${conn}/meta-ads`, 303);
      return reply.redirect(`/c/${conn}/meta-ads?aviso=meta_ads_expirada`, 303);
    }
    let accounts: AdAccountInfo[];
    try {
      accounts = await sharedAdAccounts(ctx.opts.metaAds, ctx.opts.metaLogin, token);
    } catch (e) {
      reply.code(400);
      return pageFor(req, reply, conn, { error: e instanceof MetaAdsError ? e.message : 'No se pudo consultar Meta.' });
    }
    const csrf = csrfField(req.session?.csrf_token);
    const foreign = accounts.some((a) => a.currency !== 'CLP');
    const option = (a: AdAccountInfo): Html => html`<label class="opcion-cuenta">
        <input type="radio" name="cuenta" value="${a.id}" required ${o.cuenta === a.id || accounts.length === 1 ? 'checked' : ''}>
        <span><strong>${a.name}</strong>
          <small>${a.id} · ${a.currency}${a.active === false ? ' · desactivada en Meta' : ''}</small></span>
      </label>`;
    return ctx.render(req, reply, {
      title: 'Elige la cuenta publicitaria',
      current: { id: conn, section: 'resumen' },
      body: html`<p class="volver"><a href="/c/${conn}/meta-ads">${icon('volver')} Meta Ads</a></p>
        <div class="encabezado"><h1>Elige la cuenta publicitaria</h1></div>
        <div class="meta-ads">
          <section class="tarjeta">
            ${o.error ? html`<p class="aviso aviso-error" role="alert">${icon('alerta')}${o.error}</p>` : ''}
            ${accounts.length === 0
              ? html`<p>Facebook no compartió ninguna cuenta publicitaria con el panel. Vuelve a conectar y, cuando Facebook
                  pregunte, marca la cuenta publicitaria que quieres usar.</p>
                <p>${facebookButton(conn, 'Volver a conectar con Facebook')}</p>`
              : html`<form method="post" action="/c/${conn}/meta-ads/elegir" class="formulario">${csrf}
                  <fieldset class="cuentas-meta"><legend>Cuentas que compartiste en Facebook</legend>
                    ${accounts.map(option)}
                  </fieldset>
                  ${foreign
                    ? html`<p class="sutil">El gasto de una cuenta que no está en pesos se convierte solo, con el valor del último cierre.</p>`
                    : ''}
                  <button class="primario">Conectar esta cuenta</button>
                </form>`}
            <form method="post" action="/c/${conn}/meta-ads/elegir/cancelar" class="meta-quitar">${csrf}
              <button class="enlace">Cancelar</button></form>
          </section>
        </div>`,
    });
  };

  app.get('/c/:conn/meta-ads/elegir', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    return choosePage(req, reply, conn);
  });

  app.post('/c/:conn/meta-ads/elegir', async (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    const token = readPendingToken(dirOf(conn), ctx.now());
    if (!token || !ctx.opts.metaAds) return reply.redirect(`/c/${conn}/meta-ads?aviso=meta_ads_expirada`, 303);
    const rawAccount = field(req.body, 'cuenta');
    const fail = (error: string) => {
      reply.code(400);
      return choosePage(req, reply, conn, { error, cuenta: rawAccount });
    };
    const account = normalizeAdAccountId(rawAccount);
    if (!account) return fail('Elige una de las cuentas publicitarias.');
    // Solo una de las cuentas que la persona compartió en Facebook.
    let shared: AdAccountInfo[];
    try {
      shared = await sharedAdAccounts(ctx.opts.metaAds, ctx.opts.metaLogin, token);
    } catch (e) {
      return fail(e instanceof MetaAdsError ? e.message : 'No se pudo consultar Meta.');
    }
    if (!shared.some((a) => a.id === account)) return fail('Elige una de las cuentas publicitarias.');
    return connect(req, reply, conn, { account, token, via: 'facebook' }, fail);
  });

  app.post('/c/:conn/meta-ads/elegir/cancelar', (req, reply) => {
    const conn = requireConnection(ctx, req, reply);
    if (!conn) return reply;
    removePendingToken(dirOf(conn));
    return reply.redirect(`/c/${conn}/meta-ads`, 303);
  });
}
