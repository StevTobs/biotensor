// @vitest-environment node
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_SECURITY_POLICY,
  isAllowedExternalUrl,
  isTrustedRendererUrl,
  mimeTypeFor,
  resolveAppRequest,
  restoreWindowState,
  nextZoom,
  zoomKey,
  MIN_WINDOW,
} from '../../electron/main/policy';

const root = path.resolve('fixture-root');

describe('isAllowedExternalUrl', () => {
  it.each([
    'https://www.biotensor.tech/',
    'https://biotensor.tech/contact/',
    'https://WWW.BIOTENSOR.TECH/docs',
  ])('allows %s', (url) => expect(isAllowedExternalUrl(url)).toBe(true));
  it.each([
    'http://www.biotensor.tech/', // not https
    'https://evil.example/',
    'https://biotensor.tech.evil.example/',
    'https://www.biotensor.tech@evil.example/',
    'https://user:pw@www.biotensor.tech/',
    'https://www.biotensor.tech:8443/',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'not a url',
    '',
    42,
    null,
    'https://www.biotensor.tech/' + 'a'.repeat(3000),
  ])('refuses %s', (url) => expect(isAllowedExternalUrl(url)).toBe(false));
});

describe('resolveAppRequest', () => {
  it('maps the root to index.html', () => {
    expect(resolveAppRequest('app://forge/', root)).toBe(path.join(root, 'index.html'));
  });
  it('maps assets inside the root', () => {
    expect(resolveAppRequest('app://forge/assets/index-abc.js', root)).toBe(
      path.join(root, 'assets', 'index-abc.js'),
    );
  });
  it.each([
    'app://forge/../secret.txt',
    'app://forge/%2e%2e/secret.txt',
    'app://forge/a/b/../../../../secret.txt',
  ])('keeps dot segments inside the root: %s', (url) => {
    const file = resolveAppRequest(url, root);
    expect(file === null || file.startsWith(root + path.sep)).toBe(true);
  });
  it.each([
    'app://forge/assets/..%2f..%2fsecret.txt',
    'app://forge/..%5c..%5csecret.txt',
    'app://forge/a%00.html',
    'app://other/index.html',
    'https://forge/index.html',
    'app://forge/%E0%A4%A',
  ])('refuses %s', (url) => expect(resolveAppRequest(url, root)).toBeNull());
});

describe('isTrustedRendererUrl', () => {
  it('trusts the app scheme only', () => {
    expect(isTrustedRendererUrl('app://forge/index.html#/dataset', undefined)).toBe(true);
    expect(isTrustedRendererUrl('app://evil/index.html', undefined)).toBe(false);
    expect(isTrustedRendererUrl('https://www.biotensor.tech/', undefined)).toBe(false);
    expect(isTrustedRendererUrl('file:///C:/index.html', undefined)).toBe(false);
  });
  it('trusts the dev server only when one is configured', () => {
    expect(isTrustedRendererUrl('http://localhost:5173/index.html', undefined)).toBe(false);
    expect(isTrustedRendererUrl('http://localhost:5173/index.html', 'http://localhost:5173/')).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/', 'http://localhost:5173/')).toBe(false);
  });
});

describe('content security policy', () => {
  it('has no unsafe sources and blocks objects, framing and base changes', () => {
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("base-uri 'none'");
  });
});

describe('mimeTypeFor', () => {
  it('serves known types and falls back to octet-stream', () => {
    expect(mimeTypeFor('a/index.html')).toBe('text/html; charset=utf-8');
    expect(mimeTypeFor('a/font.WOFF2')).toBe('font/woff2');
    expect(mimeTypeFor('a/unknown.exe')).toBe('application/octet-stream');
  });
});

describe('restoreWindowState', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  it('restores a valid state', () => {
    const saved = { bounds: { x: 100, y: 50, width: 1280, height: 800 }, maximized: true };
    expect(restoreWindowState(saved, screens)).toEqual({ ...saved, zoom: 0 });
  });
  it('keeps the app zoom, within limits', () => {
    const bounds = { x: 100, y: 50, width: 1280, height: 800 };
    expect(restoreWindowState({ bounds, zoom: -1 }, screens)?.zoom).toBe(-1);
    expect(restoreWindowState({ bounds, zoom: 99 }, screens)?.zoom).toBe(3);
    expect(restoreWindowState({ bounds, zoom: 'big' }, screens)?.zoom).toBe(0);
  });
  it('allows a small window', () => {
    const small = { bounds: { x: 0, y: 0, width: MIN_WINDOW.width, height: MIN_WINDOW.height } };
    expect(MIN_WINDOW.width).toBeLessThanOrEqual(800);
    expect(restoreWindowState(small, screens)).not.toBeNull();
  });
  it.each([
    ['damaged file', 'garbage'],
    ['null', null],
    ['missing bounds', { maximized: true }],
    ['NaN size', { bounds: { x: 0, y: 0, width: Number.NaN, height: 800 } }],
    ['too small', { bounds: { x: 0, y: 0, width: 300, height: 200 } }],
    ['monitor removed', { bounds: { x: 3000, y: 0, width: 1280, height: 800 } }],
    ['title bar above the screen', { bounds: { x: 0, y: -500, width: 1280, height: 800 } }],
  ])('falls back to default for %s', (_name, saved) => expect(restoreWindowState(saved, screens)).toBeNull());
  it('accepts a window on a second monitor', () => {
    const two = [...screens, { x: 1920, y: 0, width: 2560, height: 1400 }];
    expect(restoreWindowState({ bounds: { x: 2200, y: 100, width: 1400, height: 900 } }, two)).not.toBeNull();
  });
});

describe('app zoom (Ctrl + / Ctrl - / Ctrl 0)', () => {
  const key = (k: string, over: Partial<Parameters<typeof zoomKey>[0]> = {}) =>
    zoomKey({ type: 'keyDown', control: true, meta: false, alt: false, key: k, code: '', ...over });
  it('reads the keys', () => {
    expect(key('=')).toBe('in');
    expect(key('+')).toBe('in');
    expect(key('-')).toBe('out');
    expect(key('0')).toBe('reset');
    expect(key('', { code: 'NumpadAdd' })).toBe('in');
    expect(key('=', { control: false, meta: true })).toBe('in');
  });
  it('ignores keys without Ctrl, with Alt, key up and other keys', () => {
    expect(key('=', { control: false })).toBeNull();
    expect(key('=', { alt: true })).toBeNull();
    expect(key('=', { type: 'keyUp' })).toBeNull();
    expect(key('z')).toBeNull();
  });
  it('steps within limits', () => {
    expect(nextZoom(0, 'in')).toBe(0.5);
    expect(nextZoom(0, 'out')).toBe(-0.5);
    expect(nextZoom(3, 'in')).toBe(3);
    expect(nextZoom(-3, 'out')).toBe(-3);
    expect(nextZoom(2, 'reset')).toBe(0);
  });
});
