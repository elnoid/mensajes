/** Lo que se usa de `web-push` (la librería no trae tipos). */
declare module 'web-push' {
  export class WebPushError extends Error {
    statusCode: number;
  }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      TTL: number;
      timeout: number;
      urgency: 'normal' | 'high';
    },
  ): Promise<{ statusCode: number }>;
}
