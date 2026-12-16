// End-to-end test of the account pages against a REAL License Server behind the gateway (BT-03.01.50–51).
// Runs only against the local test stack (02-LICENSE-MANAGER/deployment/gateway-localtest/), never production.
//
//   E2E_BASE=https://www.biotensor.tech            site origin as the browser sees it
//   E2E_RESOLVE="www.biotensor.tech:443 127.0.0.1:28443"   Chromium host-resolver MAP rule (local gateway)
//   MAILPIT_API=http://127.0.0.1:18025/api/v1      Mailpit API (verification / reset emails)
//   E2E_DB_EXEC="docker exec -i <db container> psql -U bt_license -d bt_license"   optional: expired-link case
//   E2E_COMPOSE="bash <compose wrapper>"           optional: SMTP down / License Server down cases
//   PW_BROWSER_PATH=<chromium>                      optional
//
// Without E2E_BASE the test is SKIPPED. All accounts are sample data (…@example.com).
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const base = process.env.E2E_BASE;
if (!base) {
  console.log(
    'SKIPPED: set E2E_BASE (see header) to run against a local License Server',
  );
  process.exit(0);
}
if (/biotensor\.tech/.test(base) && !process.env.E2E_RESOLVE) {
  console.error(
    'Refusing to run against the public site: set E2E_RESOLVE to a local gateway',
  );
  process.exit(1);
}
const mailApi = process.env.MAILPIT_API || 'http://127.0.0.1:18025/api/v1';
const dbExec = process.env.E2E_DB_EXEC;
const compose = process.env.E2E_COMPOSE;
const evidence = resolve('docs/evidence/BT-02.01-account');
await mkdir(evidence, { recursive: true });

