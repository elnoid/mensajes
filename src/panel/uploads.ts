import path from 'node:path';
import multipart, { type Multipart, type MultipartFile } from '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PanelContext } from './context.js';
import { MAX_UPLOAD_BYTES } from './flow-editor.js';
import { errorPage } from './server.js';
import { loadSession } from './session.js';

/** Archivos que suben o se ven en el panel: formularios multipart y tipo de cada archivo. */

const MEDIA_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.mp4': 'video/mp4', '.pdf': 'application/pdf',
};

/** Tipo por el contenido (los primeros bytes) y, si no se reconoce, por la extensión. */
export function mediaType(file: string, data: Buffer): string {
  const head = data.subarray(0, 12);
  const text = (from: number, to: number) => head.subarray(from, to).toString('latin1');
  if (text(0, 4) === 'OggS') return 'audio/ogg';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'audio/wav';
  if (head[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  return MEDIA_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

export type Upload = { filename: string; data: Buffer };

/** Archivos subidos en cada pedido (fuera del body, para que un campo de texto no se haga pasar por archivo). */
const uploadsByRequest = new WeakMap<FastifyRequest, Record<string, Upload>>();

export function uploadsOf(req: FastifyRequest): Record<string, Upload> {
  return uploadsByRequest.get(req) ?? {};
}

/** Las rutas de `scope` aceptan formularios con archivos, solo con sesión iniciada (se revisa antes de leerlos). */
export async function acceptUploads(scope: FastifyInstance, ctx: PanelContext): Promise<void> {
  await scope.register(multipart, {
    attachFieldsToBody: true,
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 20, fields: 3000, parts: 3100 },
  });
  scope.addHook('onRequest', async (req, reply) => {
    if (!req.isMultipart()) return;
    loadSession(ctx.db, req, ctx.opts.https ?? false, ctx.now());
    if (!req.user) return reply.code(401).send('Inicia sesión');
  });
  scope.addHook('preValidation', async (req) => {
    if (!req.isMultipart() || !req.body) return;
    const flat: Record<string, unknown> = {};
    const files: Record<string, Upload> = {};
    for (const [k, v] of Object.entries(req.body as Record<string, Multipart | Multipart[]>)) {
      for (const part of Array.isArray(v) ? v : [v]) {
        if (part.type === 'file') {
          if (part.filename) files[k] = { filename: part.filename, data: await (part as MultipartFile).toBuffer() };
        } else {
          const value = typeof part.value === 'string' ? part.value : '';
          flat[k] = k in flat ? ([] as unknown[]).concat(flat[k], value) : value;
        }
      }
    }
    req.body = flat;
    uploadsByRequest.set(req, files);
  });
  scope.setErrorHandler((err: { code?: string }, req, reply) => {
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') return errorPage(ctx, req, reply, 413, 'El archivo pesa más de 16 MB.');
    return reply.send(err);
  });
}
