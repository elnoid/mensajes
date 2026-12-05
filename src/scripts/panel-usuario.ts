import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConnectionIdSchema, loadConfig } from '../core/config.js';
import { openDatabase } from '../db/database.js';
import { getConnection } from '../db/repos/connections.js';
import {
  createPanelUser,
  findPanelUser,
  setPanelUserPassword,
  setPanelUserAdmin,
  setPanelUserStatus,
} from '../db/repos/panel-users.js';
import { setPanelUserAiAllowed } from '../db/repos/ai-settings.js';
import { transferNumber } from '../connections/ownership.js';
import { DisplayNameSchema, hashPassword, PasswordSchema, UsernameSchema } from '../panel/passwords.js';

/**
 * Crea una cuenta del panel ya aprobada (tu primera cuenta) o cambia una clave. Las demás personas
 * piden su cuenta en /registro y tú la apruebas en el panel ("Solicitudes").
 *   npm run panel:usuario -- --usuario anto --nombre "Anto" --admin
 *   npm run panel:usuario -- --usuario leo --nombre "Leo" --numeros prueba,ventas
 *   npm run panel:usuario -- --usuario leo --numeros tienda      (le asigna un número a una cuenta que ya existe)
 *   npm run panel:usuario -- --usuario anto --clave-nueva
 * --admin: administradora (ve todas las cuentas y números y aprueba solicitudes).
 * --numeros: la cuenta queda como dueña de esos números (respeta su tope, 5 por defecto).
 * --sin-ia: la cuenta no puede usar la IA (por defecto sí; se cambia en el panel, en "Cuentas").
 *   Con una cuenta que ya existe: --sin-ia le quita el permiso y --con-ia se lo devuelve.
 * La clave se pide en la consola (no se ve al escribir). Sin consola interactiva se lee de la entrada estándar.
 */
const out = (line = ''): void => void process.stdout.write(`${line}\n`);

