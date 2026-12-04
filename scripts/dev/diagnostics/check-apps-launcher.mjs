import assert from 'node:assert/strict';
import { launchBrowser, closeBrowser, until } from './browser.mjs';
import { startServer } from './server.mjs';

const server = await startServer();
const url = server.base + '/fixtures/diagnostics/apps-launcher-favorites.html';
let browser;
try {
  browser = await launchBrowser();
  for (const theme of ['chromium', 'soft', 'contrast']) {
    await browser.rule(url, theme);
    const page = await browser.open(url);
    const readPaint = `(() => {
      const read = selector => {
        const node = document.querySelector(selector);
        const style = getComputedStyle(node);
        return [style.backgroundColor, style.color, style.fill, style.filter, style.backgroundPosition];
      };
      return ['.launcher', '.favorites', 'button', 'button svg path', '.public-grid a', '.sprite'].map(read);
    })()`;
    let previous, stableSince;
    const before = await until(async () => {
      const paint = await page.evaluate(readPaint).catch(() => null);
      const guarded = await page.evaluate("document.querySelector('.launcher')?.hasAttribute('data-native-dark-mode-transition')");
      if (!guarded || !paint || ['rgb(233, 238, 246)', 'rgba(0, 0, 0, 0)'].includes(paint[0][0])) return false;
      const current = JSON.stringify(paint);
      if (current !== previous) {
        previous = current;
        stableSince = performance.now();
      }
      return performance.now() - stableSince >= 150 && paint;
    }, `${theme} launcher darkened`);
    const result = await page.evaluate(`new Promise(resolve => {
      const attributes = ['data-native-dark-mode-paint', 'data-native-dark-mode-transition'];
      const nodes = [...document.querySelectorAll('.launcher, .launcher *')];
      const owners = nodes.filter(node => node.hasAttribute(attributes[0]));
      const transitions = owners.filter(node => node.hasAttribute(attributes[1]));
      const control = document.getElementById('unpainted-control');
      control.setAttribute(attributes[0], 'unowned');
      for (const node of [...owners, control]) for (const name of attributes) node.removeAttribute(name);
      requestAnimationFrame(() => resolve({
        paint: ${readPaint},
        restored: owners.every(node => node.hasAttribute(attributes[0])) &&
          transitions.every(node => node.hasAttribute(attributes[1])),
        controlUnthemed: !control.hasAttribute(attributes[0])
      }));
    })`);
    assert.ok(result.restored, `${theme}: owned paint markers must survive attribute removal`);
    assert.ok(result.controlUnthemed);
    assert.deepEqual(result.paint, before, `${theme}: first frame after attribute removal changed paint`);
    assert.deepEqual(result.paint.at(-1).slice(3), ['none', '0px -58px']);
    await browser.rule(url, 'source');
    await until(() => page.evaluate(`!document.querySelector('[data-native-dark-mode-paint],[data-native-dark-mode-transition]') &&
      getComputedStyle(document.querySelector('.launcher')).backgroundColor === 'rgb(233, 238, 246)'`), `${theme} source restored`);
    await page.close();
  }
  console.log(`Apps launcher paint retention passed in ${browser.version.product} on ${process.platform}.`);
} finally {
  await closeBrowser(browser);
  await server.close();
}
