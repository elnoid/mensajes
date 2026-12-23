import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitUpdater } from '../../src/updates/git-updater.js';

/** deploy/actualizar.sh de verdad sobre repositorios de git temporales; npm, systemctl y curl son simulados. */
let home: string;
let origen: string;
let dir: string;
const file = (...p: string[]) => path.join(dir, ...p);
const read = (...p: string[]) => readFileSync(file(...p), 'utf8').trim();
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
const dbVersion = (set?: number) => {
  const db = new Database(file('data', 'app.db'));
  if (set) db.pragma(`user_version = ${set}`);
  const v = db.pragma('user_version', { simple: true });
  db.close();
  return v;
};

/** Publica una versión en la rama principal. Su nombre dice cómo se porta (ver los simulados). */
function publicar(version: string): string {
  writeFileSync(path.join(origen, 'VERSION'), version);
  git(origen, 'add', '-A');
  git(origen, 'commit', '-q', '-m', `Versión ${version}`);
  return git(origen, 'rev-parse', 'HEAD');
}

const STUBS = {
  npm: `if [ "$1" = ci ]; then ln -s "${realpathSync('node_modules')}" node_modules
else grep -q no-compila VERSION && exit 1; mkdir dist; cp VERSION dist/version; fi`,
  sudo: `shift; exec "$@"`,
  systemctl: `cd "$HOME/mensajes"
case "$1" in
  stop) rm -f "$HOME/corriendo";;
  start) cp dist/version "$HOME/corriendo"
    if grep -q migra "$HOME/corriendo"; then node --input-type=commonjs -e 'new (require("better-sqlite3"))("data/app.db").pragma("user_version = 6")'; fi;;
  show) echo 42;;
esac`,
  curl: `[ -f "$HOME/corriendo" ] && ! grep -q cae "$HOME/corriendo"`,
};

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'actualizar-'));
  origen = path.join(home, 'origen');
  dir = path.join(home, 'mensajes');
  mkdirSync(path.join(origen, 'deploy'), { recursive: true });
  git(origen, 'init', '-q', '-b', 'principal');
  cpSync('deploy/actualizar.sh', path.join(origen, 'deploy', 'actualizar.sh'));
  writeFileSync(path.join(origen, '.gitignore'), 'node_modules\ndist/\ndata/\n');
  publicar('v1');
  git(home, 'clone', '-q', '-b', 'principal', origen, dir);
  mkdirSync(path.join(home, 'bin'));
  for (const [name, body] of Object.entries(STUBS)) writeFileSync(path.join(home, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  mkdirSync(file('data'));
  dbVersion(5);
  execFileSync('bash', ['-c', 'npm ci && npm run build && systemctl start mensajes'], { cwd: dir, env: env() });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const env = () => ({ ...process.env, HOME: home, PATH: `${home}/bin:${process.env.PATH}` });
const correr = () =>
  spawnSync('bash', [file('deploy', 'actualizar.sh')], { env: { ...env(), RAMA: 'principal', DIR: dir, INTENTOS: '1', ESTABLE: '0' }, encoding: 'utf8' });
const updater = () => new GitUpdater({ repoDir: dir, dataDir: file('data'), branch: 'principal' });
const corriendo = () => readFileSync(path.join(home, 'corriendo'), 'utf8');

async function pedir(version: string) {
  const sha = publicar(version);
  const u = updater();
  await u.request(sha, 'anto');
  expect(u.lastRun()).toMatchObject({ estado: 'pedida', a: sha });
  await expect(u.request(sha, 'anto')).rejects.toThrow('Ya hay una actualización');
  const r = correr();
  expect(existsSync(file('data', 'actualizacion', 'pedido')), r.stderr).toBe(false);
  return { sha, u, r };
}

const sigueLaAnterior = () => {
  expect(corriendo()).toBe('v1');
  expect(read('VERSION')).toBe('v1');
  expect(read('dist', 'version')).toBe('v1');
  expect(existsSync(file('node_modules', 'better-sqlite3'))).toBe(true);
  expect(git(dir, 'status', '--porcelain')).toBe('');
  expect(dbVersion()).toBe(5);
  expect(existsSync(path.join(home, 'mensajes-actualizacion'))).toBe(false);
};

describe('actualizar.sh', () => {
  it('instala lo último de la rama principal y deja respaldo de la base', async () => {
    const antes = updater();
    const { sha, u, r } = await pedir('v2-migra');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(u.lastRun()).toMatchObject({ estado: 'lista', a: sha, por: 'anto' });
    expect(corriendo()).toBe('v2-migra');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(dbVersion()).toBe(6);
    const [copia] = readdirSync(file('data', 'respaldos'));
    expect(existsSync(file('data', 'respaldos', copia!, 'app.db'))).toBe(true);
    expect(existsSync(path.join(home, 'mensajes-actualizacion'))).toBe(false);
    // El proceso que ya corría sigue diciendo su versión; el nuevo está al día.
    expect((await antes.check()).changes).toEqual(['Versión v2-migra']);
    await expect(updater().request(sha, 'anto')).rejects.toThrow('Ya está instalada');
  });

  it('si no compila, no toca nada', async () => {
    const { u, r } = await pedir('no-compila');
    expect(r.status).toBe(1);
    expect(u.lastRun()).toMatchObject({ estado: 'fallida', detalle: 'La versión nueva no compila. Sigue corriendo la versión anterior.' });
    sigueLaAnterior();
  });

  it('si no levanta, vuelve a la versión anterior y a la base de antes', async () => {
    const { u, r } = await pedir('cae-y-migra');
    expect(r.status).toBe(1);
    expect(u.lastRun(), r.stdout + r.stderr).toMatchObject({ estado: 'revertida' });
    sigueLaAnterior();
  });

  it('no instala nada que no esté en la rama principal, aunque aparezca en el pedido', () => {
    git(origen, 'checkout', '-q', '-b', 'otra');
    const sha = publicar('v-otra');
    git(dir, 'fetch', '-q', 'origin', 'otra');
    mkdirSync(file('data', 'actualizacion'));
    for (const pedido of [`${sha} anto`, 'otra anto', '$(touch x) anto']) {
      writeFileSync(file('data', 'actualizacion', 'pedido'), pedido);
      expect(correr().status).toBe(1);
      sigueLaAnterior();
    }
  });

  it('si la rama principal se reescribió, lo dice y no actualiza', async () => {
    const u = updater();
    await u.check();
    git(origen, 'checkout', '-q', '--orphan', 'nueva');
    const sha = publicar('v9');
    git(origen, 'branch', '-f', 'principal', 'nueva');
    expect(await u.check()).toMatchObject({ canUpdate: false });
    await expect(u.request(sha, 'anto')).rejects.toThrow('no continúa');
  });
});
