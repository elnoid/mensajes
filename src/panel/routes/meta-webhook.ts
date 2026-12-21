import type { FastifyInstance } from 'fastify';
import type { Logger } from '../../core/logger.js';
import { type CloudWebhookHub, validSignature } from '../../whatsapp/cloud/webhook.js';

export const META_WEBHOOK_PATH = '/meta/webhook';

export type MetaWebhookOptions = {
  hub: CloudWebhookHub;
  /** App Secret de la app de Meta: sin él no se acepta ningún aviso (no se puede revisar la firma). */
  appSecret: string | null;
  /** Texto que Meta repite al configurar el webhook. */
  verifyToken: string | null;
};

/**
 * Webhook de la API oficial de WhatsApp. Es público (Meta no tiene sesión ni CSRF), así que cada
 * POST se acepta solo con la firma X-Hub-Signature-256 correcta, calculada sobre el cuerpo crudo.
 */
export async function metaWebhookRoutes(app: FastifyInstance, log: Logger, opts: MetaWebhookOptions): Promise<void> {
  await app.register(async (sub) => {
    // Solo aquí: el JSON llega como bytes, para revisar la firma sobre el cuerpo exacto.
    sub.removeContentTypeParser('application/json');
    sub.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    // Meta lo llama una vez al guardar la URL del webhook: hay que devolver hub.challenge.
    sub.get(META_WEBHOOK_PATH, async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      if (q['hub.mode'] === 'subscribe' && opts.verifyToken && q['hub.verify_token'] === opts.verifyToken && q['hub.challenge']) {
        log.info('webhook de Meta verificado');
        return reply.type('text/plain; charset=utf-8').send(q['hub.challenge']);
      }
      log.warn('verificación del webhook de Meta rechazada (¿META_VERIFY_TOKEN distinto?)');
      return reply.code(403).type('text/plain; charset=utf-8').send('Token de verificación incorrecto');
    });

    sub.post(META_WEBHOOK_PATH, async (req, reply) => {
      const raw = req.body;
      if (!opts.appSecret) {
        log.error('llegó un aviso de Meta pero falta META_APP_SECRET en .env: se rechaza');
        return reply.code(503).type('text/plain; charset=utf-8').send('Falta configurar el App Secret');
      }
      const signature = req.headers['x-hub-signature-256'];
      if (!Buffer.isBuffer(raw) || !validSignature(raw, typeof signature === 'string' ? signature : undefined, opts.appSecret)) {
        log.warn('aviso de Meta con firma inválida: se rechaza');
        return reply.code(401).type('text/plain; charset=utf-8').send('Firma inválida');
      }
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reply.code(400).type('text/plain; charset=utf-8').send('JSON inválido');
      }
      // Se responde al tiro (Meta reintenta si tarda); el bot procesa después. Los repetidos se
      // descartan por el id del mensaje.
      setImmediate(() => {
        opts.hub
          .dispatch(body)
          .then((r) => {
            if (r.unknownNumbers.length) log.warn({ phone_number_id: r.unknownNumbers }, 'aviso de Meta para un número que no está encendido aquí');
            if (r.invalid) log.warn({ invalidos: r.invalid }, 'aviso de Meta con un formato desconocido');
          })
          .catch((err: unknown) => log.error({ err }, 'error procesando un aviso de Meta'));
      });
      return reply.code(200).type('text/plain; charset=utf-8').send('ok');
    });
  });
}
