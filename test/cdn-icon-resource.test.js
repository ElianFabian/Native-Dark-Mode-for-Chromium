import test from 'node:test';
import assert from 'node:assert/strict';
import { iconCdnOrigin, normalizeRule } from '../extension/rules.js';
import { createBackup, parseBackup, parseConfigurationBackup } from '../extension/backup.js';
import { iconCdnPolicy, readCdnIcon, resolveCdnIcon } from '../extension/cdn-icon-resource.js';

test('icon CDN opt-in is an exact HTTPS origin and is local to the saved rule', () => {
  const origin = iconCdnOrigin(' https://ART.Example.org/ ');
  assert.equal(origin, 'https://art.example.org');
  for (const value of ['http://art.example.org', 'https://art.example.org:444',
    'https://art.example.org/path', 'https://user@art.example.org', 'https://127.0.0.1',
    'https://[::1]', 'https://server.local', 'https://art.example.org/?']) {
    assert.equal(iconCdnOrigin(value), undefined, value);
  }
  const rule = normalizeRule({ url: 'https://site.example.org', preset: 'chromium', iconCdnOrigin: origin });
  assert.equal(rule.iconCdnOrigin, origin);
  const backup = createBackup([rule]);
  assert.equal(Object.hasOwn(backup.rules[0], 'iconCdnOrigin'), false);
  backup.rules[0].iconCdnOrigin = origin;
  assert.equal(Object.hasOwn(parseBackup(JSON.stringify(backup))[0], 'iconCdnOrigin'), false);
});

test('worker scope accepts exact PNG and SVG URLs without forwarding query or credentials', () => {
  const origin = 'https://art.example.org';
  assert.deepEqual(resolveCdnIcon(origin + '/mark.svg', origin), {
    url: origin + '/mark.svg', type: 'image/svg+xml'
  });
  for (const source of [
    origin + '/icon.png?token=value', origin + '/mark.svg#symbol', origin + '/index.html',
    'https://another.example.org/mark.svg', 'https://user@art.example.org/mark.svg',
    'http://art.example.org/mark.svg', 'https://art.example.org.evil.example/mark.svg'
  ]) assert.equal(resolveCdnIcon(source, origin), null, source);
});

test('automatic CDN reads are limited to the supported HTTPS page and public icon path', () => {
  const enabled = { enabled: true, preset: 'chromium' };
  const claude = iconCdnPolicy(enabled, 'https://support.claude.com/en/articles/1');
  const icon = 'https://downloads.intercomcdn.com/i/hc/icons/v3/lupk8zyo/938300/973c6ca7d4e976daf15ed134dd98/141413.svg';
  assert.equal(resolveCdnIcon(icon, claude.origin, claude.path)?.url, icon);
  assert.equal(resolveCdnIcon(icon.replace('lupk8zyo', 'other'), claude.origin, claude.path), null);
  assert.equal(resolveCdnIcon(icon + '?v=1', claude.origin, claude.path), null);
  const vrchat = iconCdnPolicy(enabled, 'https://hello.vrchat.com/');
  const plus = vrchat.origin + '/static/5f0770791aaf57311515b23d/t/67eb19c673285a70596d0a9e/1743460806510/VRCPlus_BadgeText_v2.png';
  assert.equal(resolveCdnIcon(plus, vrchat.origin, vrchat.path)?.url, plus);
  assert.equal(resolveCdnIcon(plus.replace('v2.png', 'other.png'), vrchat.origin, vrchat.path), null);
  for (const page of ['https://support.claude.com.example.org/', 'http://support.claude.com/', 'https://claude.ai/']) {
    assert.equal(iconCdnPolicy(enabled, page), undefined);
  }
  assert.equal(iconCdnPolicy({ ...enabled, enabled: false }, 'https://support.claude.com/'), undefined);
  assert.equal(iconCdnPolicy({ enabled: true }, 'https://support.claude.com/'), undefined);
  assert.equal(iconCdnPolicy({ ...enabled, iconCdnOrigin: 'https://cdn.example.org' }, 'https://support.claude.com/'), claude);
  assert.deepEqual(iconCdnPolicy({ ...enabled, iconCdnOrigin: 'https://cdn.example.org' }, 'https://another.example.org/'),
    { origin: 'https://cdn.example.org' });
});

test('backups preserve observed origins in rules and Trash without authorizing worker reads', () => {
  const rule = normalizeRule({ url: 'https://site.example.org', enabled: true, preset: 'chromium',
    observedIconCdns: ['https://ART.example.org/', 'https://art.example.org'] });
  const backup = createBackup([rule], { trash: [{id:'old',rule}] });
  const imported = parseConfigurationBackup(JSON.stringify(backup));
  assert.equal(backup.version, 4);
  assert.deepEqual(imported.rules[0].observedIconCdns, ['https://art.example.org']);
  assert.deepEqual(imported.trash[0].rule.observedIconCdns, imported.rules[0].observedIconCdns);
  assert.equal(iconCdnPolicy(imported.rules[0], 'https://site.example.org'), undefined);
  backup.rules[0].observedIconCdns.push('https://127.0.0.1/');
  assert.throws(() => parseConfigurationBackup(JSON.stringify(backup)), /invalid/i);
});

test('worker requests omit credentials and reject wrong types and oversized bodies', async t => {
  const request = { url: 'https://art.example.org/mark.svg', type: 'image/svg+xml' };
  let body = '<svg/>';
  let contentType = request.type;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, request.url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return new Response(body, { headers: { 'content-type': contentType } });
  });
  const result = await readCdnIcon(request);
  assert.equal(atob(result.encoded), body);
  body = 'a'.repeat(32769);
  assert.equal(await readCdnIcon(request), null);
  contentType = 'text/html';
  assert.equal(await readCdnIcon(request), null);
});

test('worker retries a timed-out icon read once and leaves other failures final', async t => {
  const request = { url: 'https://art.example.org/mark.svg', type: 'image/svg+xml' };
  let attempts = 0;
  let timedOut = true;
  t.mock.method(globalThis, 'fetch', async () => {
    attempts++;
    throw new DOMException('Failed', timedOut ? 'TimeoutError' : 'NetworkError');
  });
  assert.equal(await readCdnIcon(request), null);
  assert.equal(attempts, 2);
  timedOut = false;
  assert.equal(await readCdnIcon(request), null);
  assert.equal(attempts, 3);
});
