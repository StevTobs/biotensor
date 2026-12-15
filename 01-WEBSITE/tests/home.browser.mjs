import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const root = resolve('dist');
const evidence = resolve('docs/evidence/BT-02.01');
await mkdir(evidence, { recursive: true });
const mime = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
};
// Serve with the same Content-Security-Policy as production nginx.
const csp = (await readFile('nginx.conf', 'utf8')).match(
  /Content-Security-Policy "([^"]+)"/,
)[1];
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(
      new URL(req.url, 'http://localhost').pathname,
    );
    const file = resolve(
      root,
      '.' + path + (path.endsWith('/') ? 'index.html' : ''),
    );
    if (!file.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    const body = await readFile(file);
    res
      .writeHead(200, {
        'Content-Type': mime[extname(file)] || 'application/octet-stream',
        'Content-Security-Policy': csp,
      })
      .end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + server.address().port;
const results = {
  date: '2026-12-13',
  viewports: [],
  links: [],
  accessibility: [],
  checks: [],
  errors: [],
};
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.PW_BROWSER_PATH || undefined,
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__layoutShift = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__layoutShift += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  page.on('pageerror', (error) => results.errors.push(error.message));
  // This static server has no License Server behind /api/license/ (like a website-only deploy):
  // those 404s are expected here; account flows are tested against the real API in account.e2e.mjs.
  const apiCall = (url) => (url || '').includes('/api/license/');
  page.on('console', (message) => {
    if (message.type() === 'error' && !apiCall(message.location().url))
      results.errors.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !apiCall(response.url()))
      results.errors.push(response.url() + ' ' + response.status());
  });
  const routes = [
    '/',
    '/products/',
    '/products/vision-forge/',
    '/products/tgts/',
    '/solutions/',
    '/solutions/agriculture-aquaculture/',
    '/solutions/manufacturing/',
    '/solutions/quality-inspection/',
    '/docs/',
    '/contact/',
    '/products/vision-runtime/',
    '/download/',
    '/enterprise/',
    '/about/',
    '/case-studies/',
    '/legal/privacy/',
    '/legal/terms/',
    '/legal/eula/',
    '/account/',
    '/account/login/',
    '/account/register/',
    '/account/forgot/',
    '/account/verify/',
    '/account/reset/',
  ];
  const isNoindex = (route) =>
    route.startsWith('/legal/') || route.startsWith('/account/');
  const indexed = routes.filter((route) => !isNoindex(route));
  const shots = {
    '/': 'home',
    '/products/': 'products',
    '/solutions/': 'solutions',
    '/contact/': 'contact',
  };
  for (const language of ['en', 'th']) {
    await page.goto(base);
    await page.evaluate(
      (lang) => localStorage.setItem('biotensor-language', lang),
      language,
    );
    for (const route of routes) {
      for (const width of [360, 390, 768, 1024, 1440, 1920]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(base + route);
        await page.evaluate(() => document.fonts.ready);
        await page
          .locator('img')
          .evaluateAll((images) =>
            Promise.all(images.map((image) => image.decode())),
          );
        const state = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth > innerWidth,
          missingImages: [...document.images]
            .filter((img) => !img.complete || img.naturalWidth === 0)
            .map((img) => img.src),
          headings: document.querySelectorAll('h1').length,
          lang: document.documentElement.lang,
          fontFamily: getComputedStyle(document.body).fontFamily,
          layoutShift: window.__layoutShift,
        }));
        assert.equal(
          state.overflow,
          false,
          JSON.stringify({ route, language, width, state }),
        );
        assert.deepEqual(state.missingImages, []);
        assert.equal(state.headings, 1);
        assert.equal(state.lang, language);
        results.viewports.push({ route, language, width, ...state });
        const shotRoute = route === '/' || language === 'en';
        if (shots[route] && shotRoute && [390, 1440].includes(width)) {
          await page.screenshot({
            path: resolve(
              evidence,
              shots[route] +
                '-' +
                (width === 390 ? 'mobile' : 'desktop') +
                '-' +
                language +
                '.png',
            ),
            fullPage: true,
          });
        }
      }
    }
  }
  const links = new Set();
  const mailtos = new Set();
  for (const route of routes) {
    await page.goto(base + route);
    for (const href of await page
      .locator('a[href]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('href')))) {
      if (href.startsWith('mailto:')) {
        mailtos.add(href);
        continue;
      }
      links.add(new URL(href, base + route).href);
    }
  }
  // Only the owner-confirmed address may appear as a mailto link (legal + Contact Sales, 2026-12-16).
  for (const href of mailtos)
    assert.ok(
      /^mailto:biotensor838@gmail\.com(\?subject=[^&]+)?$/.test(href),
      'Unexpected mailto: ' + href,
    );
  assert.ok(mailtos.size > 0);
  for (const href of links) {
    const url = new URL(href);
    assert.equal(url.origin, base, 'Unexpected external link');
    const response = await page.request.get(url.href);
    assert.equal(response.status(), 200, href);
    if (url.hash) {
      await page.goto(url.href);
      assert.equal(await page.locator(url.hash).count(), 1, href);
    }
    results.links.push({ href: url.pathname + url.hash, status: 200 });
  }
  for (const path of ['/sitemap.xml', '/robots.txt', '/404.html']) {
    const response = await page.request.get(base + path);
    assert.equal(response.status(), 200, path);
  }
  const sitemap = await (await page.request.get(base + '/sitemap.xml')).text();
  for (const route of indexed) {
    assert.ok(sitemap.includes('https://www.biotensor.tech' + route), route);
  }
  assert.ok(!sitemap.includes('/legal/'), 'legal drafts in sitemap');
  assert.ok(!sitemap.includes('/account/'), 'account pages in sitemap');
  for (const route of routes) {
    await page.goto(base + route);
    assert.equal(
      await page.locator('link[rel=canonical]').getAttribute('href'),
      'https://www.biotensor.tech' + route,
    );
  }
  // Vision Forge is Early Access since 0.1.0 was released (2026-12-15); everything else is Coming Soon.
  const expectedAvailability = {
    '/products/': ['Early Access', 'Coming Soon', 'Coming Soon', 'Coming Soon'],
    '/products/vision-forge/': ['Early Access'],
    '/products/tgts/': ['Coming Soon'],
  };
  for (const [route, expected] of Object.entries(expectedAvailability)) {
    await page.goto(base + route);
    const statuses = await page
      .locator('.availability')
      .evaluateAll((els) => els.map((el) => el.dataset.availability));
    assert.deepEqual(statuses, expected, route);
  }
  const earlyAccessRoutes = new Set([
    '/',
    '/products/',
    '/products/vision-forge/',
    '/download/',
  ]);
  for (const route of routes) {
    await page.goto(base + route);
    assert.equal(
      await page
        .locator(
          '.status-available, .status-pilot, [data-availability="Available"]',
        )
        .count(),
      0,
      route + ' shows Available or Pilot',
    );
    if (!earlyAccessRoutes.has(route))
      assert.equal(
        await page
          .locator('.status-early-access, [data-availability="Early Access"]')
          .count(),
        0,
        route + ' shows Early Access',
      );
    const noindex = await page
      .locator('meta[name=robots][content=noindex]')
      .count();
    assert.equal(noindex, isNoindex(route) ? 1 : 0, route);
  }
  for (const route of ['/account/verify/', '/account/reset/']) {
    await page.goto(base + route + '?token=sample-token-not-real-0123456789');
    assert.equal(
      await page.locator('meta[name=referrer][content=no-referrer]').count(),
      1,
      route,
    );
    await page.waitForFunction(() => !location.search);
  }
  // Website-only deploy (no API): pages say so instead of failing silently, downloads stay closed.
  await page.goto(base + '/download/');
  await assert.doesNotReject(
    page.locator('#downloads-closed').waitFor({ state: 'visible' }),
  );
  assert.equal(await page.locator('#downloads-open').isVisible(), false);
  assert.equal(await page.locator('#release-list li').count(), 0);
  await page.goto(base + '/account/');
  await page
    .locator('#account-message[role=alert]')
    .waitFor({ state: 'visible' });
  assert.match(
    await page.locator('#account-message').innerText(),
    /not open|ยังไม่เปิดให้บริการ/,
  );
  await page.goto(base + '/contact/');
  assert.match(
    await page.locator('#contact').innerText(),
    /biotensor838@gmail\.com/,
  );
  results.checks.push(
    'All internal links on 24 routes, only Vision Forge is Early Access (no Available / Pilot), legal drafts and account pages noindex, token pages no-referrer and token removed from URL, no-API fallback on download/account, sitemap, robots, 404, canonical URLs, product statuses, sales email',
  );
  await page.goto(base);
  assert.equal(await page.locator('.product-card').count(), 4);
  assert.deepEqual(
    await page
      .locator('.availability')
      .evaluateAll((els) => els.map((el) => el.dataset.availability)),
    ['Early Access', 'Coming Soon', 'Coming Soon', 'Coming Soon'],
  );
  assert.match(
    await page.locator('#contact').innerText(),
    /biotensor838@gmail\.com/,
  );
  await page.locator('.home-hero a[href="#products"]').click();
  assert.equal(new URL(page.url()).hash, '#products');
  await page.locator('.home-hero a[href="#contact"]').click();
  assert.equal(new URL(page.url()).hash, '#contact');
  await page.goto(base);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').getAttribute('class'), 'skip-link');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'main-content');
  await page.locator('#language-toggle').click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  results.checks.push(
    'Product cards, readiness, contact fallback, primary/secondary CTAs, skip link, language switching and persistence',
  );

  for (const route of routes) {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(base + route);
      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze();
      results.accessibility.push({ route, width, violations: axe.violations });
    }
  }
  const denied = await browser.newContext();
  await denied.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Disabled', 'SecurityError');
      },
    }),
  );
  const blocked = await denied.newPage();
  blocked.on('pageerror', (error) => results.errors.push(error.message));
  await blocked.goto(base);
  await blocked.locator('#language-toggle').click();
  assert.equal(await blocked.locator('html').getAttribute('lang'), 'th');
  await denied.close();
  results.checks.push(
    'Storage disabled: page and language switch remain functional',
  );

  await page.locator('#language-toggle').click();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
  await page.locator('#language-toggle').click();
  await page.evaluate(() => document.fonts.ready);
  await context.setOffline(true);
  await page.locator('#language-toggle').click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'th');
  await context.setOffline(false);
  results.checks.push(
    'Offline after load: language switch uses local assets and content',
  );

  const nojs = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 360, height: 800 },
  });
  const staticPage = await nojs.newPage();
  await staticPage.goto(base);
  assert.match(await staticPage.locator('h1').innerText(), /Intelligence/);
  assert.equal(await staticPage.locator('.product-card').count(), 4);
  await nojs.close();
  results.checks.push(
    'JavaScript disabled: English content and navigation available',
  );
  await context.close();
  assert.deepEqual(results.errors, [], 'Browser errors');
  const violations = results.accessibility.flatMap(
    (result) => result.violations,
  );
  assert.deepEqual(violations, [], 'Accessibility violations');
  results.status = 'PASS';
} catch (error) {
  results.status = 'FAIL';
  results.failure = error.stack;
  process.exitCode = 1;
} finally {
  await writeFile(
    resolve(evidence, 'browser-results.json'),
    JSON.stringify(results, null, 2) + '\n',
  );
  console.log(
    JSON.stringify(
      {
        status: results.status,
        responsiveCases: results.viewports.length,
        accessibilityAudits: results.accessibility.length,
        errors: results.errors,
        failure: results.failure,
      },
      null,
      2,
    ),
  );
  await browser?.close();
  await new Promise((done) => server.close(done));
}
