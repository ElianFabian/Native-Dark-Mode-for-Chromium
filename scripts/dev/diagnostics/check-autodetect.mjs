import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pageLooksLight } from '../../../extension/autodetect.js';
import { normalizeRule } from '../../../extension/rules.js';
import { launchBrowser, closeBrowser, until } from './browser.mjs';
import { startServer } from './server.mjs';

const server = await startServer();
let browser;
try {
  browser = await launchBrowser();
  const url = server.base + '/fixtures/autodetect.html';
  const page = await browser.open(url);
  const [{ result: id }] = await browser.inRendererWorld(page, () => chrome.runtime.id);
  const manager = await browser.open('chrome-extension://' + id + '/options.html');
  await until(() => manager.evaluate("Boolean(globalThis.chrome?.runtime?.sendMessage)"), 'manager extension context');
  const request = async message => {
    const response = await manager.evaluate(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);
    assert.ok(!response.error, response.error);
    return response;
  };
  const state = (view = page) => manager.evaluate(`(async () => {
    const target = (await chrome.debugger.getTargets()).find(entry => entry.id === ${JSON.stringify(view.targetId)});
    const key = 'tab:' + target.tabId;
    return (await chrome.storage.session.get(key))[key] ?? {};
  })()`);
  const badge = (view = page) => manager.evaluate(`(async () => {
    const target = (await chrome.debugger.getTargets()).find(entry => entry.id === ${JSON.stringify(view.targetId)});
    return chrome.action.getBadgeText({ tabId: target.tabId });
  })()`);
  const tabStatus = view => manager.evaluate(`(async () => {
    const target = (await chrome.debugger.getTargets()).find(entry => entry.id === ${JSON.stringify(view.targetId)});
    return (await chrome.tabs.get(target.tabId)).status;
  })()`);
  const clearBadge = (view = page) => manager.evaluate(`(async () => {
    const target = (await chrome.debugger.getTargets()).find(entry => entry.id === ${JSON.stringify(view.targetId)});
    await chrome.action.setBadgeText({ tabId: target.tabId, text: '' });
  })()`);
  const renderer = async () => (await browser.rendererIdentity(page)).observed;
  async function navigate(paint) {
    const address = url + '?paint=' + paint;
    await page.send('Page.navigate', { url: address });
    await until(() => page.evaluate(`location.href === ${JSON.stringify(address)} && document.readyState === 'complete'`), paint + ' fixture');
    return address;
  }
  const save = value => request({ type: 'save-autodetect', value });
  const checkSettingsHeader = async dialog => {
    const geometry = await manager.evaluate(`(() => {
      const dialog = document.querySelector(${JSON.stringify(dialog)});
      const header = dialog.querySelector('.settings-dialog-header');
      const title = header.querySelector('h2').getBoundingClientRect();
      const button = header.querySelector('button').getBoundingClientRect();
      const body = header.nextElementSibling.getBoundingClientRect();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return { centerOffset: Math.abs((title.top + title.bottom - button.top - button.bottom) / 2),
        gap: body.top - button.bottom, minimumGap: .75 * rem, hitSize: Math.min(button.width, button.height) };
    })()`);
    assert.ok(geometry.centerOffset <= 1 && geometry.gap >= geometry.minimumGap - 1 && geometry.hitSize >= 44,
      `Settings close button alignment or spacing regressed: ${JSON.stringify(geometry)}`);
  };
  const initial = await request({ type: 'status' });
  assert.deepEqual(initial.autodetect, { enabled: false, preset: 'native', emphasizeSeparators: false, cacheHours: 24 });
  assert.ok(!(await state()).enabled);
  for (const [dialogId, change] of [
    ['rule-defaults', "document.querySelector('#default-scope input[value=section]').click()"],
    ['autodetect', "document.querySelector('#autodetect-cache-hours').value = '48'"]
  ]) {
    const dialog = '#' + dialogId;
    await until(() => manager.evaluate(`document.querySelector('#open-${dialogId}:enabled')`), 'settings ready');
    await manager.evaluate(`document.querySelector('#open-${dialogId}').click()`);
    await until(() => manager.evaluate(`document.querySelector('${dialog}').open`), 'settings open');
    await checkSettingsHeader(dialog);
    await manager.evaluate(change);
    const dismissals = [
      `document.querySelector('#cancel-${dialogId}').click()`,
      `document.querySelector('#close-${dialogId}').click()`,
      `document.querySelector('${dialog}').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 0, clientY: 0 }))`,
      `document.querySelector('${dialog}').dispatchEvent(new Event('cancel', { cancelable: true }))`
    ];
    for (const [index, dismiss] of dismissals.entries()) {
      await manager.evaluate(dismiss);
      await until(() => manager.evaluate("document.querySelector('#discard-settings-dialog').open"), 'unsaved settings warning');
      assert.equal(await manager.evaluate("document.activeElement.value"), 'keep');
      const choice = index === dismissals.length - 1 ? 'discard' : 'keep';
      await manager.evaluate(`new Promise(resolve => {
        const warning = document.querySelector('#discard-settings-dialog');
        warning.addEventListener('close', () => resolve(true), { once: true });
        warning.querySelector('button[value=${choice}]').click();
      })`);
    }
    await until(() => manager.evaluate(`!document.querySelector('${dialog}').open`), 'settings discarded');
  }
  const artworkUrl = server.base + '/fixtures/diagnostics/fixed-artwork-hero.html';
  const artwork = await browser.open(artworkUrl);
  await until(() => artwork.evaluate("document.documentElement?.dataset.fixtureReady === 'yes' && document.readyState === 'complete'"),
    'decorative artwork loaded');
  const artworkIsLight = async () => (await browser.inRendererWorld(artwork, pageLooksLight, [artworkUrl]))[0].result;
  assert.equal(await artworkIsLight(), true, 'decorative fixed artwork leaves light canvas evidence available');
  await artwork.evaluate("document.querySelector('h1').style.color = 'white'");
  assert.equal(await artworkIsLight(), false, 'decorative artwork with a light foreground stays uncertain');
  await artwork.close();

  const loginFixture = server.base + '/fixtures/diagnostics/primeit-intranet-canvas.html';
  const lightLogin = loginFixture + '?probe=light';
  const login = await browser.open(lightLogin);
  for (const [address, expected] of [[lightLogin, true], [loginFixture + '?probe=strong', false],
    [loginFixture + '?probe=covered', false], [loginFixture + '?probe=light&canvas=separate', false]]) {
    if (address !== lightLogin) await login.send('Page.navigate', { url: address });
    await until(() => login.evaluate(`location.href === ${JSON.stringify(address)} && document.readyState === 'complete'`),
      'authored login fixture loaded');
    const [{ result }] = await browser.inRendererWorld(login, pageLooksLight, [address]);
    assert.equal(result, expected, 'login overlay classification for ' + new URL(address).search);
  }
  await login.close();

  const translucentFixture = server.base + '/fixtures/diagnostics/translucent-reading-panel.html';
  const translucent = await browser.open('about:blank');
  async function translucentPanel(paint) {
    const address = translucentFixture + '?paint=' + paint + '#list';
    await translucent.send('Page.navigate', { url: address });
    await until(() => translucent.evaluate(`location.href === ${JSON.stringify(address)} && document.readyState === 'complete'`),
      paint + ' translucent fixture loaded');
    return address;
  }
  await translucent.send('Emulation.setDeviceMetricsOverride', { width: 2048, height: 1039, deviceScaleFactor: 1.25, mobile: false });
  const panelPaint = () => translucent.evaluate("getComputedStyle(document.querySelector('.panel')).backgroundColor");
  for (const [paint, expected] of [['light', true], ['dark', false], ['weak', false], ['heavy', false], ['small', false]]) {
    const address = await translucentPanel(paint);
    if (paint === 'light') {
      assert.deepEqual(await translucent.evaluate(`[
        getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('.panel')).backgroundColor,
        getComputedStyle(document.querySelector('.row')).backgroundColor, getComputedStyle(document.querySelector('main')).color,
        getComputedStyle(document.querySelector('.picture')).backgroundImage.startsWith('url(')
      ]`), ['rgb(68, 68, 68)', 'rgba(255, 255, 255, 0.8)', 'rgba(0, 0, 0, 0.09)', 'rgb(32, 33, 36)', true]);
    }
    const [{ result }] = await browser.inRendererWorld(translucent, pageLooksLight, [address]);
    assert.equal(result, expected, paint + ' translucent reading panel');
  }

  await manager.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await until(() => manager.evaluate("document.querySelector('#open-autodetect')?.disabled === false"), 'Autodetect button ready');
  assert.ok(await manager.evaluate(`(() => {
    const defaults = document.querySelector('#open-rule-defaults').getBoundingClientRect();
    const autodetect = document.querySelector('#open-autodetect').getBoundingClientRect();
    return autodetect.left >= defaults.right && autodetect.top < defaults.bottom;
  })()`), 'Autodetect belongs beside Rule defaults');
  assert.ok(await manager.evaluate(`(() => {
    const chips = [...document.querySelectorAll('#sort-rules label')];
    return chips.length === 2 && chips.every(label => {
      const icon = label.querySelector('.sort-choice-icon');
      return icon?.getAttribute('aria-hidden') === 'true' &&
        icon.getBoundingClientRect().width > 0 && label.textContent.trim().length > 0;
    });
  })()`), 'Both sort chips show icons with their text labels');
  assert.ok(await manager.evaluate(`(() => {
    const choices = [...document.querySelectorAll('#sort-rules input')];
    const sizes = () => choices.map(input => {
      const { width, height } = input.nextElementSibling.getBoundingClientRect();
      return [width, height];
    });
    const original = choices.find(input => input.checked);
    const before = sizes();
    choices.find(input => input !== original).click();
    const after = sizes();
    original.click();
    return JSON.stringify(before) === JSON.stringify(after);
  })()`), 'Sort chips retain their dimensions when selected');
  await manager.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 650, deviceScaleFactor: 1, mobile: false });
  await manager.evaluate("chrome.storage.local.set({ uiManagerTextScale: 200 })");
  await manager.send('Page.reload');
  await until(() => manager.evaluate("document.querySelector('#text-scale')?.value === '200%'"), 'large-text settings');
  await until(() => manager.evaluate("document.querySelector('#open-autodetect')?.disabled === false"), 'Autodetect button ready');
  assert.ok(await manager.evaluate(`['#open-rule-defaults', '#open-autodetect', '#pause-rules'].every(selector => {
    const { left, right, width } = document.querySelector(selector).getBoundingClientRect();
    return left >= 0 && right <= innerWidth && width > 0;
  })`), 'Manager settings buttons fit at large text size');
  await manager.evaluate("document.querySelector('#open-autodetect').click()");
  await until(() => manager.evaluate("document.querySelector('#autodetect').open"), 'Autodetect dialog open');
  await checkSettingsHeader('#autodetect');
  await manager.evaluate(`(() => {
    const dialog = document.querySelector('#autodetect');
    if (!dialog.open || dialog.getBoundingClientRect().width >= innerWidth) throw Error('Autodetect dialog overflow');
    if (!document.querySelector('#autodetect-separators').disabled) throw Error('Native must retain but disable separators');
    const attenuation = document.querySelector('#autodetect-attenuate-intense-backgrounds');
    if (!attenuation.disabled || attenuation.checked || !attenuation.getClientRects().length)
      throw Error('Autodetect dimming should start off, visible and disabled for Native');
    const chips = [...document.querySelectorAll('#autodetect-preset label')];
    const separators = [...document.querySelectorAll('#autodetect-separators label')];
    if (chips.length !== 4 || separators.length !== 6 || [...chips, ...separators].some(chip => {
      const { left, right, width } = chip.getBoundingClientRect();
      return left < 0 || right > innerWidth || !width;
    })) throw Error('Autodetect chips overflow');
    document.querySelector('#autodetect-enabled').click();
    document.querySelector('#autodetect-preset input:checked').focus();
  })()`);
  await manager.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await manager.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await manager.evaluate(`(() => {
    if (document.querySelector('#autodetect-preset input:checked').value !== 'chromium') throw Error('Theme chip could not be selected with the keyboard');
    if (document.querySelector('#autodetect-separators').disabled) throw Error('Custom separator option disabled');
    const attenuation = document.querySelector('#autodetect-attenuate-intense-backgrounds');
    if (attenuation.disabled || !attenuation.getClientRects().length)
      throw Error('Simulated Native must show and allow Autodetect dimming');
    attenuation.click();
    for (const preset of ['native', 'soft', 'contrast', 'chromium']) {
      document.querySelector('#autodetect-preset input[value=' + preset + ']').click();
      const enabled = preset === 'chromium';
      if (!attenuation.getClientRects().length || attenuation.disabled === enabled || !attenuation.checked ||
          Number(getComputedStyle(attenuation.nextElementSibling).opacity) !== (enabled ? 1 : .55))
        throw Error('Autodetect dimming availability, styling or saved choice changed unexpectedly for ' + preset);
    }
    document.querySelector('#autodetect-separators input:checked').focus();
  })()`);
  await manager.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await manager.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await manager.evaluate(`document.querySelector('#autodetect-cache-hours').value = '48';
    document.querySelector('#autodetect-form button[type=submit]').click()`);
  await until(async () => (await state()).preset === 'chromium' && (await renderer())?.preset === 'chromium', 'light page automatically themed');
  assert.equal((await state()).emphasizeSeparators, 'maximum');
  assert.equal((await state()).attenuateIntenseBackgrounds, true);
  assert.equal((await request({ type: 'status' })).rules.length, 0);
  assert.equal((await request({ type: 'status' })).rulesPaused, false);
  assert.equal((await request({ type: 'status' })).autodetect.cacheHours, 48);
  assert.match(await manager.evaluate("document.querySelector('#rule-toast').textContent"), /paused saved rules/i);
  await until(() => manager.evaluate(`document.querySelector('#pause-rules[aria-disabled="true"]')
    ?.getAttribute('aria-describedby') === 'pause-rules-help'`), 'manual pause is unavailable during Autodetect');
  await manager.send('Page.bringToFront');
  await manager.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await manager.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await manager.evaluate("document.querySelector('#pause-rules').focus()");
  await until(() => manager.evaluate("getComputedStyle(document.querySelector('#pause-rules-help')).visibility === 'visible'"),
    'pause tooltip visible on keyboard focus');
  await request({ type: 'pause-rules', paused: true });
  assert.equal((await request({ type: 'status' })).rulesPaused, false);
  await until(async () => await badge() === 'auto', 'automatic custom badge');
  await manager.evaluate("document.querySelector('#open-autodetect').click()");
  await until(() => manager.evaluate("document.querySelector('#autodetect').open"), 'reopen Autodetect dialog');
  const other = 'https://example.net/very-long-cache-address-without-word-boundaries';
  await manager.evaluate(`(async () => {
    const { autodetectCache } = await chrome.storage.local.get('autodetectCache');
    await chrome.storage.local.set({ autodetectCache: { ...autodetectCache, [${JSON.stringify(other)}]: { decision: 'light', detectedAt: Date.now() } } });
  })()`);
  await manager.evaluate("document.querySelector('#autodetect-cache').open = true");
  await until(() => manager.evaluate(`document.querySelector('#autodetect-cache-list').textContent.includes(${JSON.stringify(url)})`),
    'cache shows the detected address');
  assert.deepEqual(await manager.evaluate("Array.from(document.querySelector('#autodetect-cache-hours').options, option => Number(option.value))"),
    [24, 48, 168, 336, 720, 4320, 8760]);
  const searchCache = query => manager.evaluate(`(() => {
    const search = document.querySelector('#search-autodetect-cache');
    search.value = ${JSON.stringify(query)};
    search.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.ok(await manager.evaluate(`(() => {
    const buttons = [...document.querySelectorAll('#autodetect-cache-list .rule button')];
    return buttons.length === 2 && buttons.every(button => button.textContent === 'Remove' &&
      button.classList.contains('rule-remove') &&
      button.getBoundingClientRect().right === buttons[0].getBoundingClientRect().right) &&
      document.querySelector('#search-autodetect-cache').placeholder === 'Search by domain or path';
  })()`), 'cache delete buttons align even for long addresses');
  await searchCache('missing address');
  assert.equal(await manager.evaluate("document.querySelector('#autodetect-cache-list').childElementCount"), 0);
  assert.equal(await manager.evaluate("document.querySelector('#clear-autodetect-cache').disabled"), false);
  await searchCache('LONG-CACHE');
  assert.equal(await manager.evaluate("document.querySelector('#autodetect-cache-list').childElementCount"), 1);
  await manager.evaluate("document.querySelector('#autodetect-cache-list button').click()");
  await until(async () => !(await request({ type: 'list-autodetect-cache' })).cache[other], 'filtered entry deleted');
  await until(() => manager.evaluate("document.querySelector('#search-autodetect-cache:enabled')?.matches(':focus')"), 'cache search focus restored');
  await searchCache('');
  const showClearCache = async () => {
    await manager.evaluate("document.querySelector('#clear-autodetect-cache').click()");
    await until(() => manager.evaluate("document.querySelector('#confirm-clear-autodetect-cache').open"), 'clear cache confirmation');
  };
  await showClearCache();
  assert.equal(await manager.evaluate("document.activeElement.value"), 'cancel');
  await manager.evaluate("document.querySelector('#confirm-clear-autodetect-cache button[value=cancel]').click()");
  await until(() => manager.evaluate("!document.querySelector('#confirm-clear-autodetect-cache').open"), 'clear cache cancelled');
  assert.equal((await request({ type: 'list-autodetect-cache' })).cache[url].decision, 'light');
  await showClearCache();
  await manager.evaluate("document.querySelector('#confirm-clear-autodetect-cache button[value=clear]').click()");
  await until(() => manager.evaluate(`document.querySelector('#clear-autodetect-cache').disabled &&
    document.querySelector('#autodetect-cache-list').childElementCount === 0 &&
    document.activeElement === document.querySelector('#autodetect-cache summary')`), 'cache cleared and focus restored');
  assert.deepEqual((await request({ type: 'list-autodetect-cache' })).cache, {});
  assert.equal(await badge(), 'auto');
  await manager.evaluate("document.querySelector('#cancel-autodetect').click()");

  // Hold a subresource so a cache hit must paint before the window load event.
  let holdAsset = false;
  let heldResponse;
  let heldFrame;
  const recoveryForm = await readFile(new URL('../../../fixtures/diagnostics/autodetect-recovery-form.html', import.meta.url));
  const slowServer = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/autodetect-recovery-form.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(recoveryForm);
      return;
    }
    if (pathname === '/autodetect-late-frame') {
      heldFrame = res;
      return;
    }
    if (req.url === '/history-light' || req.url === '/history-dark') {
      const color = req.url === '/history-light' ? '#fff' : '#171717';
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'public, max-age=300' });
      res.end(`<!doctype html><style>html,body{background:${color}}</style><h1>History navigation</h1>
        <script>addEventListener('pageshow', event => {
          document.documentElement.dataset.historyRestore = String(event.persisted);
        });</script>`);
      return;
    }
    if (req.url === '/slow.svg') {
      if (holdAsset) { heldResponse = res; return; }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><style>html{background:#54e50d}body{background:#fff;color:#171717}</style>
      <h1>Cached light paint</h1><img src="/slow.svg" alt="">
      <script>
        window.startupFrames = [];
        function sampleFrame(time) {
          const light = getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)';
          startupFrames.push({ time, light });
          if (startupFrames.length < 10) requestAnimationFrame(sampleFrame);
        }
        requestAnimationFrame(sampleFrame);
      </script>`);
  });
  await new Promise(resolve => slowServer.listen(0, '127.0.0.1', resolve));
  const slowUrl = 'http://127.0.0.1:' + slowServer.address().port + '/thread/302494278?hl=en&sjid=local-fixture';
  try {
    const slowPage = await browser.open(slowUrl);
    await until(async () => (await request({ type: 'list-autodetect-cache' })).cache[slowUrl], 'light page cached');
    assert.equal((await request({ type: 'list-autodetect-cache' })).cache[slowUrl.split('?')[0]], undefined);
    await slowPage.send('Page.bringToFront');
    const paintAtStartup = async () => {
      return until(() => slowPage.evaluate(`(() => {
        if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') return null;
        const paint = performance.getEntriesByName('first-contentful-paint')[0]?.startTime;
        if (!paint) return null;
        // Paint Timing can round the first presentation time to 4 ms.
        return window.startupFrames?.filter(frame => frame.time <= paint + 4).at(-1) ?? null;
      })()`), 'viewport style at first contentful paint');
    };
    holdAsset = true;
    await slowPage.send('Page.reload');
    await until(() => heldResponse, 'reload asset held');
    await until(() => slowPage.evaluate(`document.body && document.readyState === 'interactive' &&
      Number(getComputedStyle(document.body).backgroundColor.match(/\\d+/)?.[0]) < 80 &&
      getComputedStyle(document.documentElement).backgroundColor === 'rgb(39, 69, 25)'`),
    'cached theme and vivid-background dimming apply while a resource still blocks load');
    assert.equal((await paintAtStartup()).light, false, 'cached page starts with a dark viewport');
    heldResponse.end();
    holdAsset = false;
    await until(async () => await badge(slowPage) === 'auto', 'cached tab receives its automatic badge');
    const beforeBadgeReload = await slowPage.evaluate('performance.timeOrigin');
    await clearBadge(slowPage);
    await slowPage.send('Page.reload');
    await until(() => slowPage.evaluate(`performance.timeOrigin !== ${beforeBadgeReload} && document.readyState === 'complete'`),
      'new document ready for badge recovery');
    await until(async () => await badge(slowPage) === 'auto', 'reload restores a missing automatic badge');
    await manager.send('Page.bringToFront');
    await clearBadge(slowPage);
    await slowPage.send('Page.bringToFront');
    await until(async () => await badge(slowPage) === 'auto', 'selecting a loaded tab restores its automatic badge');
    const emptyFragment = slowUrl + '#';
    await slowPage.send('Page.navigate', { url: emptyFragment });
    await until(() => slowPage.evaluate(`location.href === ${JSON.stringify(emptyFragment)}`), 'empty fragment navigation');
    const beforeEmptyFragmentReload = await slowPage.evaluate('performance.timeOrigin');
    holdAsset = true;
    heldResponse = undefined;
    await slowPage.send('Page.reload');
    await until(() => heldResponse, 'empty fragment reload asset held');
    await until(() => slowPage.evaluate(`performance.timeOrigin !== ${beforeEmptyFragmentReload} && document.readyState === 'interactive' &&
      Number(getComputedStyle(document.body).backgroundColor.match(/\\d+/)?.[0]) < 80`),
    'empty fragment uses the cached theme during document startup');
    assert.equal((await paintAtStartup()).light, false, 'empty fragment starts dark from the shared cache entry');
    heldResponse.end();
    holdAsset = false;
    await until(async () => await badge(slowPage) === 'auto', 'empty fragment retains its automatic badge');
    assert.equal((await request({ type: 'list-autodetect-cache' })).cache[emptyFragment], undefined);
    await browser.rule(slowUrl, 'source');
    const settings = (await request({ type: 'status' })).autodetect;
    const beforeExcludedReload = await slowPage.evaluate('performance.timeOrigin');
    await slowPage.send('Page.reload');
    await until(() => slowPage.evaluate(`performance.timeOrigin !== ${beforeExcludedReload}`), 'cached excluded scope reloaded');
    assert.equal((await paintAtStartup()).light, false, 'Autodetect starts dark on a cached address with a saved exclusion');
    await save({ ...settings, enabled: false });
    await until(async () => !(await state(slowPage)).enabled && await badge(slowPage) === '', 'turning Autodetect off restores the exclusion');
    const beforeReload = await slowPage.evaluate('performance.timeOrigin');
    await slowPage.send('Page.reload');
    await until(() => slowPage.evaluate(`performance.timeOrigin !== ${beforeReload}`), 'excluded document reloaded');
    assert.equal((await paintAtStartup()).light, true, 'the restored exclusion keeps source paint on a cached address');
    await request({ type: 'remove', id: normalizeRule({ url: slowUrl, scope: 'section', enabled: false }).id });
    await slowPage.close();

    const historyOrigin = new URL(slowUrl).origin;
    for (const [paint, light, sourceColor] of [['light', true, 'rgb(255, 255, 255)'], ['dark', false, 'rgb(23, 23, 23)']]) {
      await save({ ...settings, enabled: false });
      const address = historyOrigin + '/autodetect-recovery-form.html?late-frame&paint=' + paint;
      const recovery = await browser.open(address);
      try {
        await recovery.send('Page.bringToFront');
        await until(async () => heldFrame && await tabStatus(recovery) === 'loading' &&
          await recovery.evaluate("document.readyState === 'complete'"), 'only the late frame is loading');
        const canvas = () => recovery.evaluate("getComputedStyle(document.querySelector('.viewport')).backgroundColor");
        assert.equal(await canvas(), sourceColor);
        const [{ result }] = await browser.inRendererWorld(recovery, pageLooksLight, [address]);
        assert.equal(result, light, 'top document classification with a loading subframe');
        await save(settings);
        if (light) {
          await until(async () => (await state(recovery)).autodetectUrl === address &&
            await badge(recovery) === 'auto' && await canvas() === 'rgb(18, 18, 18)',
          'light recovery form is themed before the late frame completes');
          assert.equal(await tabStatus(recovery), 'loading');
          assert.equal((await request({ type: 'list-autodetect-cache' })).cache[address]?.decision, 'light');
        } else {
          heldFrame.writeHead(200, { 'Content-Type': 'text/html' });
          heldFrame.end('<!doctype html><title>Local frame</title>');
          await until(() => tabStatus(recovery).then(status => status === 'complete'), 'dark fixture finished loading');
          assert.equal((await state(recovery)).enabled ?? false, false);
          assert.equal(await badge(recovery), '');
          assert.equal(await canvas(), sourceColor);
          assert.equal((await request({ type: 'list-autodetect-cache' })).cache[address], undefined);
        }
      } finally {
        if (heldFrame && !heldFrame.writableEnded) heldFrame.end();
        heldFrame = undefined;
        await recovery.close();
      }
    }
    await save({ ...settings, enabled: false });
    const lightHistory = historyOrigin + '/history-light#uncached';
    const darkHistory = historyOrigin + '/history-dark';
    const historyPage = await browser.open(lightHistory);
    await until(() => historyPage.evaluate("document.documentElement?.dataset.historyRestore === 'false'"), 'history fixture initially loaded');
    const historyEntry = async address => (await historyPage.send('Page.getNavigationHistory')).entries.find(entry => entry.url === address).id;
    const lightEntry = await historyEntry(lightHistory);
    await historyPage.send('Page.navigate', { url: darkHistory });
    await until(() => historyPage.evaluate(`location.href === ${JSON.stringify(darkHistory)} && document.readyState === 'complete'`),
      'dark page loaded before returning');
    const darkEntry = await historyEntry(darkHistory);
    await save(settings);
    await historyPage.send('Page.navigateToHistoryEntry', { entryId: lightEntry });
    await until(() => historyPage.evaluate("document.documentElement?.dataset.historyRestore === 'true'"), 'light document restored from history cache');
    await until(async () => (await state(historyPage)).autodetectUrl === lightHistory && await badge(historyPage) === 'auto' &&
      await historyPage.evaluate("getComputedStyle(document.body).backgroundColor === 'rgb(18, 18, 18)'"),
    'Autodetect restores paint and badge on uncached history navigation');
    await historyPage.send('Page.navigateToHistoryEntry', { entryId: darkEntry });
    await until(() => historyPage.evaluate("location.pathname === '/history-dark' && document.documentElement?.dataset.historyRestore === 'true'"),
      'dark document restored from history cache');
    await until(async () => !(await state(historyPage)).enabled && await badge(historyPage) === '' &&
      await historyPage.evaluate("getComputedStyle(document.body).backgroundColor === 'rgb(23, 23, 23)'"),
    'restored dark document keeps its authored paint');
    await historyPage.close();
  } finally {
    heldResponse?.end();
    heldFrame?.end();
    slowServer.closeAllConnections();
    await new Promise(resolve => slowServer.close(resolve));
  }

  const autoLogin = await browser.open(lightLogin);
  await autoLogin.send('Page.bringToFront');
  await until(async () => {
    const active = await state(autoLogin);
    return active.autodetectUrl === lightLogin && active.attenuateIntenseBackgrounds && await badge(autoLogin) === 'auto' &&
      await autoLogin.evaluate("getComputedStyle(document.body).backgroundColor === 'rgb(42, 70, 28)'");
  }, 'Autodetect dims the PrimeIT canvas and reports auto');
  await autoLogin.close();
  const translucentLight = await translucentPanel('light');
  await until(async () => (await state(translucent)).autodetectUrl === translucentLight &&
    await badge(translucent) === 'auto' && await panelPaint() !== 'rgba(255, 255, 255, 0.8)',
  'uncached translucent reading panel receives theme and badge');
  await translucentPanel('dark');
  await until(async () => !(await state(translucent)).enabled && await badge(translucent) === '' &&
    await panelPaint() === 'rgba(18, 18, 18, 0.8)', 'dark translucent panel retains authored paint');
  await translucent.close();
  const fragmentFixture = server.base + '/fixtures/diagnostics/autodetect-fragment-views.html';
  const fragmentPage = await browser.open(fragmentFixture + '#inbox');
  await fragmentPage.send('Page.bringToFront');
  const basePaint = () => fragmentPage.evaluate('getComputedStyle(document.body).backgroundColor');
  const fragmentThemed = async view => (await state(fragmentPage)).autodetectUrl === fragmentFixture + view &&
    await badge(fragmentPage) === 'auto' && await basePaint() === 'rgb(18, 18, 18)';
  await until(() => fragmentThemed('#inbox'), 'first list detection');
  await fragmentPage.evaluate("location.hash = '#inbox/ABcdefghijklmnop1'");
  await until(() => fragmentThemed('#inbox/:item'), 'first detail detection');
  for (const [hash, view] of [['#inbox', '#inbox'], ['#inbox/OtherMessageId987', '#inbox/:item'], ['#inbox', '#inbox']]) {
    await fragmentPage.evaluate(`(() => {
      window.viewFrames = [];
      location.hash = ${JSON.stringify(hash)};
      function sampleFrame() {
        const fills = [document.body, document.querySelector('main')].map(node => getComputedStyle(node).backgroundColor);
        viewFrames.push(fills);
        if (viewFrames.length < 10) requestAnimationFrame(sampleFrame);
      }
      requestAnimationFrame(sampleFrame);
    })()`);
    await until(() => fragmentThemed(view), 'warm fragment navigation applies');
    const frames = await until(() => fragmentPage.evaluate('viewFrames?.length === 10 && viewFrames'), 'warm navigation frame samples');
    assert.ok(frames.every(fills => fills.every(fill => fill === 'rgb(18, 18, 18)')),
      `Warm view presented light paint: ${JSON.stringify(frames)}`);
  }
  const fragmentCache = (await request({ type: 'list-autodetect-cache' })).cache;
  assert.deepEqual(Object.keys(fragmentCache).filter(address => address.startsWith(fragmentFixture)).sort(),
    [fragmentFixture + '#inbox', fragmentFixture + '#inbox/:item']);
  await manager.evaluate("document.querySelector('#open-autodetect').click()");
  await until(() => manager.evaluate("document.querySelector('#autodetect').open"), 'Autodetect settings reopened');
  await manager.evaluate("document.querySelector('#autodetect-cache').open = true");
  await until(() => manager.evaluate(`document.querySelector('#search-autodetect-cache').disabled === false &&
    document.querySelector('#autodetect-cache-list').textContent.includes('Temporary detail view')`),
    'cache dialog shows the active tab’s views');
  await searchCache('autodetect-fragment-views');
  const fragmentRows = () => manager.evaluate(`[...document.querySelectorAll('#autodetect-cache-list .rule')]
    .map(row => row.textContent)`);
  const rows = await fragmentRows();
  assert.equal(rows.length, 2);
  assert.ok(rows.some(text => text.includes('Temporary view')) && rows.some(text => text.includes('Temporary detail view')));
  assert.ok(rows.every(text => !/:item|ABcdefghijklmnop1|OtherMessageId987/.test(text)));
  await manager.evaluate(`[...document.querySelectorAll('#autodetect-cache-list .rule')]
    .find(row => row.textContent.includes('Temporary detail view')).querySelector('button').click()`);
  await until(async () => (await fragmentRows()).length === 1, 'detail is removed without removing its list');
  assert.equal((await request({ type: 'list-autodetect-cache' })).cache[fragmentFixture + '#inbox/:item'], undefined);
  await manager.evaluate("document.querySelector('#cancel-autodetect').click()");
  await fragmentPage.evaluate("location.hash = '#settings'");
  await until(async () => !(await state(fragmentPage)).enabled && await badge(fragmentPage) === '' &&
    await basePaint() === 'rgb(23, 23, 23)', 'dark view in the same document remains authored');
  await fragmentPage.close();
  // Keep the navigation variants foregrounded so Chromium does not batch the
  // late-content fixture's timer behind the detector's bounded recheck.
  await page.send('Page.bringToFront');

  for (const paint of ['dark', 'mixed', 'dark-after-hero', 'bare-after-hero',
    'white-footer-after-hero', 'visible-white-footer', 'dark-after-image-hero', 'dark-after-positioned-image',
    'dark-after-video', 'dark-after-carousel', 'dark-body-tile', 'dark-gradient', 'dark-login-artwork',
    'dark-after-inline-slide', 'dark-under-consent']) {
    const address = await navigate(paint);
    await until(async () => !(await state()).enabled && (await renderer())?.preset === null, paint + ' page stays unchanged');
    const [{ result }] = await browser.inRendererWorld(page, pageLooksLight, [address]);
    assert.equal(result, false, paint + ' source classification');
  }
  for (const paint of ['light-with-media', 'light-with-promo', 'light-with-tall-promo', 'light-with-dialog',
    'light-with-tall-dialog', 'light-after-hero', 'light-after-tall-hero', 'light-after-image-hero', 'light-around-positioned-image',
    'light-after-video', 'light-after-carousel', 'light-body-tile', 'light-gradient',
    'light-login-artwork', 'light-legacy-canvas', 'light-next-to-code', 'late-content',
    'light-after-inline-slide', 'light-under-consent', 'light-with-gutters']) {
    const address = await navigate(paint);
    try {
      await until(async () => (await state()).autodetectUrl === address, paint + ' receives the automatic theme');
    } catch (error) {
      const [{ result }] = await browser.inRendererWorld(page, pageLooksLight, [address]);
      throw new Error(`${error.message}; current source probe: ${result}`, { cause: error });
    }
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 450, deviceScaleFactor: 1, mobile: false });
  for (const variant of ['dark-after-short-carousel', 'dark-after-watermark', 'light-after-short-carousel', 'light-after-watermark']) {
    const address = await navigate(variant);
    if (variant.startsWith('light-')) {
      await until(async () => (await state()).autodetectUrl === address && (await renderer())?.preset === 'chromium',
        variant + ' applies on a short viewport');
    } else {
      await until(async () => !(await state()).enabled && (await renderer())?.preset === null, variant + ' preserves a dark section');
      const [{ result }] = await browser.inRendererWorld(page, pageLooksLight, [address]);
      assert.equal(result, false, variant + ' source classification on a short viewport');
    }
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 360, deviceScaleFactor: 1, mobile: false });
  const shortDarkWatermark = await navigate('dark-after-watermark');
  await until(async () => !(await state()).enabled && (await renderer())?.preset === null, 'dark content below the first screen');
  const [{ result: darkWatermark }] = await browser.inRendererWorld(page, pageLooksLight, [shortDarkWatermark]);
  assert.equal(darkWatermark, false);
  const shortLightWatermark = await navigate('light-after-watermark');
  await until(async () => (await state()).autodetectUrl === shortLightWatermark && (await renderer())?.preset === 'chromium',
    'light content below the first screen');
  for (const width of [2025, 1280]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 1032, deviceScaleFactor: 1.25, mobile: false });
    const darkPanels = await navigate('light-with-dark-panels');
    await until(async () => !(await state()).enabled && (await renderer())?.preset === null, 'unrelated dark panels stay unthemed');
    assert.equal((await browser.inRendererWorld(page, pageLooksLight, [darkPanels]))[0].result, false);
    const codeBlocks = url + '?paint=light-with-code-blocks';
    await request({ type: 'delete-autodetect-cache-entry', address: codeBlocks });
    await navigate('light-with-code-blocks');
    await until(async () => (await state()).autodetectUrl === codeBlocks && (await renderer())?.preset === 'chromium' &&
      await badge() === 'auto' && await page.evaluate("getComputedStyle(document.body).backgroundColor !== 'rgb(248, 250, 252)'"),
    `compact code samples leave the light page eligible at ${width}px`);
    assert.equal((await request({ type: 'list-autodetect-cache' })).cache[codeBlocks]?.decision, 'light');
  }
  await page.send('Emulation.clearDeviceMetricsOverride');
  await navigate('light');
  await until(async () => (await state()).preset === 'chromium', 'Autodetect after navigation');
  await page.send('Page.reload');
  await until(() => page.evaluate("performance.getEntriesByType('navigation')[0]?.type === 'reload' && document.readyState === 'complete'"), 'new document after reload');
  await until(async () => (await renderer())?.preset === 'chromium', 'Autodetect after same-URL reload');

  for (const preset of ['contrast', 'soft', 'chromium']) {
    await save({ enabled: true, preset, emphasizeSeparators: 'high' });
    await until(async () => (await state()).preset === preset && (await renderer())?.preset === preset,
      'Automatic theme changed to ' + preset);
    assert.equal((await state()).emphasizeSeparators, 'high');
  }

  await browser.rule(url, 'soft', 'low');
  await until(async () => (await state()).preset === 'chromium' && (await state()).autodetectUrl, 'Autodetect overlays the saved theme');
  const nativeUrl = server.base + '/fixtures/test.html';
  await browser.rule(nativeUrl, 'native');
  await browser.rule(server.base + '/fixtures/excluded', 'source');
  const nativePage = await browser.open(nativeUrl);
  const automaticPage = await browser.open(server.base + '/cors/autodetect.html');
  await until(async () => (await state(automaticPage)).autodetectUrl, 'unmatched Autodetect active');
  const beforePause = (await request({ type: 'export' })).backup;
  const autoSettings = (await request({ type: 'status' })).autodetect;
  await save({ ...autoSettings, enabled: false });
  await until(async () => !(await state(automaticPage)).enabled && (await state(nativePage)).enabled &&
    (await state()).preset === 'soft' && await badge() === 'on', 'turning Autodetect off restores saved themes');
  await manager.send('Page.reload');
  await until(() => manager.evaluate("Boolean(document.querySelector('#rules .rule:not([data-rule-disabled])') && document.querySelector('#pause-rules:enabled'))"), 'saved rules rendered');
  const pausePaint = () => manager.evaluate(`(() => {
    const card = document.querySelector('#saved-rules-panel');
    const panel = getComputedStyle(card);
    const veil = getComputedStyle(card, '::after');
    const button = getComputedStyle(document.querySelector('#pause-rules'));
    const row = document.querySelector('#rules .rule:not([data-rule-disabled])');
    const badge = row.querySelector('.rule-state');
    return { panel: panel.backgroundColor, edge: panel.borderTopStyle, button: button.backgroundColor,
      veil: veil.content === 'none' ? null : veil.backgroundColor,
      inset: veil.inset, interactive: veil.pointerEvents === 'none',
      resumeAboveVeil: Number(button.zIndex) > Number(veil.zIndex),
      row: getComputedStyle(row).backgroundColor, badge: getComputedStyle(badge).backgroundColor,
      label: badge.textContent };
  })()`);
  const activePaint = await pausePaint();
  await manager.evaluate("document.querySelector('#pause-rules').click()");
  await until(async () => !(await state()).enabled && (await renderer())?.preset === null &&
    !(await state(nativePage)).enabled, 'pause clears saved custom and Native themes');
  assert.equal((await request({ type: 'status' })).rulesPaused, true);
  const pausedPaint = await until(async () => {
    const paint = await pausePaint();
    return paint.edge === 'dashed' && paint.veil === 'rgba(0, 0, 0, 0.45)' && paint;
  }, 'paused panel styling');
  assert.equal(activePaint.veil, null);
  assert.equal(pausedPaint.inset, '0px');
  assert.equal(pausedPaint.interactive, true);
  assert.equal(pausedPaint.resumeAboveVeil, true);
  assert.equal(pausedPaint.panel, activePaint.panel);
  assert.notEqual(pausedPaint.button, activePaint.button);
  assert.equal(pausedPaint.row, activePaint.row);
  assert.equal(pausedPaint.badge, activePaint.badge);
  assert.equal(pausedPaint.label, activePaint.label);
  assert.deepEqual((await request({ type: 'export' })).backup, beforePause);
  await manager.send('Page.reload');
  await until(() => manager.evaluate("document.querySelector('#pause-rules')?.disabled === false"), 'pause button ready after reload');
  assert.equal((await request({ type: 'status' })).rulesPaused, true);
  assert.deepEqual(await pausePaint(), pausedPaint);
  await navigate('light');
  assert.ok(!(await state()).enabled, 'paused saved scope stays unthemed while Autodetect is off');
  await save(autoSettings);
  await until(async () => (await state()).preset === 'chromium' && (await state()).autodetectUrl &&
    (await state(automaticPage)).autodetectUrl, 'Autodetect covers both paused and unmatched light pages');
  const popup = await browser.open('chrome-extension://' + id + '/popup.html');
  await page.send('Page.bringToFront');
  await popup.send('Page.reload');
  const popupStatus = () => popup.evaluate(`['#popup-autodetect-state', '#popup-rules-paused']
    .map(selector => document.querySelector(selector)?.textContent)`);
  await until(async () => (await popupStatus())[0]?.includes('Simulated Native') && (await popupStatus())[1],
    'popup shows both automatic theme and paused rules');
  const currentRuleId = normalizeRule({ url, scope: 'section' }).id;
  await request({ type: 'update', id: currentRuleId, patch: { enabled: false } });
  const recheckUrl = await navigate('popup-recheck');
  await until(async () => !(await state()).enabled && (await renderer())?.preset === null && await page.evaluate(`(() => {
    const load = performance.getEntriesByType('navigation')[0]?.loadEventEnd;
    return load > 0 && performance.now() - load > 1150;
  })()`), 'initial Autodetect checks finish on a dark document');
  await page.evaluate("document.documentElement.classList.add('ready')");
  assert.equal((await browser.inRendererWorld(page, pageLooksLight, [recheckUrl]))[0].result, true);
  assert.equal(await badge(), '');
  await popup.send('Page.reload');
  await until(async () => (await state()).autodetectUrl === recheckUrl && await badge() === 'auto' &&
    (await popupStatus())[0]?.includes('Simulated Native') && (await popupStatus())[1]?.includes('exclusions') &&
    await page.evaluate("getComputedStyle(document.body).backgroundColor !== 'rgb(255, 255, 255)'"),
  'opening the popup rechecks the excluded scope and shows the applied theme');
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 650, deviceScaleFactor: 1, mobile: false });
  for (const [theme, highContrast] of [['light', false], ['dark', false], ['dark', true]]) {
    const appearance = { uiPopupTextScale: 200, uiTheme: theme, uiHighContrast: highContrast };
    await manager.evaluate(`chrome.storage.local.set(${JSON.stringify(appearance)})`);
    await until(() => popup.evaluate(`document.documentElement.dataset.theme === '${theme}' &&
      document.documentElement.hasAttribute('data-high-contrast') === ${highContrast} &&
      document.documentElement.style.fontSize === '200%'`), 'popup appearance');
    assert.ok(await popup.evaluate(`['#popup-autodetect-state','#popup-rules-paused'].every(selector => {
      const { left, right, width } = document.querySelector(selector).getBoundingClientRect();
      return width > 0 && left >= 0 && right <= innerWidth;
    })`), 'Both popup indicators remain readable at large text size');
  }
  await manager.evaluate("chrome.storage.local.set({ uiPopupTextScale: 100, uiTheme: 'system', uiHighContrast: false })");
  await request({ type: 'update', id: currentRuleId, patch: { enabled: true } });
  await save({ ...autoSettings, enabled: false });
  await until(async () => (await popupStatus())[1] === 'Saved rules are paused.' && !(await state()).enabled,
    'turning Autodetect off preserves the manual pause');
  await until(() => manager.evaluate("!document.querySelector('#pause-rules').hasAttribute('aria-disabled')"),
    'manual resume is available after Autodetect is off');
  await manager.evaluate("document.querySelector('#pause-rules').click()");
  await until(async () => (await state()).preset === 'soft' && (await state(nativePage)).enabled, 'resume restores saved themes');
  await until(async () => (await popupStatus()).every(label => label === '') && await badge() === 'on',
    'resume clears both indicators and restores the saved rule badge');
  assert.equal((await request({ type: 'status' })).rulesPaused, false);
  await until(async () => JSON.stringify(await pausePaint()) === JSON.stringify(activePaint), 'resumed panel styling');
  assert.deepEqual(await pausePaint(), activePaint);
  assert.deepEqual((await request({ type: 'export' })).backup, beforePause);
  await automaticPage.close();
  await nativePage.close();
  await browser.rule(url, 'source');
  await until(async () => !(await state()).enabled && (await renderer())?.preset === null, 'explicit exclusion takes precedence');
  const { rules: excludedRules } = await request({ type: 'status' });
  await save(autoSettings);
  await until(async () => (await state()).preset === 'chromium', 'Autodetect applies with the saved exclusion in place');

  await save({ enabled: true, preset: 'native', emphasizeSeparators: 'maximum' });
  await until(async () => {
    const current = await state();
    return current.enabled && current.autodetectUrl && !current.preset && (await renderer())?.preset === null;
  }, 'Native automatic handoff');
  assert.equal((await request({ type: 'status' })).autodetect.emphasizeSeparators, 'maximum');
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 650, height: 650, deviceScaleFactor: 1, mobile: false });
  await until(() => popup.evaluate("document.querySelector('#popup-autodetect:enabled')?.checked"), 'popup reflects manager setting');
  await until(async () => (await popupStatus())[0]?.includes('Native') && await badge() === 'auto', 'automatic Native popup label and badge');
  assert.ok(await popup.evaluate(`(() => {
    const title = document.querySelector('.popup-title-row h1').getBoundingClientRect();
    const toggle = document.querySelector('.popup-autodetect').getBoundingClientRect();
    return toggle.left >= title.right && toggle.top < title.bottom;
  })()`), 'Autodetect belongs beside the popup title at normal scale');
  await popup.evaluate("document.querySelector('#popup-autodetect').focus()");
  await popup.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await popup.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await until(async () => !(await state()).enabled && (await renderer())?.preset === null &&
    await page.evaluate("getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)'"),
  'Disabling Autodetect from popup restores source paint under the exclusion');
  await until(async () => (await popupStatus())[0] === '' && await badge() === '', 'disabled Autodetect clears both indicators');
  assert.deepEqual((await request({ type: 'status' })).autodetect,
    { enabled: false, preset: 'native', emphasizeSeparators: 'maximum', cacheHours: 24 });
  assert.deepEqual((await request({ type: 'status' })).rules, excludedRules);
  await manager.evaluate("chrome.storage.local.set({ uiPopupTextScale: 200 })");
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 650, deviceScaleFactor: 1, mobile: false });
  await popup.send('Page.reload');
  await until(() => popup.evaluate("document.querySelector('#text-scale')?.value === '200%'"), 'popup text scale');
  assert.ok(await popup.evaluate(`(() => {
    const toggle = document.querySelector('.popup-autodetect').getBoundingClientRect();
    return toggle.left >= 0 && toggle.right <= innerWidth && toggle.width > 0;
  })()`), 'Autodetect stays visible at large text size');
  await browser.rule(url, 'native', 'high');
  await page.send('Page.bringToFront');
  await popup.send('Page.reload');
  const popupSeparators = () => popup.evaluate(`(() => {
    const group = document.querySelector('#chromium-separators');
    if (!group) return { ready: false };
    return {
      ready: !document.querySelector('#website-preset').disabled,
      visible: group.getBoundingClientRect().width > 0,
      disabled: [...group.querySelectorAll('input')].every(input => input.matches(':disabled')),
      level: group.querySelector('input:checked').value
    };
  })()`);
  const nativeSeparators = await until(async () => {
    const current = await popupSeparators();
    return current.ready && current.level === 'high' && current;
  }, 'Native popup loads saved separator level');
  assert.equal(nativeSeparators.visible, true);
  assert.equal(nativeSeparators.disabled, true);
  await popup.evaluate("document.querySelector('#website-preset input[value=chromium]').click()");
  await until(async () => {
    const current = await popupSeparators();
    return current.ready && !current.disabled && current.level === 'high';
  }, 'custom theme unlocks the same separator level');
  await popup.evaluate("document.querySelector('#popup-autodetect').click()");
  await until(async () => !(await request({ type: 'status' })).rulesPaused &&
    (await popupStatus())[1]?.includes('Autodetect paused'), 'popup activation pauses saved rules and explains why');
  await manager.evaluate(`(() => {
    const language = document.querySelector('#language');
    language.value = 'es';
    language.dispatchEvent(new Event('change'));
  })()`);
  await until(() => manager.evaluate(`document.querySelector('#search')?.placeholder === 'Buscar por dominio o ruta'`),
    'search hint follows the manager language');
  await manager.send('Page.bringToFront');
  const extraRules = Array.from({ length: 24 }, (_, index) =>
    normalizeRule({ url: `https://example.org/section-${index}`, scope: 'section', enabled: true }));
  await manager.evaluate(`(async () => {
    const { rules } = await chrome.storage.local.get('rules');
    await chrome.storage.local.set({ uiManagerTextScale: 100, rules: [...rules, ...${JSON.stringify(extraRules)}] });
  })()`);
  await manager.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await manager.send('Page.reload');
  await until(() => manager.evaluate("document.querySelectorAll('#rules .rule').length >= 24 && document.querySelector('#saved-rules-panel')?.hasAttribute('data-sticky-filters')"),
    'long rules list with sticky filters').catch(async error => {
      const facts = await manager.evaluate(`({ height: innerHeight,
        toolbar: document.querySelector('.text-size-toolbar')?.getBoundingClientRect().height,
        filters: document.querySelector('#saved-rules-filters')?.getBoundingClientRect().height,
        rows: document.querySelectorAll('#rules .rule').length, status: document.querySelector('#status')?.textContent })`);
      throw Error(error.message + ': ' + JSON.stringify(facts));
    });
  await manager.evaluate(`(() => {
    const filters = document.querySelector('#saved-rules-filters');
    scrollTo(0, scrollY + filters.getBoundingClientRect().top + 250);
  })()`);
  await until(() => manager.evaluate(`(() => {
    const toolbar = document.querySelector('.text-size-toolbar').getBoundingClientRect();
    const filters = document.querySelector('#saved-rules-filters').getBoundingClientRect();
    const heading = document.querySelector('.saved-rules-heading').getBoundingClientRect();
    return Math.abs(filters.top - toolbar.bottom) < 1 && heading.bottom < toolbar.bottom;
  })()`), 'filters stay under the toolbar while the title scrolls away');
  await manager.evaluate("document.querySelector('#rules .rule:nth-child(4) .rule-toggle').scrollIntoView({ block: 'start' })");
  assert.ok(await manager.evaluate(`document.querySelector('#rules .rule:nth-child(4) .rule-toggle').getBoundingClientRect().top >=
    document.querySelector('#saved-rules-filters').getBoundingClientRect().bottom`),
    'A rule action scrolled into view stays below the filters');
  await manager.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 400, deviceScaleFactor: 1, mobile: false });
  await until(() => manager.evaluate("getComputedStyle(document.querySelector('#saved-rules-filters')).position === 'static'"),
    'filters scroll normally in a short viewport');
  console.log(`Autodetect passed on ${browser.version.product} (${process.platform}).`);
} finally {
  try { if (browser) await closeBrowser(browser); }
  finally { await server.close(); }
}