const results = {
  date: new Date().toISOString(),
  base,
  cases: [],
  skipped: [],
  errors: [],
};
const stamp = Date.now();
const email = `e2e-${stamp}@example.com`;
const password = `Sample-pass-${stamp}`;
const newPassword = `Sample-new-${stamp}`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function mailTo(address, subjectHint, after = 0) {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(
      `${mailApi}/search?query=${encodeURIComponent(`to:"${address}"`)}`,
    );
    const found = (await res.json()).messages ?? [];
    const fresh = found.filter(
      (m) =>
        Date.parse(m.Created) >= after &&
        (!subjectHint || m.Subject.toLowerCase().includes(subjectHint)),
    );
    if (fresh.length) {
      const msg = await (
        await fetch(`${mailApi}/message/${fresh[0].ID}`)
      ).json();
      return msg.Text.match(/https:\/\/\S+/)[0];
    }
    await sleep(250);
  }
  throw new Error(`no email for ${address}`);
}
function sql(statement) {
  execSync(dbExec, { input: statement, stdio: ['pipe', 'ignore', 'inherit'] });
}
function service(action, name) {
  execSync(`${compose} ${action} ${name}`, { stdio: 'ignore' });
}
// API calls go through the page (fetch), not Playwright's request API: only the browser uses
// E2E_RESOLVE, so the test can never reach the public server by mistake.
async function call(page, method, path, body, csrf = false) {
  return page.evaluate(
    async ({ method, path, body, csrf }) => {
      const headers = {};
      if (body) headers['Content-Type'] = 'application/json';
      if (csrf) headers['X-CSRF-Token'] = sessionStorage.getItem('bt_csrf');
      try {
        const r = await fetch('/api/license' + path, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await r.json().catch(() => ({}));
        return { status: r.status, code: data.code };
      } catch {
        return { status: 0 };
      }
    },
    { method, path, body, csrf },
  );
}
async function waitReady(page) {
  for (let i = 0; i < 60; i++) {
    if ((await call(page, 'GET', '/readyz')).status === 200) return;
    await sleep(1000);
  }
  throw new Error('License Server did not come back');
}
const ok = (name) => {
  results.cases.push(name);
  console.log(`PASS ${name}`);
};
const text = (page, selector) => page.locator(selector).innerText();

let browser;
try {
  // Local test DB only: start from empty rate-limit counters so repeated runs (10 sign-ups/hour/IP) pass.
  if (dbExec) sql('DELETE FROM rate_limits;');
  browser = await chromium.launch({
    executablePath: process.env.PW_BROWSER_PATH || undefined,
    args: process.env.E2E_RESOLVE
      ? [`--host-resolver-rules=MAP ${process.env.E2E_RESOLVE}`]
      : [],
  });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => results.errors.push(error.message));
  // Requests to the API in flight, to check double-submit protection.
  const apiPosts = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET' && req.url().includes('/api/license/'))
      apiPosts.push(`${req.method()} ${new URL(req.url()).pathname}`);
  });

  // ---- sign up (Thai UI), duplicate sign up gives the same answer
  await page.goto(`${base}/account/register/`);
  await page.evaluate(() => localStorage.setItem('biotensor-language', 'th'));
  await page.reload();
  const fillRegister = async (address) => {
    await page.fill('#register-name', 'Sample E2E User');
    await page.fill('#register-organization', 'Sample Org (ตัวอย่าง)');
    await page.fill('#register-email', address);
    await page.fill('#register-password', password);
    await page.fill('#register-password2', password);
    await page.check('#register-terms');
  };
  await fillRegister(email);
  // Slow the request down and click twice: only one request may leave the page.
  await page.route('**/api/license/v1/accounts', async (route) => {
    await sleep(800);
    await route.continue();
  });
  const before = apiPosts.length;
  await page.click('#register-form button[type=submit]');
  await page
    .click('#register-form button[type=submit]', { force: true, timeout: 2000 })
    .catch(() => undefined);
  await page.locator('#register-message[data-tone=success]').waitFor();
  await page.unroute('**/api/license/v1/accounts');
  assert.equal(
    apiPosts.slice(before).filter((p) => p.endsWith('/v1/accounts')).length,
    1,
    'double submit',
  );
  const firstAnswer = await text(page, '#register-message');
  assert.match(firstAnswer, /โปรดตรวจอีเมล/);
  await page.screenshot({
    path: resolve(evidence, 'register-sent-th.png'),
    fullPage: true,
  });
  ok('sign up: 202 shows "check your email"; double click sends one request');

  await page.reload();
  await fillRegister(email);
  await page.click('#register-form button[type=submit]');
  await page.locator('#register-message[data-tone=success]').waitFor();
  assert.equal(
    await text(page, '#register-message'),
    firstAnswer,
    'duplicate sign-up must look the same',
  );
  assert.doesNotMatch(
    await text(page, '#register-message'),
    /มีบัญชี|already/i,
  );
  ok('duplicate sign up: same message, no account disclosure');

  // ---- sign in before verifying
  await page.goto(`${base}/account/login/`);
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.click('#login-form button[type=submit]');
  await page.locator('#login-message[data-tone=error]').waitFor();
  assert.match(await text(page, '#login-message'), /ยืนยันอีเมลก่อน/);
  ok('sign in before verification: "verify your email first" (BT-LIC-1403)');

  // ---- verify with the real link from Mailpit
  const verifyLink = await mailTo(email, '');
  assert.match(
    verifyLink,
    /^https:\/\/www\.biotensor\.tech\/account\/verify\/\?token=/,
  );
  await page.goto(verifyLink);
  await page.locator('#verify-message[data-tone=success]').waitFor();
  assert.equal(
    new URL(page.url()).search,
    '',
    'token removed from the address bar',
  );
  assert.equal(
    await page.locator('meta[name=referrer][content=no-referrer]').count(),
    1,
  );
  assert.match(await text(page, '#verify-message'), /ยืนยันอีเมลเรียบร้อยแล้ว/);
  await page.screenshot({
    path: resolve(evidence, 'verify-ok-th.png'),
    fullPage: true,
  });
  ok('verify: real email link works, token removed from URL, no-referrer');

  await page.goto(verifyLink);
  await page.locator('#verify-message[data-tone=success]').waitFor();
  assert.match(
    await text(page, '#verify-message'),
    /ยืนยันอีเมลแล้ว เข้าสู่ระบบได้เลย/,
  );
  ok('verify link used twice: "already verified, sign in" (BT-LIC-0403)');

  await page.goto(`${base}/account/verify/?token=${'x'.repeat(43)}`);
  await page.locator('#verify-message[data-tone=error]').waitFor();
  assert.match(await text(page, '#verify-message'), /ลิงก์ไม่ถูกต้อง/);
  assert.equal(
    await page.locator('#verify-actions a[href="/account/register/"]').count(),
    1,
    'send new link',
  );
  ok(
    'verify with a wrong token: "link not valid" + send-new-link (BT-LIC-0401)',
  );

  if (dbExec) {
    const other = `e2e-exp-${stamp}@example.com`;
    await call(page, 'POST', '/v1/accounts', {
      email: other,
      password,
      name: 'Sample Expired Link',
      accept_terms_version: 'sample',
    });
    const expiredLink = await mailTo(other, '');
    sql(
      `UPDATE one_time_tokens SET expires_at = now() - interval '1 hour' WHERE user_id = (SELECT id FROM users WHERE email = '${other}');`,
    );
    await page.goto(expiredLink);
    await page.locator('#verify-message[data-tone=error]').waitFor();
    assert.match(await text(page, '#verify-message'), /หมดอายุ/);
    assert.equal(
      await page
        .locator('#verify-actions a', { hasText: 'ส่งลิงก์ใหม่' })
        .count(),
      1,
    );
    await page.screenshot({
      path: resolve(evidence, 'verify-expired-th.png'),
      fullPage: true,
    });
    ok(
      'verify with an expired link: "link expired" + send-new-link (BT-LIC-0402)',
    );
  } else
    results.skipped.push('expired verification link (E2E_DB_EXEC not set)');

  // ---- sign in: wrong password, then right
  await page.goto(`${base}/account/login/`);
  await page.fill('#login-email', email);
  await page.fill('#login-password', 'wrong-password-123');
  await page.click('#login-form button[type=submit]');
  await page.locator('#login-message[data-tone=error]').waitFor();
  assert.match(
    await text(page, '#login-message'),
    /อีเมลหรือรหัสผ่านไม่ถูกต้อง/,
  );
  ok('wrong password: "email or password incorrect" (BT-LIC-1402)');

  await page.fill('#login-password', password);
  await page.click('#login-form button[type=submit]');
  await page.waitForURL(`${base}/account/`);
  await page.locator('#signed-in').waitFor();
  assert.equal(await text(page, '#profile-email'), email);
  assert.match(await text(page, '#profile-verified'), /ยืนยันแล้ว/);
  const cookies = await context.cookies(`${base}/api/license/v1/me`);
  const session = cookies.find((c) => c.name === 'bt_session');
  assert.ok(
    session?.httpOnly && session.secure && session.sameSite === 'Strict',
    'HttpOnly Secure Strict cookie',
  );
  assert.equal(
    await page.evaluate(() => document.cookie.includes('bt_session')),
    false,
  );
  assert.equal(
    await page.evaluate(() =>
      Object.keys(localStorage).some((k) => /csrf|session|token/i.test(k)),
    ),
    false,
    'nothing in localStorage',
  );
  assert.ok(
    await page.evaluate(() => sessionStorage.getItem('bt_csrf')),
    'csrf in sessionStorage',
  );
  await page.locator('#license-empty').waitFor();
  await page.screenshot({
    path: resolve(evidence, 'account-empty-th.png'),
    fullPage: true,
  });
  ok(
    'sign in: account page, HttpOnly cookie hidden from scripts, CSRF only in sessionStorage',
  );

  // ---- CSRF: missing header is refused; a stale token is refreshed and retried once
  assert.deepEqual(await call(page, 'POST', '/v1/trials'), {
    status: 403,
    code: 'BT-LIC-1405',
  });
  await page.evaluate(() =>
    sessionStorage.setItem('bt_csrf', 'stale-token-sample'),
  );
  const trialCalls = [];
  const onTrial = (res) =>
    res.url().endsWith('/v1/trials') && trialCalls.push(res.status());
  page.on('response', onTrial);
  await page.click('#start-trial');
  await page.locator('#trial-message[data-tone=success]').waitFor();
  page.off('response', onTrial);
  assert.deepEqual(
    trialCalls,
    [403, 201],
    'stale CSRF: refresh token, retry once',
  );
  await page.locator('.license-item').first().waitFor();
  assert.match(await text(page, '#license-list'), /Vision Forge Lite/);
  assert.equal(
    await page.locator('.license-status').first().getAttribute('data-status'),
    'not_started',
  );
  assert.equal(await page.locator('#trial-actions').isVisible(), false);
  await page.screenshot({
    path: resolve(evidence, 'account-trial-th.png'),
    fullPage: true,
  });
  ok(
    'CSRF missing → 403 BT-LIC-1405; stale CSRF → refreshed and retried once; Lite trial created (not_started)',
  );

  const again = await page.evaluate(async () => {
    const r = await fetch('/api/license/v1/trials', {
      method: 'POST',
      headers: { 'X-CSRF-Token': sessionStorage.getItem('bt_csrf') },
    });
    return { status: r.status, code: (await r.json()).code };
  });
  assert.deepEqual(again, { status: 409, code: 'BT-LIC-4403' });
  ok(
    'second trial: 409 BT-LIC-4403 (button hidden once a Lite license exists)',
  );

  // ---- downloads: no release yet
  await page.goto(`${base}/download/`);
  await page.locator('#downloads-closed').waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('#downloads-open').isVisible(), false);
  assert.equal(await page.locator('#release-list li').count(), 0);
  assert.equal(await page.locator('#downloads-message').isVisible(), false);
  const dl = await page.evaluate(async () => {
    const r = await fetch('/api/license/v1/downloads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': sessionStorage.getItem('bt_csrf'),
      },
      body: JSON.stringify({ product: 'vision-forge', version: '1.0.0' }),
    });
    return { status: r.status, code: (await r.json()).code };
  });
  assert.deepEqual(dl, { status: 404, code: 'BT-LIC-4404' });
  await page.screenshot({
    path: resolve(evidence, 'download-closed-th.png'),
    fullPage: true,
  });
  ok(
    'download center: empty releases → "not open yet", no links; POST /downloads → 404 BT-LIC-4404',
  );

  // ---- release list rendering and download errors (API answers simulated in the browser only)
  await page.route('**/api/license/v1/releases', (route) =>
    route.fulfill({
      json: {
        releases: [
          {
            product: 'vision-forge',
            version: '0.0.0-sample',
            platforms: ['windows-x64'],
          },
        ],
      },
    }),
  );
  await page.route('**/api/license/v1/downloads', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/problem+json',
      json: { code: 'BT-LIC-1403', status: 403, title: 'x' },
    }),
  );
  await page.reload();
  await page.locator('#release-list li').waitFor();
  await page.click('#release-list button');
  await page.locator('#downloads-message[data-tone=error]').waitFor();
  assert.match(
    await text(page, '#downloads-message'),
    /ยืนยันอีเมลก่อนดาวน์โหลด/,
  );
  await page.unroute('**/api/license/v1/downloads');
  await page.route('**/api/license/v1/downloads', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/problem+json',
      json: { code: 'BT-LIC-1401', status: 401, title: 'x' },
    }),
  );
  await page.click('#release-list button');
  await page
    .locator('#downloads-actions a[href="/account/login/?next=/download/"]')
    .waitFor();
  await page.unroute('**/api/license/v1/downloads');
  await page.unroute('**/api/license/v1/releases');
  ok(
    'download with a (simulated) release: not verified → "verify first"; signed out → sign-in link',
  );

  // ---- one button per installer: Windows and Mac (simulated release with two files)
  await page.route('**/api/license/v1/releases', (route) =>
    route.fulfill({
      json: {
        releases: [
          {
            product: 'vision-forge',
            version: '0.0.0-sample',
            platforms: ['macos-arm64', 'windows-x64'],
            files: [
              {
                platform: 'windows-x64',
                name: 'Sample.exe',
                size: 2097152,
                sha256: 'a'.repeat(64),
              },
              {
                platform: 'macos-arm64',
                name: 'Sample.dmg',
                size: 3145728,
                sha256: 'b'.repeat(64),
              },
            ],
          },
        ],
      },
    }),
  );
  const asked = [];
  await page.route('**/api/license/v1/downloads', (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({
      status: 403,
      contentType: 'application/problem+json',
      json: { code: 'BT-LIC-1403', status: 403, title: 'x' },
    });
  });
  await page.reload();
  await page
    .locator('#release-list button[data-platform="macos-arm64"]')
    .waitFor();
  assert.equal(await page.locator('#release-list button').count(), 2);
  assert.match(await text(page, '#release-list'), /macOS \(Apple silicon\)/);
  assert.match(await text(page, '#release-list'), /Open Anyway/);
  await page.click('#release-list button[data-platform="macos-arm64"]');
  await page.locator('#downloads-message[data-tone=error]').waitFor();
  await page.click('#release-list button[data-platform="windows-x64"]');
  await page.waitForFunction(() => true);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(
    asked.map((b) => b.platform),
    ['macos-arm64', 'windows-x64'],
  );
  await page.screenshot({
    path: resolve(evidence, 'download-two-platforms-th.png'),
    fullPage: true,
  });
  await page.unroute('**/api/license/v1/downloads');
  await page.unroute('**/api/license/v1/releases');
  ok(
    'download center: a Windows and a Mac button; each asks for its own platform',
  );

  // ---- sign out
  await page.goto(`${base}/account/`);
  await page.locator('#signed-in').waitFor();
  await page.click('#sign-out');
  await page.waitForURL(/\/account\/login\/\?signed_out=1$/);
  assert.match(await text(page, '#login-message'), /ออกจากระบบแล้ว/);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('bt_csrf')),
    null,
  );
  await page.goto(`${base}/account/`);
  await page.locator('#signed-out').waitFor();
  ok('sign out: 204, CSRF cleared, account page asks to sign in');

  // ---- forgot / reset password with the real email link
  const resetAfter = Date.now() - 1000;
  await page.goto(`${base}/account/forgot/`);
  await page.fill('#forgot-email', email);
  await page.click('#forgot-form button[type=submit]');
  await page.locator('#forgot-message[data-tone=success]').waitFor();
  const resetLink = await mailTo(email, '', resetAfter);
  assert.match(
    resetLink,
    /^https:\/\/www\.biotensor\.tech\/account\/reset\/\?token=/,
  );
  await page.goto(resetLink);
  assert.equal(new URL(page.url()).search, '', 'reset token removed from URL');
  await page.fill('#reset-password', newPassword);
  await page.fill('#reset-password2', newPassword);
  await page.click('#reset-form button[type=submit]');
  await page.waitForURL(/\/account\/login\/\?reset=1$/);
  await page.fill('#login-email', email);
  await page.fill('#login-password', newPassword);
  await page.click('#login-form button[type=submit]');
  await page.waitForURL(`${base}/account/`);
  ok('forgot password: real reset link, new password works');

  await page.goto(resetLink);
  await page.fill('#reset-password', newPassword);
  await page.fill('#reset-password2', newPassword);
  await page.click('#reset-form button[type=submit]');
  await page.locator('#reset-message[data-tone=error]').waitFor();
  assert.match(await text(page, '#reset-message'), /ถูกใช้ไปแล้ว/);
  assert.equal(
    await page.locator('#reset-actions a[href="/account/forgot/"]').count(),
    1,
  );
  ok('reset link used twice: "already used" + send-new-link (BT-LIC-0403)');

  if (dbExec) {
    const expAfter = Date.now() - 1000;
    await call(page, 'POST', '/v1/accounts/password-reset', { email });
    const expiredReset = await mailTo(email, '', expAfter);
    sql(
      `UPDATE one_time_tokens SET expires_at = now() - interval '1 hour' WHERE purpose = 'reset_password' AND used_at IS NULL AND user_id = (SELECT id FROM users WHERE email = '${email}');`,
    );
    await page.goto(expiredReset);
    await page.fill('#reset-password', newPassword);
    await page.fill('#reset-password2', newPassword);
    await page.click('#reset-form button[type=submit]');
    await page.locator('#reset-message[data-tone=error]').waitFor();
    assert.match(await text(page, '#reset-message'), /หมดอายุ/);
    ok(
      'reset with an expired link: "link expired" + send-new-link (BT-LIC-0402)',
    );
  } else results.skipped.push('expired reset link (E2E_DB_EXEC not set)');

  // ---- network down (signed out first, or the sign-in page moves on to /account/)
  await call(page, 'DELETE', '/v1/auth/session', undefined, true);
  await page.goto(`${base}/account/login/`);
  await page.locator('#login-email').waitFor();
  await context.setOffline(true);
  await page.fill('#login-email', email);
  await page.fill('#login-password', newPassword);
  await page.click('#login-form button[type=submit]');
  await page.locator('#login-message[data-tone=error]').waitFor();
  assert.match(await text(page, '#login-message'), /เชื่อมต่อไม่ได้/);
  assert.equal(
    await page.locator('#login-form button[type=submit]').isDisabled(),
    false,
    'form usable again',
  );
  await context.setOffline(false);
  ok('network down: "cannot connect", form can be sent again');

  // ---- SMTP down / License Server down (real containers stopped)
  if (compose) {
    service('stop', 'mailpit');
    try {
      await page.goto(`${base}/account/register/`);
      await fillRegister(`e2e-smtp-${stamp}@example.com`);
      await page.click('#register-form button[type=submit]');
      await page
        .locator('#register-message[data-tone=error]')
        .waitFor({ timeout: 60000 });
      assert.match(
        await text(page, '#register-message'),
        /ระบบส่งอีเมลขัดข้อง.*ลองใหม่ใน \d+ วินาที/,
      );
      assert.equal(
        await page.locator('#register-form button[type=submit]').isDisabled(),
        true,
        'register button waits for Retry-After',
      );
      await page.screenshot({
        path: resolve(evidence, 'register-smtp-down-th.png'),
        fullPage: true,
      });

      // Forgot password with an existing account: the reset mail cannot be sent either.
      // Fake clock: check that the button unlocks once Retry-After has passed.
      await page.clock.install();
      await page.goto(`${base}/account/forgot/`);
      await page.fill('#forgot-email', email);
      await page.click('#forgot-form button[type=submit]');
      await page
        .locator(
          '#forgot-message[data-tone=error], #forgot-message[data-tone=success]',
        )
        .waitFor({ timeout: 60000 });
      const forgotTone = await page.getAttribute(
        '#forgot-message',
        'data-tone',
      );
      const forgotText = await text(page, '#forgot-message');
      assert.equal(
        forgotTone,
        'error',
        `forgot while SMTP down showed: ${forgotText}`,
      );
      assert.match(forgotText, /ระบบส่งอีเมลขัดข้อง.*ลองใหม่ใน \d+ วินาที/);
      const submit = page.locator('#forgot-form button[type=submit]');
      assert.equal(await submit.isDisabled(), true, 'waits for Retry-After');
      assert.equal(await page.locator('#forgot-email').isDisabled(), false);
      await page.clock.fastForward(3601 * 1000);
      assert.equal(
        await submit.isDisabled(),
        false,
        'usable after Retry-After',
      );
      await page.clock.resume();
      await page.screenshot({
        path: resolve(evidence, 'forgot-smtp-down-th.png'),
        fullPage: true,
      });
    } finally {
      service('start', 'mailpit');
    }
    ok(
      'SMTP down: register + forgot show 503 BT-LIC-5504 with the Retry-After wait; button locked until then',
    );

    service('stop', 'license-server');
    try {
      await page.goto(`${base}/account/`);
      await page
        .locator('#account-message[data-tone=error]')
        .waitFor({ timeout: 30000 });
      assert.match(
        await text(page, '#account-message'),
        /ไม่พร้อมใช้งานชั่วคราว/,
      );
      assert.equal(await page.locator('#account-retry button').count(), 1);
      await page.screenshot({
        path: resolve(evidence, 'account-server-down-th.png'),
        fullPage: true,
      });
      await page.goto(`${base}/download/`);
      await page
        .locator('#downloads-message[data-tone=error]')
        .waitFor({ timeout: 30000 });
      assert.equal(await page.locator('#downloads-closed').isVisible(), true);
    } finally {
      service('start', 'license-server');
    }
    await waitReady(page);
    await page.goto(`${base}/account/`);
    await page.locator('#signed-out').waitFor(); // signed out earlier: the API answers again
    ok(
      'License Server down: gateway 503 BT-LIC-5503 "temporarily unavailable" + retry; works again after restart',
    );
  } else
    results.skipped.push(
      'SMTP down / License Server down (E2E_COMPOSE not set)',
    );

  // ---- rate limit (last: it blocks this account for 15 minutes)
  await call(page, 'DELETE', '/v1/auth/session', undefined, true);
  await context.clearCookies();
  await page.goto(`${base}/account/login/`);
  const target = `e2e-rl-${stamp}@example.com`;
  let limited = false;
  for (let i = 0; i < 12 && !limited; i++) {
    await page.fill('#login-email', target);
    await page.fill('#login-password', 'wrong-password-123');
    await page.click('#login-form button[type=submit]');
    await page.locator('#login-message[data-tone=error]').waitFor();
    await page.locator('#login-form[aria-busy]').waitFor({ state: 'detached' });
    limited = /ส่งคำขอถี่เกินไป/.test(await text(page, '#login-message'));
  }
  assert.ok(limited, 'rate limit reached');
  assert.match(
    await text(page, '#login-message'),
    /ลองใหม่ใน \d+ (วินาที|นาที)/,
  );
  assert.equal(
    await page.locator('#login-form button[type=submit]').isDisabled(),
    true,
    'login button waits for Retry-After',
  );
  await page.screenshot({
    path: resolve(evidence, 'login-429-th.png'),
    fullPage: true,
  });
  ok(
    '429: "too many attempts, try again in N" from Retry-After; button locked',
  );

  assert.deepEqual(results.errors, [], 'page errors');
  results.status = 'PASS';
} catch (error) {
  results.status = 'FAIL';
  results.failure = error.stack;
  process.exitCode = 1;
  console.error(error);
} finally {
  await browser?.close();
  await writeFile(
    resolve(evidence, 'results.json'),
    JSON.stringify(results, null, 2),
  );
  console.log(
    `${results.status}: ${results.cases.length} cases, skipped: ${results.skipped.length ? results.skipped.join('; ') : 'none'}`,
  );
}
