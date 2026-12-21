/** Meta simulada para los tests de la API oficial de WhatsApp. Nunca se llama a la API real. */

export const PNID = '123456789012345';
export const AHORA = new Date('2026-12-01T15:00:00Z');

export type Call = { method: string; url: string; headers: Record<string, string>; json?: Record<string, unknown>; form?: FormData };

/** Meta simulada: registra cada llamada y responde como la Cloud API. Nunca se llama a la real. */
export function fakeMeta(opts: { status?: number; errorCode?: number } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = { method: init?.method ?? 'GET', url, headers };
    if (init?.body instanceof FormData) call.form = init.body;
    else if (typeof init?.body === 'string') call.json = JSON.parse(init.body) as Record<string, unknown>;
    calls.push(call);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (opts.status && opts.status >= 400) return json({ error: { message: 'Invalid OAuth access token', code: opts.errorCode ?? 190 } }, opts.status);
    if (url.startsWith('https://lookaside.example/')) return new Response(Buffer.from('bytes-del-comprobante'));
    if (url.includes(`/${PNID}?fields=`)) return json({ display_phone_number: '+56 9 5555 0000', verified_name: 'Costura' });
    if (url.endsWith('/subscribed_apps')) return json({ success: true });
    if (url.endsWith(`/${PNID}/media`)) return json({ id: `media-${++n}` });
    if (url.endsWith(`/${PNID}/messages`)) {
      if (call.json?.status === 'read') return json({ success: true });
      return json({ messaging_product: 'whatsapp', messages: [{ id: `wamid.${++n}` }] });
    }
    if (/\/v\d+\.\d+\/media-recibida-\d+$/.test(url)) return json({ url: 'https://lookaside.example/archivo', mime_type: 'image/jpeg' });
    return json({ error: { message: `ruta no simulada: ${url}` } }, 404);
  }) as typeof fetch;
  return { calls, fetch: fetchFn, sends: () => calls.filter((c) => c.url.endsWith('/messages') && c.json?.status !== 'read') };
}

/** Aviso del webhook como lo manda Meta. */
export function aviso(value: Record<string, unknown>, field = 'messages') {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '56955550000', phone_number_id: PNID }, ...value } }] }],
  };
}

export function mensajeDeTexto(texto: string, opts: { id?: string; from?: string; at?: Date; name?: string } = {}) {
  const from = opts.from ?? '56911111111';
  return aviso({
    contacts: [{ profile: { name: opts.name ?? 'Ana' }, wa_id: from }],
    messages: [{ from, id: opts.id ?? 'wamid.ENTRA1', timestamp: String(Math.floor((opts.at ?? AHORA).getTime() / 1000)), type: 'text', text: { body: texto } }],
  });
}

