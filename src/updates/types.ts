/** Cómo va (o cómo terminó) la última actualización; lo escribe `deploy/actualizar.sh`. */
export type UpdateRun = {
  estado: 'pedida' | 'en_curso' | 'lista' | 'revertida' | 'fallida';
  detalle: string;
  de: string;
  a: string;
  por: string;
  inicio: string | null;
  fin: string | null;
};

export type UpdateInfo = {
  /** Commit que está corriendo. */
  current: { sha: string; at: string };
  /** Último commit de la rama principal. */
  latest: { sha: string; at: string };
  /** Títulos de los cambios que faltan, del más nuevo al más antiguo. */
  changes: string[];
  /** false si la rama principal no continúa lo instalado: se arregla en el servidor. */
  canUpdate: boolean;
  /** Cambió instalar.sh: además hay que correrlo en el servidor. */
  installerChanged: boolean;
};

/** Un problema que se le explica a la persona tal cual. */
export class UpdateProblem extends Error {}

export interface Updater {
  /** Consulta GitHub y compara. */
  check(): Promise<UpdateInfo>;
  /** Última actualización, sin consultar GitHub; null si nunca hubo. */
  lastRun(): UpdateRun | null;
  /** Deja el pedido para que lo instale el servicio del servidor; `sha` debe ser lo último de la rama principal. */
  request(sha: string, by: string): Promise<{ from: string; to: string }>;
}
