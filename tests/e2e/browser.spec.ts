// En riktig webbläsare mot exempel-Workern i workerd. Sajtens sida serveras av Playwright på
// samma adress som Workern (http://localhost:PORT), angriparens sida på en annan
// (http://127.0.0.1:PORT), så att webbläsaren själv avgör Origin och Sec-Fetch-Site.
import { createServer } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { unstable_startWorker } from 'wrangler';

process.env.WRANGLER_SEND_METRICS = 'false';

type Worker = Awaited<ReturnType<typeof unstable_startWorker>>;

let worker: Worker;
let port: number;
let site: string;
let attacker: string;
const siteverifyCalls: string[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(),
      );
    });
  });
}

test.beforeAll(async () => {
  port = await freePort();
  site = `http://localhost:${port}`;
  attacker = `http://127.0.0.1:${port}`;
  worker = await unstable_startWorker({
    config: 'example/wrangler.jsonc',
    bindings: {
      MODE: { type: 'plain_text', value: 'dry-run' },
      ALLOWED_ORIGINS: { type: 'plain_text', value: site },
      TURNSTILE_HOSTNAMES: { type: 'plain_text', value: 'localhost' },
      TURNSTILE_SECRET_KEY: { type: 'secret_text', value: '0x4AAAAAAAexempelHemligNyckel' },
      // Alla anrop kommer från samma dator, så gränsen per besökare höjs här. Den prövas i
      // tests/unit och tests/worker.
      RL_CLIENT: { type: 'ratelimit', namespace_id: '9001', simple: { limit: 1000, period: 60 } },
    },
    dev: {
      server: { hostname: 'localhost', port },
      inspector: false,
      persist: false,
      watch: false,
      logLevel: 'none',
      outboundService: async (request: Request) => {
        const body = await request.formData();
        const token = String(body.get('response'));
        siteverifyCalls.push(token);
        const action = token.startsWith('bestall') ? 'bestall' : 'kontakt';
        return Response.json({
          success: token !== 'neka',
          hostname: 'localhost',
          action,
          challenge_ts: new Date().toISOString(),
        });
      },
    },
  });
  await worker.ready;
});

test.afterAll(async () => {
  await worker?.dispose();
});

test.beforeEach(() => {
  siteverifyCalls.length = 0;
});

const CONTACT_FORM = (action: string, token = 'biljett-1') => `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><title>Kontakt</title></head><body>
<form method="post" action="${action}" id="f">
  <input name="name" value="Anna Andersson">
  <input name="company" value="">
  <input name="email" value="anna@example.com">
  <input name="phone" value="070-174 06 05">
  <textarea name="message">Hej!
Jag vill ha en hemsida.</textarea>
  <input name="_gotcha" value="">
  <input type="hidden" name="cf-turnstile-response" value="${token}">
  <button>Skicka</button>
</form></body></html>`;

/** Visar en sida på en adress utan att någon server behöver finnas där. */
async function serve(page: Page, url: string, html: string) {
  await page.route(url, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
      : route.fallback(),
  );
  await page.goto(url);
}

/** Skickar formuläret som en vanlig webbläsare utan JavaScript och returnerar svaret. */
async function submitNative(page: Page) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST'),
    page.click('button'),
  ]);
  return { status: response.status(), body: await response.json() };
}

