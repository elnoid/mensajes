import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  clearFailedLogins,
  countAttempts,
  logPanelAction,
  pruneAttempts,
  recordAttempt,
} from '../../db/repos/panel-auth.js';
import { countPanelUsers, createPanelUser, findPanelUser, touchPanelUserLogin } from '../../db/repos/panel-users.js';
import { field, type PanelContext, query } from '../context.js';
import { html } from '../html.js';
import { DisplayNameSchema, hashPassword, MIN_PASSWORD, PasswordSchema, UsernameSchema, verifyPassword } from '../passwords.js';
import { endSession, startSession } from '../session.js';

/** Bloqueo del login: 5 fallos en 15 minutos (por IP o por usuario) bloquean 15 minutos. */
export const LOGIN_MAX_FAILS = 5;
export const LOGIN_WINDOW_MS = 15 * 60_000;
/** Solicitudes de cuenta: máximo 3 por IP cada hora y 10 pendientes en total. */
export const SIGNUP_MAX_PER_HOUR = 3;
export const SIGNUP_MAX_PENDING = 10;

const GENERIC_FAIL = 'Usuario o clave incorrectos.';

/** Solo se vuelve a rutas internas del panel (evita redirigir a otro sitio). */
function safeNext(next: string): string {
  return /^\/(?!\/)[\w\-/?=&%.]*$/.test(next) && !next.startsWith('/login') ? next : '/';
}

function loginForm(error: string | null, username: string, next: string) {
  return html`<section class="tarjeta acceso">
    <h1>Entrar</h1>
    ${error ? html`<p class="aviso aviso-error" role="alert">${error}</p>` : ''}
    <form method="post" action="/login" class="formulario">
      <input type="hidden" name="siguiente" value="${next}">
      <label>Usuario <input name="usuario" autocomplete="username" required value="${username}" autofocus></label>
      <label>Clave <input name="clave" type="password" autocomplete="current-password" required></label>
      <button class="primario">Entrar</button>
    </form>
    <p class="ayuda">¿No tienes cuenta? <a href="/registro">Pide una</a>: la dueña del panel tiene que aprobarla.</p>
  </section>`;
}

