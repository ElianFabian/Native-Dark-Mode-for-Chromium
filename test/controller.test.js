import test from 'node:test';
import assert from 'node:assert/strict';
import { DarkModeController } from '../extension/controller.js';

function fixture({ commandError, attachError, scriptLoaded = true, staleScript = false, themeApplied = true, url = 'https://example.org/' } = {}) {
  const data = {};
  const calls = [];
  const api = {
    storage: { session: {
      get: async key => ({ [key]: data[key] }),
      set: async value => Object.assign(data, value)
    } },
    action: { getBadgeText: async () => 'auto', setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    tabs: {
      get: async () => ({ url }),
      sendMessage: async (...args) => {
        calls.push(['message', ...args]);
        if (!scriptLoaded) throw new Error('Could not establish connection. Receiving end does not exist.');
        return staleScript ? undefined : themeApplied;
      }
    },
    scripting: {
      executeScript: async details => {
        calls.push(['inject', details]);
        scriptLoaded = true;
        staleScript = false;
      }
    },
    debugger: {
      attach: async (...args) => { calls.push(['attach', ...args]); if (attachError) throw new Error(attachError); },
      detach: async (...args) => { calls.push(['detach', ...args]); },
      sendCommand: async (...args) => { calls.push(['command', ...args]); if (commandError) throw new Error(commandError); }
    }
  };
  const controller = new DarkModeController(api);
  const apply = (tabId, enabled, automatic = false) => controller.reconcile(tabId, () => ({ enabled }), automatic);
  return { api, controller, apply, calls };
}

test('enables the filter, clears the override and detaches when disabled', async () => {
  const { controller, apply, calls } = fixture();
  assert.equal((await apply(7, true)).enabled, true);
  assert.equal((await apply(7, false)).enabled, false);
  assert.deepEqual(calls, [
    ['attach', { tabId: 7 }, '1.3'],
    ['command', { tabId: 7 }, 'Emulation.setAutoDarkModeOverride', { enabled: true }],
    ['command', { tabId: 7 }, 'Emulation.setAutoDarkModeOverride', {}],
    ['detach', { tabId: 7 }]
  ]);
});

test('a theme the page could not apply is not reported active', async () => {
  const { controller } = fixture({ themeApplied: false });
  await assert.rejects(controller.reconcile(7, () => ({ enabled: true, preset: 'soft' }), false),
    /could not be applied/);
  assert.deepEqual(await controller.read(7), { enabled: false });
});

test('Autodetect can apply a custom theme after a Native attach error', async () => {
  const { controller } = fixture({ attachError: 'Debugger unavailable' });
  const autodetect = { enabled: true, autodetectUrl: 'https://example.org/', probe: async () => true };
  assert.match((await controller.reconcile(7, () => autodetect, true)).error, /Debugger unavailable/);
  const state = await controller.reconcile(7, () => ({ ...autodetect, preset: 'soft' }), true);
  assert.equal(state.enabled, true);
  assert.equal(state.preset, 'soft');
  assert.equal(state.error, undefined);
});

test('restores a missing automatic badge on reconciliation and tab activation', async () => {
  const { api, controller, calls } = fixture();
  const address = 'https://example.org/';
  let badge = '';
  let badgeWrites = 0;
  api.action.getBadgeText = async () => badge;
  api.action.setBadgeText = async ({ text }) => { badge = text; badgeWrites++; };
  const apply = () => controller.reconcile(7, () => ({ enabled: true, preset: 'soft', autodetectUrl: address }), true);
  await apply();
  badge = '';
  await apply();
  assert.equal(badge, 'auto');
  assert.equal(badgeWrites, 2);

  badge = '';
  calls.length = 0;
  api.tabs.get = async () => ({ url: address + 'other', status: 'complete' });
  await controller.tabActivated(7);
  assert.equal(badge, '');
  api.tabs.get = async () => ({ url: address, status: 'complete' });
  await controller.tabActivated(7);
  await controller.tabActivated(7);
  assert.equal(badge, 'auto');
  assert.equal(badgeWrites, 3);
  assert.deepEqual(calls, []);
});

test('intense background attenuation applies only to a Simulated Native rule that opts in', async () => {
  const {controller, calls} = fixture();
  const reconcile = (preset, attenuation) => controller.reconcile(7,
    () => ({enabled:true,preset,attenuateIntenseBackgrounds:attenuation}), false);
  for (const [preset, setting, expected] of [
    ['chromium',undefined,undefined], ['chromium',true,true],
    ['chromium',false,undefined], ['soft',true,undefined]
  ]) {
    calls.length = 0;
    const state = await reconcile(preset, setting);
    assert.equal(state.attenuateIntenseBackgrounds, expected);
    const messages = calls.filter(([action]) => action === 'message');
    assert.equal(messages.length, 2);
    for (const [, , message] of messages) assert.equal(message.attenuateIntenseBackgrounds, expected);
  }
});

test('keeps the outgoing theme until the incoming renderer is ready', async () => {
  const { controller, apply, calls } = fixture();
  await apply(7, true);
  const custom = preset => controller.reconcile(7, () => ({ enabled: true, preset }), false);
  assert.deepEqual(await custom('soft'), { enabled: true, preset: 'soft' });
  assert.deepEqual(await custom('contrast'), { enabled: true, preset: 'contrast' });
  assert.deepEqual(await custom('chromium'), { enabled: true, preset: 'chromium' });
  assert.deepEqual(await apply(7, true), { enabled: true });
  assert.deepEqual(calls.map(([type]) => type), [
    'attach', 'command', 'message', 'message', 'command', 'detach',
    'message', 'message', 'message', 'message', 'attach', 'command', 'message'
  ]);
  assert.deepEqual(calls[2][2], { type: 'apply-website-preset-v4', preset: 'soft', immediate: true, iconCdnOrigin: null });
  assert.deepEqual(calls.filter(([type]) => type === 'message').map(([, , message]) => message.preset),
    ['soft', 'soft', 'contrast', 'contrast', 'chromium', 'chromium', undefined]);
  assert.ok(calls.filter(([, , message]) => message?.preset === 'chromium')
    .every(([, , message]) => message.type === 'apply-website-preset-v4'));
});

test('shares the icon CDN grant and its revocation only with the top frame', async () => {
  const { controller, calls } = fixture();
  const currentRule = { enabled: true, preset: 'chromium', iconCdnOrigin: 'https://cdn.example.org' };
  await controller.reconcile(7, () => currentRule, false);
  delete currentRule.iconCdnOrigin;
  await controller.reconcile(7, () => currentRule, false);
  assert.equal(calls[0][2].iconCdnOrigin, 'https://cdn.example.org');
  assert.deepEqual(calls[0][3], { frameId: 0 });
  assert.equal(Object.hasOwn(calls[1][2], 'iconCdnOrigin'), false);
  assert.equal(calls[2][2].iconCdnOrigin, null);
  assert.deepEqual(calls[2][3], { frameId: 0 });
  assert.equal(Object.hasOwn(calls[3][2], 'iconCdnOrigin'), false);
});

test('a failed replacement clears the custom theme and releases the native debugger', async () => {
  const { controller, apply, calls } = fixture({ themeApplied: false });
  await apply(7, true);
  const state = await controller.reconcile(7, () => ({ enabled: true, preset: 'contrast' }), false);
  assert.equal(state.enabled, false);
  assert.match(state.error, /could not be applied/);
  assert.deepEqual(calls.map(([type]) => type), ['attach', 'command', 'message', 'message', 'command', 'detach']);
});

test('keeps the custom theme when Native cannot attach', async () => {
  const { controller, apply, calls } = fixture({ attachError: 'Debugger unavailable' });
  await controller.reconcile(7, () => ({ enabled: true, preset: 'soft' }), false);
  assert.deepEqual(await apply(7, true), { enabled: true, preset: 'soft', error: 'Debugger unavailable' });
  assert.ok(calls.filter(([type]) => type === 'message').every(([, , message]) => message.preset === 'soft'));
});

test('disabling a custom preset clears the frame styles without attaching a debugger', async () => {
  const { controller, apply, calls } = fixture();
  await controller.reconcile(7, () => ({ enabled: true, preset: 'soft' }), false);
  await controller.disconnected(7, 'canceled_by_user');
  assert.deepEqual(await controller.read(7), { enabled: true, preset: 'soft' });
  assert.deepEqual(await apply(7, false), { enabled: false });
  assert.deepEqual(calls.map(([type]) => type), ['message', 'message', 'message']);
});

test('loads the custom theme script when the tab was already open', async () => {
  const { controller, calls } = fixture({ scriptLoaded: false });
  await controller.reconcile(7, () => ({ enabled: true, preset: 'chromium' }), false);
  assert.deepEqual(calls.map(([type]) => type), ['message', 'inject', 'message', 'message']);
  assert.deepEqual(calls[1][1], { target: { tabId: 7, allFrames: true },
    files: ['chromium-colors.js', 'image-contrast.js', 'website-theme.js'] });
});

test('replaces an older script that cannot acknowledge the current theme message', async () => {
  const { controller, calls } = fixture({ staleScript: true });
  await controller.reconcile(7, () => ({ enabled: true, preset: 'soft' }), false);
  assert.deepEqual(calls.map(([type]) => type), ['message', 'inject', 'message', 'message']);
});

test('an unavailable method releases the connection and reports the error', async () => {
  const { controller, apply, calls } = fixture({ commandError: 'Method not found' });
  const result = await apply(7, true);
  assert.equal(result.enabled, false);
  assert.match(result.error, /Method not found/);
  assert.equal(calls.at(-1)[0], 'detach');
});

test('does not detach another tool when attach fails', async () => {
  const { controller, apply, calls } = fixture({ attachError: 'Another debugger is already attached' });
  assert.equal((await apply(7, true)).enabled, false);
  assert.equal(calls.length, 1);
});

test('canceling prevents reconnection on navigation', async () => {
  const { controller, apply, calls } = fixture();
  await apply(7, true);
  await controller.disconnected(7, 'canceled_by_user');
  const count = calls.length;
  await apply(7, true, true);
  assert.equal(calls.length, count);
  assert.equal((await controller.read(7)).enabled, false);
});

test('reload reapplies without attaching again and leaves other tabs disabled', async () => {
  const { controller, apply, calls } = fixture();
  await apply(7, true);
  await apply(7, true, true);
  assert.equal(calls.filter(call => call[0] === 'attach').length, 1);
  assert.equal(calls.filter(call => call[0] === 'command').length, 2);
  assert.equal((await controller.read(8)).enabled, false);
});

test('serializes concurrent enable and disable requests', async () => {
  const { controller, apply, calls } = fixture();
  await Promise.all([apply(7, true), apply(7, false)]);
  assert.equal((await controller.read(7)).enabled, false);
  assert.equal(calls.at(-1)[0], 'detach');
});

test('rejects internal pages without attaching', async () => {
  const { controller, apply, calls } = fixture({ url: 'brave://settings/' });
  assert.equal((await apply(7, true)).enabled, false);
  assert.equal(calls.length, 0);
});
