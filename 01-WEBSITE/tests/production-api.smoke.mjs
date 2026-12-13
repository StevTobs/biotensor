// Smoke test: this build's account pages against the PRODUCTION License API (BT-02.01.21).
//
// Pages and assets come from the local dist/ (served inside the browser by request routing),
// every /api/license/ request goes to https://www.biotensor.tech for real. With PROD_LIVE_PAGES=1
// the pages also come from production (use after a deploy).
//
//   PROD_SMOKE=1 node tests/production-api.smoke.mjs      (run `npm run build` first)
//   PW_BROWSER_PATH=<chromium>                              optional
//
// Sample data only: addresses are @example.com and no account can be created while SMTP
// has no key (503 BT-LIC-5504). About 5 API requests in total; nothing is stored on the server.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { chromium } from 'playwright';

if (process.env.PROD_SMOKE !== '1') {
  console.log('SKIPPED: set PROD_SMOKE=1 to call the production API');
  process.exit(0);
}

const base = 'https://www.biotensor.tech';
const livePages = process.env.PROD_LIVE_PAGES === '1';
const dist = resolve(import.meta.dirname, '..', 'dist');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
  '.webmanifest': 'application/manifest+json',
};

const stamp = Date.now();
const passed = [];
const errors = [];
const apiCalls = [];
const ok = (name) => {
  passed.push(name);
  console.log(`PASS ${name}`);
};

const browser = await chromium.launch({
  executablePath: process.env.PW_BROWSER_PATH || undefined,
});
try {
  const context = await browser.newContext({ locale: 'th-TH' });
  await context.addInitScript(() =>
    localStorage.setItem('biotensor-language', 'th'),
  );
  await context.route(`${base}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/license/')) {
      apiCalls.push(`${route.request().method()} ${url.pathname}`);
      return route.continue();
    }
    if (livePages) return route.continue();
    let file = resolve(dist, '.' + decodeURIComponent(url.pathname));
    if (url.pathname.endsWith('/')) file = resolve(file, 'index.html');
    try {
      const body = await readFile(file);
      return route.fulfill({
        status: 200,
        body,
        contentType: types[extname(file)] ?? 'application/octet-stream',
      });
    } catch {
      return route.fulfill({ status: 404, body: 'not in dist' });
    }
  });

  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const text = (s) => page.locator(s).innerText();

  // 1) API is reachable through the gateway
  await page.goto(`${base}/`);
  const health = await page.evaluate(() =>
    fetch('/api/license/healthz').then((r) => r.json()),
  );
  assert.deepEqual(health, { status: 'ok' });
  ok('healthz {"status":"ok"} through the gateway (HTTPS)');

  // 2) Download Center: empty releases → "not open yet", no download links
  await page.goto(`${base}/download/`);
  await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('#downloads-closed').isVisible(), true);
  assert.equal(
    await page.locator('#release-list a, #release-list button').count(),
    0,
  );
  assert.match(await text('#downloads-closed'), /ยังไม่เปิดให้ดาวน์โหลด/);
  ok('download center: /v1/releases [] → "ยังไม่เปิดให้ดาวน์โหลด"');

  // 3) Account page signed out
  await page.goto(`${base}/account/`);
  await page.locator('#signed-out').waitFor();
  ok('account page: no session → sign-in panel');

  // 4) Register while SMTP has no key → 503 BT-LIC-5504 + Retry-After wait, button locked
  await page.goto(`${base}/account/register/`);
  await page.fill('#register-name', 'ตัวอย่าง (smoke test)');
  await page.fill('#register-email', `bt02-smoke-${stamp}@example.com`);
  await page.fill('#register-password', 'Sample-Only-12345');
  await page.fill('#register-password2', 'Sample-Only-12345');
  await page.check('#register-terms');
  await page.click('#register-form button[type=submit]');
  await page.locator('#register-message[data-tone]').waitFor();
  const reg = await text('#register-message');
  assert.match(reg, /ระบบส่งอีเมลขัดข้อง/, `register showed: ${reg}`);
  assert.match(reg, /ลองใหม่ใน \d+ (วินาที|นาที)/, 'Retry-After shown');
  assert.equal(
    await page.locator('#register-form button[type=submit]').isDisabled(),
    true,
    'button waits for Retry-After',
  );
  ok(`register: 503 BT-LIC-5504 → "${reg.trim()}" and button locked`);

  // 5) Forgot password with an unknown sample address → same neutral answer (202)
  await page.goto(`${base}/account/forgot/`);
  await page.fill('#forgot-email', `bt02-smoke-${stamp}@example.com`);
  await page.click('#forgot-form button[type=submit]');
  await page.locator('#forgot-message[data-tone]').waitFor();
  assert.equal(
    await page.getAttribute('#forgot-message', 'data-tone'),
    'success',
  );
  ok('forgot password (unknown address): neutral "check your email" (202)');

  // 6) Verify link with a malformed token → "link not valid" + send-new-link, token gone from URL
  await page.goto(`${base}/account/verify/?token=not-a-real-token`);
  await page.locator('#verify-message[data-tone=error]').waitFor();
  assert.equal(new URL(page.url()).search, '');
  const verify = await text('#verify-message');
  assert.match(verify, /ลิงก์ไม่ถูกต้อง/, `verify showed: ${verify}`);
  ok(`verify with a bad token: "${verify.trim()}", token removed from URL`);

  // The browser logs every non-2xx API answer as "Failed to load resource"; those are expected here.
  assert.deepEqual(
    errors.filter((e) => !/^Failed to load resource/.test(e)),
    [],
    'page errors',
  );
  console.log(`API calls: ${apiCalls.join(', ')}`);
  console.log(
    `PASS: ${passed.length} cases (${livePages ? 'production pages' : 'local dist pages'} + production API)`,
  );
} finally {
  await browser.close();
}