function signupForm(errors: string[], values: { nombre: string; usuario: string; nota: string }) {
  return html`<section class="tarjeta acceso">
    <h1>Pedir una cuenta</h1>
    <p class="ayuda">El panel es solo para personas de confianza. Tu cuenta quedará <strong>pendiente</strong>
      hasta que la dueña la apruebe y elija qué conexiones puedes ver.</p>
    ${errors.length ? html`<div class="aviso aviso-error" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
    <form method="post" action="/registro" class="formulario">
      <label>Tu nombre <input name="nombre" required maxlength="80" value="${values.nombre}" autocomplete="name"></label>
      <label>Usuario <input name="usuario" required maxlength="32" value="${values.usuario}" autocomplete="username"
        pattern="[a-zA-Z0-9._\\-]{3,32}"><small>3 a 32 letras, números, punto o guion.</small></label>
      <label>Clave <input name="clave" type="password" required minlength="${MIN_PASSWORD}" autocomplete="new-password">
        <small>Mínimo ${MIN_PASSWORD} caracteres.</small></label>
      <label>Repite la clave <input name="clave2" type="password" required minlength="${MIN_PASSWORD}" autocomplete="new-password"></label>
      <label>¿Quién eres? (opcional) <textarea name="nota" maxlength="300" rows="2"
        placeholder="Para que sepa que eres tú">${values.nota}</textarea></label>
      <button class="primario">Enviar solicitud</button>
    </form>
    <p class="ayuda"><a href="/login">Volver a entrar</a></p>
  </section>`;
}

export function authRoutes(app: FastifyInstance, ctx: PanelContext): void {
  const { db } = ctx;
  const https = ctx.opts.https ?? false;

  app.get('/login', (req, reply) => {
    if (req.user) return reply.redirect('/', 303);
    return ctx.render(req, reply, { title: 'Entrar', body: loginForm(null, '', query(req, 'siguiente')) });
  });

  app.post('/login', async (req: FastifyRequest, reply: FastifyReply) => {
    const now = ctx.now();
    const rawUser = field(req.body, 'usuario').trim().toLowerCase().slice(0, 64);
    const password = field(req.body, 'clave').slice(0, 1000);
    const next = safeNext(field(req.body, 'siguiente'));
    const fail = (msg: string, code = 401) => {
      reply.code(code);
      return ctx.render(req, reply, { title: 'Entrar', notice: null, body: loginForm(msg, rawUser, next) });
    };

    pruneAttempts(db, new Date(now.getTime() - 24 * 3_600_000));
    const since = new Date(now.getTime() - LOGIN_WINDOW_MS);
    if (countAttempts(db, 'login_failed', since, { ip: req.ip, username: rawUser }) >= LOGIN_MAX_FAILS) {
      return fail('Demasiados intentos fallidos. Espera 15 minutos e intenta de nuevo.', 429);
    }
    const user = rawUser ? findPanelUser(db, rawUser) : undefined;
    const ok = await verifyPassword(user?.password_hash ?? null, password);
    if (!user || !ok) {
      recordAttempt(db, 'login_failed', req.ip, rawUser || null, now);
      return fail(GENERIC_FAIL);
    }
    if (user.status === 'pending') return fail('Tu cuenta todavía espera aprobación.', 403);
    if (user.status !== 'active') return fail('Esta cuenta está desactivada.', 403);
    clearFailedLogins(db, user.username);
    touchPanelUserLogin(db, user.id, now);
    startSession(db, reply, user.id, https, now);
    logPanelAction(db, { userId: user.id, action: 'login', detail: { ip: req.ip }, at: now });
    return reply.redirect(next, 303);
  });

  app.post('/logout', (req, reply) => {
    endSession(db, req, reply, https);
    return reply.redirect('/login?aviso=salida', 303);
  });

  app.get('/registro', (req, reply) => {
    if (req.user) return reply.redirect('/', 303);
    return ctx.render(req, reply, { title: 'Pedir cuenta', body: signupForm([], { nombre: '', usuario: '', nota: '' }) });
  });

  app.post('/registro', async (req, reply) => {
    const now = ctx.now();
    const values = {
      nombre: field(req.body, 'nombre').slice(0, 80),
      usuario: field(req.body, 'usuario').slice(0, 64),
      nota: field(req.body, 'nota').trim().slice(0, 300),
    };
    const show = (errors: string[], code = 400) => {
      reply.code(code);
      return ctx.render(req, reply, { title: 'Pedir cuenta', notice: null, body: signupForm(errors, values) });
    };
    if (countAttempts(db, 'signup', new Date(now.getTime() - 3_600_000), { ip: req.ip }) >= SIGNUP_MAX_PER_HOUR) {
      return show(['Se enviaron demasiadas solicitudes desde esta conexión. Intenta en una hora.'], 429);
    }
    if (countPanelUsers(db, 'pending') >= SIGNUP_MAX_PENDING) {
      return show(['Ahora no se reciben solicitudes. Avísale directamente a la dueña del panel.'], 429);
    }
    const errors: string[] = [];
    const name = DisplayNameSchema.safeParse(values.nombre);
    const username = UsernameSchema.safeParse(values.usuario);
    const password = PasswordSchema.safeParse(field(req.body, 'clave'));
    if (!name.success) errors.push(name.error.issues[0]!.message);
    if (!username.success) errors.push(username.error.issues[0]!.message);
    if (!password.success) errors.push(password.error.issues[0]!.message);
    else if (field(req.body, 'clave2') !== password.data) errors.push('las claves no coinciden');
    if (username.success && findPanelUser(db, username.data)) errors.push('ese usuario no está disponible: elige otro');
    if (errors.length > 0 || !name.success || !username.success || !password.success) return show(errors);

    recordAttempt(db, 'signup', req.ip, username.data, now);
    const user = createPanelUser(db, {
      username: username.data,
      name: name.data,
      passwordHash: await hashPassword(password.data),
      status: 'pending',
      requestNote: values.nota || null,
      at: now,
    });
    logPanelAction(db, { userId: user.id, action: 'solicitud_cuenta', detail: { ip: req.ip }, at: now });
    return reply.redirect('/login?aviso=solicitud', 303);
  });
}
