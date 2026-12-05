import assert from 'node:assert/strict';
import { launchBrowser, closeBrowser, until } from './browser.mjs';
import { startServer } from './server.mjs';
import { decodeScreenshotPng } from './png-pixels.mjs';

const server = await startServer();
let browser;
try {
  browser = await launchBrowser();
  const address = server.base + '/fixtures/diagnostics/site-image-dimming.html';
  const page = await browser.open(address);
  const other = await browser.open(address.replace('127.0.0.1', 'localhost'));
  const [{ result: extensionId }] = await browser.inRendererWorld(page, () => chrome.runtime.id);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
  const popup = await browser.open('chrome-extension://' + extensionId + '/popup.html');
  const legacyKey = 'dimImages:' + new URL(address).host;
  await popup.evaluate(`chrome.storage.local.set({ [${JSON.stringify(legacyKey)}]: { enabled: true, amount: 80 } })`);
  await page.send('Page.bringToFront');
  await popup.send('Page.reload');
  const toggleReady = () => popup.evaluate("document.querySelector('#popup-dim-images')?.disabled === false");
  await until(toggleReady, 'global image dimmer is ready');
  const toggleChecked = () => popup.evaluate("document.querySelector('#popup-dim-images').checked");
  const toggle = () => popup.evaluate("document.querySelector('#popup-dim-images').click()");
  const sliderDisabled = () => popup.evaluate("document.getElementById('popup-dim-images-amount').disabled");
  const headerLayout = () => popup.evaluate(`['.popup-title-row h1', '#popup-rule-state', '.popup-image-dimming',
    '#popup-dim-images-amount', '.popup-site-row'].map(selector => {
    const {x,y,width,height} = document.querySelector(selector).getBoundingClientRect();
    return [x,y,width,height];
  })`);
  const sliderAmount = () => popup.evaluate("document.getElementById('popup-dim-images-amount').valueAsNumber");
  const measure = (view = page) => view.evaluate(`(() => {
    if (!document.getElementById('photo')) return null;
    const filter = id => getComputedStyle(document.getElementById(id)).filter;
    return [filter('photo'), filter('filtered'), filter('video'), filter('icon'), getComputedStyle(document.body).backgroundColor];
  })()`);
  const source = ['none', 'grayscale(0.2)', 'grayscale(0.4)', 'none', 'rgb(32, 33, 36)'];
  const dimmed = ['brightness(0.65)', 'grayscale(0.2) brightness(0.65)', 'grayscale(0.4) brightness(0.65)', ...source.slice(3)];
  const matches = async (expected, view = page) => JSON.stringify(await measure(view)) === JSON.stringify(expected);
  await until(() => page.evaluate("document.getElementById('photo')?.naturalWidth === 240"), 'fixture image has loaded');
  await until(() => page.evaluate("document.getElementById('video')?.readyState >= 2"), 'fixture video has a decoded frame');
  const points = await page.evaluate(`['photo', 'icon', 'video'].map(id => {
    const box = document.getElementById(id).getBoundingClientRect();
    return [Math.floor(box.left + box.width / 4), Math.floor(box.top + box.height / 2)];
  })`);
  const pixelsAtPoints = async () => {
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    const { width, pixels } = decodeScreenshotPng(Buffer.from(data, 'base64'));
    return points.map(([x, y]) => pixels[4 * (y * width + x)]);
  };
  assert.equal(await toggleChecked(), false);
  assert.equal(await sliderAmount(), 35, 'an earlier site opt-in does not enable dimming globally');
  assert.equal(await sliderDisabled(), true);
  const disabledLayout = await headerLayout();
  assert.ok(disabledLayout[3][2] > 0, 'the disabled slider remains visible');
  assert.deepEqual(await measure(), source);
  const before = await pixelsAtPoints();
  assert.ok(before.every(value => value >= 245), 'original photo, video and icon have bright pixels');
  await toggle();
  await until(() => matches(dimmed), 'large images and video dim while the icon and site colors stay unchanged');
  await other.send('Page.bringToFront');
  await until(() => matches(dimmed, other), 'another host receives the same global setting');
  await page.send('Page.bringToFront');
  await until(toggleReady, 'dimming choice was saved');
  assert.equal(await toggleChecked(), true);
  assert.equal(await sliderDisabled(), false);
  assert.deepEqual(await headerLayout(), disabledLayout, 'toggling dimming does not move the header or slider');
  assert.equal(await sliderAmount(), 35);
  const after = await pixelsAtPoints();
  assert.ok(Math.abs(after[0] - before[0] * .65) <= 1, 'photo pixels dim to the expected level');
  assert.equal(after[1], before[1], 'icon pixels stay unchanged');
  assert.ok(Math.abs(after[2] - before[2] * .65) <= 1, 'video pixels dim to the expected level');
  await popup.evaluate(`(() => {
    const slider = document.getElementById('popup-dim-images-amount');
    for (const amount of [50, 25, 70]) {
      slider.value = amount;
      slider.dispatchEvent(new Event('input'));
    }
  })()`);
  const stronger = ['brightness(0.3)', 'grayscale(0.2) brightness(0.3)', 'grayscale(0.4) brightness(0.3)', ...source.slice(3)];
  await until(() => matches(stronger), 'last slider input updates live, before change or blur');
  assert.equal(await popup.evaluate("document.getElementById('popup-dim-images-amount').getAttribute('aria-valuetext')"), '70%');
  const strongerPixels = await pixelsAtPoints();
  assert.ok(Math.abs(strongerPixels[0] - before[0] * .3) <= 1, 'photo pixels follow the new level');
  assert.equal(strongerPixels[1], before[1], 'icon stays unchanged at a new level');
  assert.ok(Math.abs(strongerPixels[2] - before[2] * .3) <= 1, 'video pixels follow the new level');

  await page.evaluate(`(() => {
    const image = document.createElement('img');
    image.id = 'late';
    image.width = 240;
    image.height = 180;
    image.src = 'site-image-dimming.svg';
    document.querySelector('section').append(image);
  })()`);
  const lateFilter = () => page.evaluate("getComputedStyle(document.getElementById('late')).filter");
  await until(async () => await lateFilter() === stronger[0], 'late image uses the adjusted level');
  await page.evaluate("document.getElementById('late').width = 28");
  await until(async () => await lateFilter() === 'none', 'image below the size threshold restores its original brightness');
  await page.evaluate(`(() => {
    const video = document.createElement('video');
    video.id = 'late-video';
    video.width = 48;
    video.height = 36;
    video.muted = true;
    video.srcObject = document.getElementById('video').srcObject;
    document.querySelector('section').append(video);
    void video.play();
  })()`);
  const lateVideoFilter = () => page.evaluate("getComputedStyle(document.getElementById('late-video')).filter");
  await until(async () => await lateVideoFilter() === stronger[0], 'late small video uses the adjusted level');
  await page.evaluate("document.getElementById('late-video').hidden = true");
  await until(async () => await lateVideoFilter() === 'none', 'hidden video releases the dimming animation');
  await page.evaluate("document.getElementById('late-video').hidden = false");
  await until(async () => await lateVideoFilter() === stronger[0], 'shown video receives the dimming animation again');

  const embeddedAddress = address.replace('127.0.0.1', 'localhost') + '?embed';
  await page.evaluate(`(() => {
    const frame = document.createElement('iframe');
    frame.src = ${JSON.stringify(embeddedAddress)};
    document.body.append(frame);
  })()`);
  const embeddedPaint = async () => {
    const frames = await browser.inRendererWorld(page, () => {
      if (window === window.top) return null;
      const video = document.getElementById('video'), photo = document.getElementById('photo');
      return video && photo ? [getComputedStyle(video).filter, getComputedStyle(photo).filter] : null;
    }, [], null).catch(() => []);
    return frames.find(frame => frame.result)?.result;
  };
  await until(async () => JSON.stringify(await embeddedPaint()) === JSON.stringify([stronger[2], source[0]]),
    'a video in an embedded frame dims while embedded images keep their existing behavior');
  const sibling = await browser.open(address + '?other-view');
  await until(() => matches(stronger, sibling), 'a new tab uses the saved global level');
  await other.send('Page.bringToFront');
  await popup.send('Page.reload');
  await until(toggleReady, 'popup is ready for the other site');
  assert.equal(await toggleChecked(), true);
  assert.equal(await sliderAmount(), 70);
  await until(() => matches(stronger, other), 'other site uses the adjusted level');
  await sibling.send('Page.bringToFront');
  await popup.send('Page.reload');
  await until(toggleReady, 'popup is ready for the original site');
  assert.equal(await toggleChecked(), true);
  assert.equal(await sliderAmount(), 70);
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 544, height: 650, deviceScaleFactor: 1, mobile: false });
  const layout = await popup.evaluate(`(() => {
    const toggle = document.querySelector('.popup-image-dimming').getBoundingClientRect();
    const slider = document.getElementById('popup-dim-images-amount').getBoundingClientRect();
    const output = document.getElementById('popup-dim-images-value').getBoundingClientRect();
    const switchBox = document.getElementById('popup-dim-images').getBoundingClientRect();
    const label = document.querySelector('.popup-image-dimming > span').getBoundingClientRect();
    const title = document.querySelector('.popup-title-row').getBoundingClientRect();
    const heading = title.x;
    const ruleState = document.getElementById('popup-rule-state');
    const badge = ruleState.getBoundingClientRect();
    const site = document.querySelector('.popup-site-row').getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const inset = parseFloat(getComputedStyle(document.querySelector('.popup-main')).paddingInlineStart);
    const center = box => (box.top + box.bottom) / 2;
    return { belowTitle: toggle.top >= title.bottom && Math.abs(toggle.left - heading) <= 1,
      emptyRulesAtRight: ruleState.textContent === 'No saved rule for this scope' && badge.width > 0 &&
        Math.abs(badge.right - title.right) <= 1,
      bottomGap: (site.top - toggle.bottom) / rem,
      inset: inset / rem, sliderWidth: slider.width / rem,
      inline: slider.left > toggle.right && output.left >= slider.right &&
        [switchBox, label, output].every(box => Math.abs(center(slider) - center(box)) <= 1.25) };
  })()`);
  assert.ok(layout.inline && layout.belowTitle && layout.emptyRulesAtRight && layout.bottomGap >= 0 &&
    layout.inset <= .875 && layout.sliderWidth >= 6,
  `the switch, slider and percentage sit below the title, with the rule badge to the right: ${JSON.stringify(layout)}`);
  await popup.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 650, deviceScaleFactor: 1, mobile: false });
  assert.ok(await popup.evaluate(`(() => {
    document.documentElement.style.fontSize = '32px';
    const input = document.getElementById('popup-dim-images-amount');
    input.focus();
    const box = input.getBoundingClientRect();
    return document.activeElement === input && box.left >= 0 && box.right <= innerWidth;
  })()`), 'the dimmer stays in the popup and can receive keyboard focus at 200% text size');
  const unsupported = await browser.open('about:blank');
  await unsupported.send('Page.bringToFront');
  await popup.send('Page.reload');
  await until(toggleReady, 'global dimmer remains available on an unsupported tab');
  assert.equal(await toggleChecked(), true);
  await toggle();
  await until(async () => await matches(source) && await matches(source, sibling) && await matches(source, other),
    'turning dimming off from an unsupported tab restores the open sites');
  await until(async () => JSON.stringify(await embeddedPaint()) === JSON.stringify([source[2], source[0]]),
    'turning dimming off restores the embedded video');
  await until(toggleReady, 'off setting saved');
  await sibling.send('Page.bringToFront');
  await popup.send('Page.reload');
  await until(toggleReady, 'reopened popup is ready with dimming off');
  assert.equal(await sliderDisabled(), true);
  assert.equal(await sliderAmount(), 70, 'saved level is retained while dimming is off');
  await toggle();
  await until(() => matches(stronger, sibling), 're-enabling restores the previously selected level on the active tab');
  await page.send('Page.bringToFront');
  await until(() => matches(stronger), 'returning to the background tab restores the selected level');

  console.log(`Global image and video dimming passed on ${browser.version.product} (${process.platform}).`);
} finally {
  try { await closeBrowser(browser); } finally { await server.close(); }
}
