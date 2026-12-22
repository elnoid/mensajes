import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type KeyCheck, keyHint, looksLikeApiKey } from '../../ai/keys.js';
import { logPanelAction } from '../../db/repos/panel-auth.js';
import { field, type PanelContext } from '../context.js';
import { fmtDateTime, type Html, html } from '../html.js';
import { icon } from '../icons.js';
import { csrfField } from '../layout.js';

export const AI_KEY_PATH = '/clave-ia';

const CHECK_ERROR: Record<Exclude<KeyCheck, 'ok'>, string> = {
  invalida: 'Anthropic no aceptó esa clave. Revisa que la copiaste completa y que sigue activa.',
  sin_modelo: 'Esa clave no tiene acceso al modelo que usa la IA (Claude Haiku 5.5). Crea otra en tu cuenta de Anthropic.',
  error: 'No se pudo revisar la clave con Anthropic. No se guardó: intenta de nuevo en unos minutos.',
};

/**
 * «Clave de la IA» (`/clave-ia`): cada persona conecta su propia clave de Anthropic y paga su uso. Es
 * siempre la de quien entró: nadie, tampoco el administrador, ve ni cambia la de otra cuenta.
 */
export function aiKeyRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const keys = ctx.opts.aiKeys;
  const verify = ctx.opts.aiKeyVerifier;
  if (!keys || !verify) return;

  const page = (req: FastifyRequest, reply: FastifyReply, error?: string) => {
    const user = req.user!;
    const csrf = csrfField(req.session!.csrf_token);
    const key = keys.read(user.id);
    const source = keys.source(user.id);
    const form = html`<form method="post" action="${AI_KEY_PATH}" class="formulario">${csrf}
        <label>Clave de la API de Anthropic
          <input name="clave" type="password" required maxlength="400" autocomplete="off" spellcheck="false" placeholder="sk-ant-…"></label>
        <button class="primario">${key ? 'Cambiar clave' : 'Conectar clave'}</button>
      </form>`;
    const status: Html = key
      ? html`<h2>Conectada</h2>
          <dl class="datos"><dt>Clave</dt><dd>${keyHint(key.clave)}</dd><dt>Conectada el</dt><dd>${fmtDateTime(key.conectadaEl)}</dd></dl>
          <p class="ayuda">El uso de la IA en tus números se cobra a tu cuenta de Anthropic.</p>
          <details><summary>Cambiar la clave</summary>${form}</details>
          <form method="post" action="${AI_KEY_PATH}/quitar">${csrf}
            <button class="peligro" data-confirmar="${keys.usesServerKey(user.id)
              ? '¿Quitar tu clave? La IA de tus números pasará a usar la clave del servidor, si hay una.'
              : '¿Quitar tu clave? La IA dejará de responder en tus números.'}">Quitar clave</button></form>`
      : html`<h2>${source === 'servidor' ? 'Usas la clave del servidor' : 'Sin conectar'}</h2>
          <p>${source === 'servidor'
            ? 'Eres administrador: la IA de tus números funciona con la clave del servidor. Si conectas una propia, se usa esa.'
            : 'La IA no funciona en tus números hasta que conectes tu clave. Los flujos siguen funcionando sin ella.'}</p>
          ${form}`;
    return ctx.render(req, reply, {
      title: 'Clave de la IA',
      back: true,
      body: html`<p class="volver"><a href="/">${icon('volver')} Números</a></p>
        <div class="encabezado"><h1>Clave de la IA</h1></div>
        <div class="numero-pagina">
          ${user.ai_allowed === 1 ? '' : html`<p class="aviso aviso-info">El administrador todavía no le dio permiso a tu cuenta para usar la IA.</p>`}
          <section class="tarjeta" id="clave">
            ${error ? html`<p class="aviso aviso-error" role="alert" data-error>${error}</p>` : ''}
            ${status}
          </section>
          <section class="tarjeta">
            <h2>Cómo obtener tu clave</h2>
            <ol class="pasos-meta">
              <li>Entra a <a href="https://platform.claude.com" target="_blank" rel="noopener">platform.claude.com</a> y crea tu cuenta. Es
                distinta de la suscripción a Claude (Pro o Max), que no sirve para esto.</li>
              <li>Carga saldo en la sección de facturación: sin saldo, la IA no responde.</li>
              <li>En «API Keys», crea una clave, cópiala (se muestra una sola vez) y pégala aquí.</li>
            </ol>
            <p class="ayuda">Revisamos la clave con Anthropic antes de guardarla (no tiene costo, pero no comprueba tu saldo). Queda
              guardada en el servidor y el panel no vuelve a mostrarla.</p>
          </section>
        </div>`,
    });
  };

  app.get(AI_KEY_PATH, (req, reply) => page(req, reply));

  app.post(AI_KEY_PATH, async (req, reply) => {
    const raw = field(req.body, 'clave').trim();
    if (!looksLikeApiKey(raw)) {
      return page(req, reply.code(422), 'Esa no parece una clave de la API: empieza con «sk-ant-» y no puede ser una clave de administración.');
    }
    const check = await verify(raw);
    if (check !== 'ok') return page(req, reply.code(check === 'error' ? 502 : 422), CHECK_ERROR[check]);
    keys.save(req.user!.id, raw, ctx.now());
    logPanelAction(db, { userId: req.user!.id, action: 'ia_clave_conectar', at: ctx.now() });
    return reply.redirect(`${AI_KEY_PATH}?aviso=clave_ia_conectada`, 303);
  });

  app.post(`${AI_KEY_PATH}/quitar`, (req, reply) => {
    keys.remove(req.user!.id);
    logPanelAction(db, { userId: req.user!.id, action: 'ia_clave_quitar', at: ctx.now() });
    return reply.redirect(`${AI_KEY_PATH}?aviso=clave_ia_quitada`, 303);
  });
}

/** Por qué no hay clave con qué usar la IA de esta cuenta y qué hacer, según quién mira; null si hay. */
export function missingKeyText(ctx: PanelContext, viewerId: number, owner: number | null): Html | null {
  const keys = ctx.opts.aiKeys;
  if (!keys || keys.source(owner) !== null) return null;
  const link = html`<a href="${AI_KEY_PATH}">Conectar mi clave</a>`;
  if (owner === viewerId) return html`Falta tu clave de Anthropic: la IA no responde en tus números. ${link}`;
  if (owner === null) return html`Falta la clave de la IA en el servidor (<code>ANTHROPIC_API_KEY</code> en <code>.env</code>): la IA no responde.`;
  return html`Esta cuenta no ha conectado su clave de Anthropic: la IA no responde en sus números. La conecta su dueña en «Clave de la IA».`;
}
