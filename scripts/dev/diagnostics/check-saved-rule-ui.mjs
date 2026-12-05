import assert from 'node:assert/strict';
import { normalizeRule } from '../../../extension/rules.js';
import { launchBrowser, closeBrowser, until } from './browser.mjs';
import { startServer } from './server.mjs';

const server = await startServer();
let browser;
try {
  browser = await launchBrowser();
  const url = server.base + '/fixtures/diagnostics/autodetect-fragment-views.html';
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
  const renderer = async () => (await browser.rendererIdentity(page)).observed;
  await browser.rule(url, 'chromium', 'low');
  await until(async () => await badge() === 'on' && (await renderer())?.preset === 'chromium', 'custom saved rule applies');
  const documentTime = await page.evaluate('performance.timeOrigin');
  await page.evaluate('sampleNextTabActivation()');
  await manager.send('Page.bringToFront');
  await until(() => page.evaluate('document.hidden'), 'saved-rule tab is in the background');
  await page.send('Page.bringToFront');
  const frames = await until(() => page.evaluate('activationFrames.length === 6 && activationFrames'),
    'visible frames after restoring the saved-rule tab');
  assert.equal(await page.evaluate('performance.timeOrigin'), documentTime, 'returning to the tab preserves the document');
  assert.equal(await badge(), 'on', 'returning to the tab preserves the saved-rule badge');
  assert.ok(frames.every(([visibility, fill]) => visibility === 'visible' && fill === 'rgb(18, 18, 18)'),
    `Returning to the saved-rule tab presented light paint: ${JSON.stringify(frames)}`);
  const readingPanel = server.base + '/fixtures/diagnostics/translucent-reading-panel.html';
  await browser.rule(readingPanel, 'chromium');
  const panel = await browser.open(readingPanel + '?paint=contrast-labels');
  const rowPaint = () => panel.evaluate(`(() => {
    const row = document.querySelector('.contrast-row');
    return row && [...row.children].map(node => getComputedStyle(node).webkitTextFillColor);
  })()`);
  const ink = await until(async () => {
    const colors = await rowPaint();
    return colors && colors[2] !== 'rgb(32, 33, 36)' && colors;
  }, 'saved rule adapts the reading panel');
  assert.equal(ink[0], ink[2], 'fixed dark fill follows the converted text color');
  assert.equal(ink[3], 'rgba(0, 0, 0, 0)', 'intentional transparent fill remains transparent');
  await panel.evaluate(`document.querySelector('.fixed-ink').replaceWith(
    Object.assign(document.createElement('span'), { className: 'fixed-ink', textContent: 'New sender' }))`);
  await until(async () => JSON.stringify(await rowPaint()) === JSON.stringify(ink), 'replacement label keeps readable paint');
  await panel.close();
  await browser.rule(url, 'soft', 'low');
  await until(async () => (await renderer())?.preset === 'soft', 'soft saved rule applies');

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
  await until(() => manager.evaluate("document.querySelector('#open-rule-defaults')?.disabled === false"), 'Rule defaults button ready');
  assert.ok(await manager.evaluate(`['#open-rule-defaults', '#pause-rules'].every(selector => {
    const { left, right, width } = document.querySelector(selector).getBoundingClientRect();
    return left >= 0 && right <= innerWidth && width > 0;
  })`), 'Manager settings buttons fit at large text size');
  await manager.evaluate("document.querySelector('#open-rule-defaults').click()");
  await until(() => manager.evaluate("document.querySelector('#rule-defaults').open"), 'rule defaults dialog opens');
  const settingsHeader = await manager.evaluate(`(() => {
    const header = document.querySelector('#rule-defaults .settings-dialog-header');
    const title = header.querySelector('h2').getBoundingClientRect();
    const button = header.querySelector('button').getBoundingClientRect();
    const body = header.nextElementSibling.getBoundingClientRect();
    return { centerOffset: Math.abs((title.top + title.bottom - button.top - button.bottom) / 2),
      gap: body.top - button.bottom, minGap: .75 * parseFloat(getComputedStyle(document.documentElement).fontSize),
      hitSize: Math.min(button.width, button.height) };
  })()`);
  assert.ok(settingsHeader.centerOffset <= 1 && settingsHeader.gap >= settingsHeader.minGap - 1 && settingsHeader.hitSize >= 44,
    'rule defaults close button keeps its spacing and target size');
  await manager.evaluate("document.querySelector('#default-scope input[value=section]').click()");
  const dismissals = [
    "document.querySelector('#cancel-rule-defaults').click()",
    "document.querySelector('#close-rule-defaults').click()",
    "document.querySelector('#rule-defaults').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 0, clientY: 0 }))",
    "document.querySelector('#rule-defaults').dispatchEvent(new Event('cancel', { cancelable: true }))"
  ];
  for (const [index, dismiss] of dismissals.entries()) {
    await manager.evaluate(dismiss);
    await until(() => manager.evaluate("document.querySelector('#discard-settings-dialog').open"), 'unsaved defaults warning');
    assert.equal(await manager.evaluate("document.activeElement.value"), 'keep');
    const choice = index === dismissals.length - 1 ? 'discard' : 'keep';
    await manager.evaluate(`new Promise(resolve => {
      const warning = document.querySelector('#discard-settings-dialog');
      warning.addEventListener('close', () => resolve(true), { once: true });
      warning.querySelector('button[value=${choice}]').click();
    })`);
  }
  await until(() => manager.evaluate("!document.querySelector('#rule-defaults').open"), 'unsaved defaults discarded');
  await manager.evaluate("chrome.storage.local.set({ uiManagerTextScale: 100 })");
  await manager.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const nativeUrl = server.base + '/fixtures/test.html';
  await browser.rule(nativeUrl, 'native');
  await browser.rule(server.base + '/fixtures/excluded', 'source');
  const nativePage = await browser.open(nativeUrl);
  const beforePause = (await request({ type: 'export' })).backup;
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

  const popup = await browser.open('chrome-extension://' + id + '/popup.html');
  await page.send('Page.bringToFront');
  await popup.send('Page.reload');
  const popupState = () => popup.evaluate("document.querySelector('#popup-rule-state')?.textContent");
  const pausedNotice = () => popup.evaluate("document.querySelector('#popup-rules-paused')?.textContent");
  await until(async () => await popupState() === 'Enabled' && await pausedNotice() === 'Saved rules are paused.',
    'the enabled rule and global pause are both visible');
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 544, height: 650, deviceScaleFactor: 1, mobile: false });
  assert.ok(await popup.evaluate(`(() => {
    const toolbar = document.querySelector('.text-size-toolbar');
    const actions = toolbar.querySelectorAll('#manage-extension, #manage, .appearance-menu summary');
    return actions.length === 3 && [...actions].every(action => {
      const {width,height} = action.getBoundingClientRect();
      return width >= 44 && height >= 44;
    });
  })()`), 'the top toolbar contains all three accessible actions');
  await popup.send('Page.bringToFront');
  for (const [preceding, selector, label] of [
    ['#text-larger', '#manage-extension', 'Manage extension'],
    ['#manage', '.appearance-menu summary', 'Appearance']
  ]) {
    await popup.evaluate(`document.querySelector(${JSON.stringify(preceding)}).focus()`);
    await popup.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
    const {nodes} = await popup.send('Accessibility.getFullAXTree');
    assert.ok(nodes.some(node => node.name?.value === label && !node.ignored &&
      ['button','DisclosureTriangle'].includes(node.role?.value)), label + ' has an accessible name');
    assert.ok(await popup.evaluate(`(() => {
      const control = document.querySelector(${JSON.stringify(selector)});
      const tooltip = document.getElementById(control.getAttribute('aria-labelledby'));
      return document.activeElement === control && getComputedStyle(tooltip).visibility === 'visible';
    })()`), label + ' shows a tooltip on keyboard focus');
    await popup.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
    assert.ok(await popup.evaluate(`getComputedStyle(document.getElementById(document.activeElement.getAttribute('aria-labelledby'))).visibility === 'hidden'`),
      label + ' tooltip dismisses with Escape');
  }
  await popup.send('Input.dispatchKeyEvent', {type:'keyDown', key:' ', code:'Space', text:' ', windowsVirtualKeyCode:32});
  await popup.send('Input.dispatchKeyEvent', {type:'keyUp', key:' ', code:'Space', windowsVirtualKeyCode:32});
  await until(() => popup.evaluate("document.querySelector('.appearance-menu').open"), 'the Appearance icon opens its original menu with the keyboard');
  await popup.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  assert.ok(await popup.evaluate("!document.querySelector('.appearance-menu').open && document.activeElement.matches('.appearance-menu summary')"),
    'Escape closes the Appearance menu and retains focus on its icon');
  await page.send('Page.bringToFront');
  const readBadgeLayout = () => popup.evaluate(`(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
    return {row:box('.popup-title-row'),title:box('.popup-title-row h1'),badge:box('#popup-rule-state')};
  })()`);
  const assertBadgeAtRight = async state => {
    const {row,title,badge} = await readBadgeLayout();
    assert.ok(badge.left >= title.right && badge.top < title.bottom && badge.bottom > title.top &&
      Math.abs(badge.right - row.right) <= 1, `the ${state} badge sits at the right of the title`);
  };
  await assertBadgeAtRight('enabled');
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 650, deviceScaleFactor: 1, mobile: false });
  for (const [theme, highContrast] of [['light', false], ['dark', false], ['dark', true]]) {
    const appearance = { uiPopupTextScale: 200, uiTheme: theme, uiHighContrast: highContrast };
    await manager.evaluate(`chrome.storage.local.set(${JSON.stringify(appearance)})`);
    await until(() => popup.evaluate(`document.documentElement.dataset.theme === '${theme}' &&
      document.documentElement.hasAttribute('data-high-contrast') === ${highContrast} &&
      document.documentElement.style.fontSize === '200%'`), 'popup appearance');
    assert.ok(await popup.evaluate(`['#popup-rule-state','#popup-rules-paused','#manage-extension','#manage','.appearance-menu summary',
      '#popup-dim-images-amount'].every(selector => {
      const { left, right, width } = document.querySelector(selector).getBoundingClientRect();
      return width > 0 && left >= 0 && right <= innerWidth;
    })`), 'Popup actions, indicators and slider stay within the viewport at large text size');
  }
  await manager.evaluate("chrome.storage.local.set({ uiPopupTextScale: 100, uiTheme: 'system', uiHighContrast: false })");

  await manager.evaluate("document.querySelector('#pause-rules').click()");
  await until(async () => (await state()).preset === 'soft' && (await state(nativePage)).enabled, 'resume restores saved themes');
  await until(async () => await pausedNotice() === '' && await badge() === 'on', 'resume clears the pause notice');
  assert.equal((await request({ type: 'status' })).rulesPaused, false);
  await until(async () => JSON.stringify(await pausePaint()) === JSON.stringify(activePaint), 'resumed panel styling');
  assert.deepEqual((await request({ type: 'export' })).backup, beforePause);
  await nativePage.close();
  await browser.rule(url, 'source');
  await until(async () => !(await state()).enabled && (await renderer())?.preset === null, 'explicit exclusion takes precedence');
  await popup.send('Page.reload');
  await until(async () => await popupState() === 'Disabled', 'excluded rule shows a disabled badge');
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 544, height: 650, deviceScaleFactor: 1, mobile: false });
  await assertBadgeAtRight('disabled');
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
  console.log(`Saved rules and popup passed on ${browser.version.product} (${process.platform}).`);
} finally {
  try { if (browser) await closeBrowser(browser); }
  finally { await server.close(); }
}
