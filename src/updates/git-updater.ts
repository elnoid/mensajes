import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { type UpdateInfo, UpdateProblem, type Updater, type UpdateRun } from './types.js';

const run = promisify(execFile);
/** Un poco más que el máximo de mensajes-actualizar.service (40 min, más 5 para volver atrás). */
const STALE_MS = 50 * 60_000;
/** Si el servicio está instalado, toma el pedido al instante. */
const UNTAKEN_MS = 2 * 60_000;

/**
 * Compara lo que corre con la rama principal y deja pedidos en `data/actualizacion/`. No instala nada por
 * sí mismo: lo hace `deploy/actualizar.sh` en otro servicio, que sobrevive al reinicio del bot.
 */
export class GitUpdater implements Updater {
  private readonly dir: string;
  /** Lo que corre es lo que había al arrancar, aunque después cambien los archivos. */
  private readonly running: Promise<string>;

  constructor(private readonly opts: { repoDir: string; dataDir: string; branch: string }) {
    this.dir = path.join(opts.dataDir, 'actualizacion');
    this.running = this.git('rev-parse', 'HEAD');
    this.running.catch(() => {}); // el error se ve al consultar, no al arrancar
  }

  private async git(...args: string[]): Promise<string> {
    const { stdout } = await run('git', ['-C', this.opts.repoDir, ...args], {
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10' },
    });
    return stdout.trim();
  }

  private async commit(sha: string): Promise<{ sha: string; at: string }> {
    return { sha, at: await this.git('show', '-s', '--format=%cI', sha) };
  }

  async check(): Promise<UpdateInfo> {
    const ref = `refs/remotes/origin/${this.opts.branch}`;
    const current = await this.running;
    try {
      await this.git('fetch', '-q', 'origin', `+refs/heads/${this.opts.branch}:${ref}`);
    } catch {
      throw new UpdateProblem('No se pudo consultar GitHub desde el servidor. Prueba de nuevo en un momento.');
    }
    const latest = await this.git('rev-parse', ref);
    const canUpdate = (await this.git('merge-base', current, latest).catch(() => '')) === current;
    const log = canUpdate ? await this.git('log', '--no-merges', '--format=%s', `${current}..${latest}`) : '';
    const files = canUpdate ? await this.git('diff', '--name-only', current, latest, '--', 'deploy/instalar.sh') : '';
    return {
      current: await this.commit(current),
      latest: await this.commit(latest),
      changes: log ? log.split('\n') : [],
      canUpdate,
      installerChanged: files !== '',
    };
  }

  lastRun(): UpdateRun | null {
    const request = path.join(this.dir, 'pedido');
    if (existsSync(request)) {
      const [a = '', por = ''] = readFileSync(request, 'utf8').trim().split(' ');
      const at = statSync(request).mtime;
      const lost = Date.now() - at.getTime() > UNTAKEN_MS;
      return {
        estado: lost ? 'fallida' : 'pedida',
        detalle: lost ? 'El servicio que actualiza no tomó el pedido: hay que correr deploy/instalar.sh en el servidor.' : 'Por empezar.',
        de: '',
        a,
        por,
        inicio: at.toISOString(),
        fin: null,
      };
    }
    const file = path.join(this.dir, 'estado.json');
    if (!existsSync(file)) return null;
    const last = JSON.parse(readFileSync(file, 'utf8')) as UpdateRun;
    if (last.estado === 'en_curso' && Date.now() - statSync(file).mtimeMs > STALE_MS) {
      return { ...last, estado: 'fallida', detalle: 'Se interrumpió: hay que revisar el servidor.' };
    }
    return last;
  }

  async request(sha: string, by: string): Promise<{ from: string; to: string }> {
    const info = await this.check();
    if (info.latest.sha === info.current.sha) throw new UpdateProblem('Ya está instalada la última versión.');
    if (!info.canUpdate) throw new UpdateProblem('La rama principal no continúa la versión instalada: hay que revisarlo en el servidor.');
    if (info.latest.sha !== sha) throw new UpdateProblem('Esa no es la última versión de la rama principal. Revisa los cambios de nuevo con ver_version.');
    // Sin esperas entre revisar y escribir: dos pedidos a la vez no pasan.
    const state = this.lastRun()?.estado;
    if (state === 'pedida' || state === 'en_curso') throw new UpdateProblem('Ya hay una actualización en marcha. Mira cómo va con ver_version.');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.dir, 'pedido.tmp');
    writeFileSync(tmp, `${sha} ${by}\n`, { mode: 0o600 });
    renameSync(tmp, path.join(this.dir, 'pedido'));
    return { from: info.current.sha, to: sha };
  }
}