/** Lee una línea sin mostrarla (asteriscos). Fuera de una consola, lee la línea tal cual. */
function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stdout.write(question);
  if (!stdin.isTTY) {
    return new Promise((resolve) => {
      let buf = '';
      const onData = (chunk: Buffer): void => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl >= 0) {
          stdin.off('data', onData);
          stdin.pause();
          stdin.unshift(Buffer.from(buf.slice(nl + 1)));
          out();
          resolve(buf.slice(0, nl).replace(/\r$/, ''));
        }
      };
      stdin.on('data', onData);
      stdin.resume();
    });
  }
  return new Promise((resolve) => {
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    const onData = (chunk: Buffer): void => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          out();
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          out();
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
        } else if (ch >= ' ') {
          value += ch;
          process.stdout.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function askNewPassword(): Promise<string> {
  for (;;) {
    const first = await askHidden('Clave (mínimo 10 caracteres): ');
    const parsed = PasswordSchema.safeParse(first);
    if (!parsed.success) {
      out(`❌ ${parsed.error.issues[0]!.message}`);
      if (!process.stdin.isTTY) process.exit(1);
      continue;
    }
    const second = await askHidden('Repite la clave: ');
    if (second === first) return first;
    out('❌ Las claves no coinciden. Intenta de nuevo.');
    if (!process.stdin.isTTY) process.exit(1);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      usuario: { type: 'string' },
      nombre: { type: 'string' },
      admin: { type: 'boolean', default: false },
      numeros: { type: 'string' },
      'clave-nueva': { type: 'boolean', default: false },
      desactivar: { type: 'boolean', default: false },
      activar: { type: 'boolean', default: false },
      'sin-ia': { type: 'boolean', default: false },
      'con-ia': { type: 'boolean', default: false },
    },
  });
  if (!values.usuario) {
    out('Uso: npm run panel:usuario -- --usuario <usuario> --nombre "<Nombre>" [--admin] [--numeros a,b] [--sin-ia]');
    out('     npm run panel:usuario -- --usuario <usuario> --numeros a,b');
    out('     npm run panel:usuario -- --usuario <usuario> --clave-nueva');
    process.exit(1);
  }
  const username = UsernameSchema.parse(values.usuario);
  const config = loadConfig();
  const db = openDatabase(path.join(config.dataDir, 'app.db'));
  const existing = findPanelUser(db, username);

  if (values.desactivar || values.activar) {
    if (!existing) throw new Error(`No existe el usuario "${username}"`);
    setPanelUserStatus(db, existing.id, values.desactivar ? 'disabled' : 'active');
    out(values.desactivar ? `✅ "${username}" ya no puede entrar al panel.` : `✅ "${username}" puede entrar de nuevo.`);
    return;
  }

  if (values['clave-nueva']) {
    if (!existing) throw new Error(`No existe el usuario "${username}"`);
    setPanelUserPassword(db, existing.id, await hashPassword(await askNewPassword()));
    out(`✅ Clave de "${username}" cambiada.`);
    return;
  }

  if (values['sin-ia'] && values['con-ia']) throw new Error('usa --sin-ia o --con-ia, no los dos');
  const aiChange = values['sin-ia'] ? false : values['con-ia'] ? true : undefined;

  const connectionIds = (values.numeros ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ConnectionIdSchema.parse(s));
  const missing = connectionIds.filter((id) => !getConnection(db, id));
  if (missing.length > 0) throw new Error(`no existe el número: ${missing.join(', ')} (arráncalo una vez con npm run dev)`);
  const taken = connectionIds.filter((id) => {
    const owner = getConnection(db, id)!.owner_id;
    return owner !== null && owner !== existing?.id;
  });
  if (taken.length > 0) throw new Error(`estos números ya tienen dueña: ${taken.join(', ')} (quítaselos en el panel, en "Cuentas")`);

  const assign = (userId: number): void => {
    for (const id of connectionIds) {
      const r = transferNumber(db, config.dataDir, id, userId);
      if (!r.ok && r.reason === 'tope') throw new Error(`la cuenta llegó a su tope (${r.max} números); súbelo en el panel, en "Cuentas"`);
      if (!r.ok) throw new Error(`no se pudo asignar ${id}`);
    }
  };

  if (existing) {
    if (connectionIds.length === 0 && !values.admin && aiChange === undefined) {
      throw new Error(`El usuario "${username}" ya existe (usa --clave-nueva para cambiar su clave o --numeros para asignarle números)`);
    }
    db.transaction(() => {
      assign(existing.id);
      if (values.admin) setPanelUserAdmin(db, existing.id, true);
      if (aiChange !== undefined) setPanelUserAiAllowed(db, existing.id, aiChange);
    })();
    const changes = [
      ...(values.admin ? ['ahora es administradora'] : []),
      ...(connectionIds.length ? [`dueña de ${connectionIds.join(', ')}`] : []),
      ...(aiChange === undefined ? [] : [aiChange ? 'puede usar IA' : 'sin IA']),
    ];
    out(`✅ "${username}" actualizado: ${changes.join(', ')}.`);
    return;
  }

  const name = DisplayNameSchema.parse(values.nombre ?? username);
  const passwordHash = await hashPassword(await askNewPassword());
  db.transaction(() => {
    const user = createPanelUser(db, { username, name, passwordHash, status: 'active', admin: values.admin, at: new Date() });
    assign(user.id);
    if (aiChange === false) setPanelUserAiAllowed(db, user.id, false);
  })();
  const parts = [values.admin ? 'administradora' : 'cuenta normal'];
  if (connectionIds.length) parts.push(`dueña de ${connectionIds.join(', ')}`);
  if (aiChange === false) parts.push('sin IA');
  out(`✅ Usuario "${username}" creado (${parts.join(', ')}).`);
  if (!values.admin && connectionIds.length === 0) out('   Todavía no tiene números: asígnaselos en el panel, en "Cuentas".');
  db.close();
}

main().catch((err: unknown) => {
  process.stderr.write(`❌ ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
