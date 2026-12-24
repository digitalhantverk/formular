// Exempel-Workern körd på riktigt i Cloudflares lokala körmiljö (workerd via Wrangler), med
// samma wrangler.jsonc som i produktion. Anropen till Turnstile fångas av outboundService, så
// inget lämnar datorn och testet fungerar utan nät.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unstable_startWorker } from 'wrangler';

// Ingen telemetri från Wrangler i testerna.
process.env.WRANGLER_SEND_METRICS = 'false';

const ORIGIN = 'https://exempel.pages.dev';
const URL_ = `${ORIGIN}/api/kontakt`;

type Worker = Awaited<ReturnType<typeof unstable_startWorker>>;

let siteverify: Record<string, unknown> = {};
const outbound: string[] = [];

function start(mode: string): Promise<Worker> {
  return unstable_startWorker({
    config: 'example/wrangler.jsonc',
    bindings: {
      TURNSTILE_SECRET_KEY: { type: 'secret_text', value: '0x4AAAAAAAexempelHemligNyckel' },
      MODE: { type: 'plain_text', value: mode },
    },
    dev: {
      server: { hostname: '127.0.0.1', port: 0 },
      inspector: false,
      origin: { hostname: 'exempel.pages.dev', secure: true },
      persist: false,
      watch: false,
      logLevel: 'none',
      outboundService: async (request: Request) => {
        outbound.push(request.url);
        return Response.json(siteverify);
      },
    },
  });
}

/** Ett inskick som webbläsaren gör det: multipart/form-data med gräns (boundary). */
async function submit(
  worker: Worker,
  {
    ip,
    origin = ORIGIN,
    extra = {},
  }: { ip: string; origin?: string; extra?: Record<string, string> },
) {
  const form = new FormData();
  const fields = {
    name: 'Anna Andersson',
    company: '',
    email: 'anna@example.com',
    phone: '',
    message: 'Hej! Jag vill ha en hemsida.',
    _gotcha: '',
    'cf-turnstile-response': 'biljett-123',
    ...extra,
  };
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const encoded = new Response(form);
  const response = await worker.fetch(URL_, {
    method: 'POST',
    body: await encoded.arrayBuffer(),
    headers: {
      origin,
      'content-type': encoded.headers.get('content-type') ?? '',
      'cf-connecting-ip': ip,
    },
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('exempel-Workern i workerd', () => {
  let dryRun: Worker;
  let send: Worker;

  beforeAll(async () => {
    [dryRun, send] = await Promise.all([start('dry-run'), start('send')]);
    await Promise.all([dryRun.ready, send.ready]);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([dryRun?.dispose(), send?.dispose()]);
  });

  it('godkänner ett riktigt inskick i torrläge och frågar Turnstile', async () => {
    siteverify = {
      success: true,
      hostname: 'exempel.pages.dev',
      action: 'kontakt',
      challenge_ts: new Date().toISOString(),
    };
    outbound.length = 0;
    const result = await submit(dryRun, { ip: '192.0.2.10' });
    expect(result).toEqual({ status: 200, body: { ok: true, dryRun: true } });
    expect(outbound).toEqual(['https://challenges.cloudflare.com/turnstile/v0/siteverify']);
  });

  it('tar emot tårtbeställningen på sin egen adress, med sin egen åtgärd', async () => {
    siteverify = {
      success: true,
      hostname: 'exempel.pages.dev',
      action: 'bestall',
      challenge_ts: new Date().toISOString(),
    };
    const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const body = new URLSearchParams({
      name: 'Bo Berg',
      email: 'bo@example.com',
      cake: 'Kladdkaka',
      servings: '10',
      date,
      'cf-turnstile-response': 'biljett-456',
    });
    const response = await dryRun.fetch(`${ORIGIN}/api/bestall`, {
      method: 'POST',
      body: body.toString(),
      headers: {
        origin: ORIGIN,
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '192.0.2.20',
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, dryRun: true });
  });

  it('avvisar en biljett som Turnstile nekar', async () => {
    siteverify = { success: false, 'error-codes': ['invalid-input-response'] };
    const result = await submit(dryRun, { ip: '192.0.2.11' });
    expect(result).toEqual({ status: 403, body: { ok: false, error: 'turnstile' } });
  });

  it('avvisar andra sajter utan att fråga Turnstile', async () => {
    outbound.length = 0;
    const result = await submit(dryRun, { ip: '192.0.2.12', origin: 'https://ond.example' });
    expect(result.status).toBe(403);
    expect(outbound).toEqual([]);
  });

  it('avvisar trasig punycode i e-postadressen även i workerd, vars URL-parser godtar den', async () => {
    siteverify = {
      success: true,
      hostname: 'exempel.pages.dev',
      action: 'kontakt',
      challenge_ts: new Date().toISOString(),
    };
    const result = await submit(dryRun, { ip: '192.0.2.15', extra: { email: 'anna@xn--a.se' } });
    expect(result).toEqual({ status: 400, body: { ok: false, error: 'invalid', field: 'email' } });
  });

  it('stoppar det fjärde inskicket inom en minut från samma besökare', async () => {
    siteverify = { success: false };
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await submit(dryRun, { ip: '192.0.2.13' })).status);
    expect(statuses).toEqual([403, 403, 403, 429]);
  });

  it('räknar felrapporter för sig, så att de inte stoppar ett inskick', async () => {
    siteverify = { success: false };
    const report = async () => {
      const response = await dryRun.fetch(`${ORIGIN}/api/formularfel`, {
        method: 'POST',
        body: new URLSearchParams({ form: '/api/kontakt', code: 'no-response' }).toString(),
        headers: {
          origin: ORIGIN,
          'content-type': 'application/x-www-form-urlencoded',
          'cf-connecting-ip': '192.0.2.16',
        },
      });
      return response.status;
    };
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push(await report());
    expect(statuses).toEqual([200, 200, 200, 429]);
    // Samma besökare kan fortfarande skicka formuläret (här nekas biljetten).
    expect((await submit(dryRun, { ip: '192.0.2.16' })).status).toBe(403);
  });

  it('kan inte skicka mejl alls utan mejlbindningen, inte ens i skarpt läge', async () => {
    outbound.length = 0;
    const result = await submit(send, { ip: '192.0.2.14' });
    expect(result).toEqual({ status: 503, body: { ok: false, error: 'unavailable' } });
    expect(outbound).toEqual([]);
  });
});