test.describe('sajten själv', () => {
  test('ett vanligt formulär utan JavaScript går igenom', async ({ page }) => {
    await serve(page, `${site}/kontakt`, CONTACT_FORM('/api/kontakt'));
    const result = await submitNative(page);
    expect(result).toEqual({ status: 200, body: { ok: true, dryRun: true } });
    expect(siteverifyCalls).toEqual(['biljett-1']);
  });

  test('fetch med FormData, som sajtens skript gör, går igenom', async ({ page }) => {
    await serve(page, `${site}/kontakt`, CONTACT_FORM('/api/kontakt'));
    const result = await page.evaluate(async () => {
      const res = await fetch('/api/kontakt', {
        method: 'POST',
        body: new FormData(document.querySelector('form')!),
        headers: { accept: 'application/json' },
      });
      return { status: res.status, body: await res.json() };
    });
    expect(result).toEqual({ status: 200, body: { ok: true, dryRun: true } });
  });

  test('tårtbeställningen med datum, val, tal och kryssruta går igenom', async ({ page }) => {
    const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    await serve(
      page,
      `${site}/bestall`,
      `<!doctype html><html lang="sv"><head><title>Beställ</title></head><body>
      <form method="post" action="/api/bestall">
        <input name="name" value="Bo Berg"><input type="email" name="email" value="bo@example.com">
        <select name="cake"><option>Kladdkaka</option></select>
        <input type="number" name="servings" value="12"><input type="date" name="date" value="${date}">
        <input type="checkbox" name="gluten_free" checked><textarea name="note">🎂</textarea>
        <input type="hidden" name="cf-turnstile-response" value="bestall-1"><button>Beställ</button>
      </form></body></html>`,
    );
    expect(await submitNative(page)).toEqual({ status: 200, body: { ok: true, dryRun: true } });
  });

  test('en biljett som Turnstile nekar stoppas', async ({ page }) => {
    await serve(page, `${site}/kontakt`, CONTACT_FORM('/api/kontakt', 'neka'));
    expect(await submitNative(page)).toEqual({
      status: 403,
      body: { ok: false, error: 'turnstile' },
    });
  });
});

test.describe('felrapporten från webbläsaren', () => {
  /** Skickar en rapport som sajtens skript gör, från sidan som visas. */
  const sendReport = (page: Page) =>
    Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST'),
      page.evaluate((url) => {
        const body = new URLSearchParams({ form: '/api/kontakt', code: 'turnstile-load' });
        void fetch(url, { method: 'POST', mode: 'no-cors', keepalive: true, body });
      }, `${site}/api/formularfel`),
    ]).then(([response]) => response.status());

  test('från sajten själv tas emot', async ({ page }) => {
    await serve(page, `${site}/kontakt`, CONTACT_FORM('/api/kontakt'));
    expect(await sendReport(page)).toBe(200);
    expect(siteverifyCalls).toEqual([]);
  });

  test('från en annan sajt avvisas', async ({ page }) => {
    await serve(page, `${attacker}/ond`, CONTACT_FORM(`${site}/api/kontakt`));
    expect(await sendReport(page)).toBe(403);
  });
});

test.describe('en annan sajt (CSRF)', () => {
  test('ett formulär på en annan sajt som postar hit avvisas', async ({ page }) => {
    await serve(page, `${attacker}/ond`, CONTACT_FORM(`${site}/api/kontakt`));
    const result = await submitNative(page);
    expect(result.status).toBe(403);
    expect(siteverifyCalls).toEqual([]);
  });

  test('fetch i no-cors-läge från en annan sajt avvisas', async ({ page }) => {
    await serve(page, `${attacker}/ond`, CONTACT_FORM(`${site}/api/kontakt`));
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST'),
      page.evaluate(async (url) => {
        const body = new URLSearchParams(new FormData(document.querySelector('form')!) as never);
        await fetch(url, { method: 'POST', mode: 'no-cors', body });
      }, `${site}/api/kontakt`),
    ]);
    expect(response.status()).toBe(403);
    expect(siteverifyCalls).toEqual([]);
  });

  test('en annan sajt kan inte läsa svaret och får ingen CORS-tillåtelse', async ({ page }) => {
    await serve(page, `${attacker}/ond`, CONTACT_FORM(`${site}/api/kontakt`));
    const error = await page.evaluate(async (url) => {
      try {
        await fetch(url, {
          method: 'POST',
          body: JSON.stringify({ name: 'x' }),
          headers: { 'content-type': 'application/json' },
        });
        return 'läste svaret';
      } catch (e) {
        return (e as Error).name;
      }
    }, `${site}/api/kontakt`);
    expect(error).toBe('TypeError');
    expect(siteverifyCalls).toEqual([]);
  });

  test('en sandlådad iframe (Origin: null) avvisas', async ({ page }) => {
    const inner = CONTACT_FORM(`${site}/api/kontakt`).replaceAll('"', '&quot;');
    await serve(
      page,
      `${site}/ram`,
      `<!doctype html><html><head><title>Ram</title></head><body>
       <iframe sandbox="allow-forms allow-scripts" srcdoc="${inner}"></iframe></body></html>`,
    );
    const frame = page.frames()[1];
    await frame.waitForSelector('button');
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST'),
      frame.click('button'),
    ]);
    expect(response.status()).toBe(403);
    expect(siteverifyCalls).toEqual([]);
  });
});
