import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRule, matchingRule, orderRules, groupRulesByDomain, inheritedExclusion, isExtensionStore,
  RuleManager } from '../extension/rules.js';
import { regionalDomain } from '../extension/domains.js';
import { DarkModeController } from '../extension/controller.js';

const rule = (url, enabled = true, extra = {}) => normalizeRule({ url, enabled, scope: 'section', ...extra });

test('exact paths exclude descendants and distinguish the home page from the full website', () => {
  const section = rule('example.com/blog', false, { includeSubpaths: false });
  const website = rule('example.com');
  const home = rule('example.com', false, { includeSubpaths: false });
  assert.notEqual(home.id, website.id);
  assert.equal(matchingRule([website, home], 'https://example.com/?query#hash'), home);
  assert.equal(matchingRule([website, section], 'https://example.com/blog/'), section);
  assert.equal(matchingRule([website, section], 'https://example.com/blog/post'), website);
  assert.equal(matchingRule([section], 'https://example.com/blogger'), undefined);
});

test('group removal moves only the confirmed rules to trash', async () => {
  const { manager } = integration();
  const first = rule('example.com');
  const second = rule('example.com/blog', false, { includeSubpaths: false });
  await manager.save({ url: 'example.com', enabled: true });
  await manager.save({ url: 'example.com/blog', includeSubpaths: false });
  await manager.save({ url: 'example.com/shop', enabled: true });
  await manager.removeMany([first.id, second.id]);
  assert.deepEqual((await manager.list()).map(entry => entry.path), ['/shop']);
  const trash = await manager.listTrash();
  assert.deepEqual(trash.map(entry => entry.rule.id), [first.id, second.id]);
  assert.equal(trash[1].rule.includeSubpaths, false);
});

test('domain grouping keeps regional exceptions and ordinary subdomains together', () => {
  const exception = rule('www.amazon.com.au', false);
  const regional = rule('amazon.es', true, { includeRegionalDomains: true, includeSubdomains: true });
  const android = rule('android.com');
  const developer = rule('developer.android.com');
  const separate = rule('android.org');
  const rules = [exception, developer, regional, android, separate];
  assert.deepEqual([...groupRulesByDomain(rules, rules, 'newest', 'en')], [
    ['amazon.*', [exception, regional]], ['android.com', [developer, android]], ['android.org', [separate]]
  ]);
  assert.deepEqual([...groupRulesByDomain([exception], rules, 'alphabetical', 'en')], [['amazon.*', [exception]]]);
});

test('section boundaries and longest-path exclusions override website rules', () => {
  const rules = [rule('example.com/'), rule('example.com/photos/', false), rule('example.com/photos/articles/')];
  assert.equal(matchingRule(rules, 'https://example.com/photos').enabled, false);
  assert.equal(matchingRule(rules, 'https://example.com/photos/one?x=1#top').enabled, false);
  assert.equal(matchingRule(rules, 'https://example.com/photos-extra').enabled, true);
  assert.equal(matchingRule(rules, 'https://example.com/photos/articles/one').enabled, true);
  assert.equal(matchingRule(rules, 'https://example.com/Photos').enabled, true);
  assert.equal(matchingRule(rules, 'https://example.com/photos%2Fone').enabled, true);
});

test('hostname boundaries, explicit subdomains, exact matches and ports', () => {
  const inherited = rule('example.com', true, { includeSubdomains: true });
  assert.equal(matchingRule([inherited], 'https://otherexample.com/'), undefined);
  assert.equal(matchingRule([inherited], 'https://sub.example.com/').enabled, true);
  assert.equal(matchingRule([rule('example.com')], 'https://sub.example.com/'), undefined);
  assert.equal(matchingRule([inherited, rule('sub.example.com', false)], 'https://sub.example.com/').enabled, false);
  assert.equal(matchingRule([rule('example.com:8765')], 'http://example.com:8765/').enabled, true);
  assert.equal(matchingRule([rule('example.com:8765')], 'http://example.com:8766/'), undefined);
});

test('www aliases the base domain independently of the subdomain setting', async () => {
  const family = rule('www.android.com/guide', true, { includeSubdomains: true });
  assert.equal(family.host, 'android.com');
  assert.equal(matchingRule([family], 'https://developer.android.com/guide/topics').enabled, true);
  assert.equal(matchingRule([family], 'https://android.com/guide').enabled, true);
  const exact = rule('www.android.com');
  assert.equal(exact.host, 'android.com');
  assert.equal(exact.id, rule('android.com').id);
  assert.equal(matchingRule([exact], 'https://www.android.com/'), exact);
  assert.equal(matchingRule([exact], 'https://android.com/'), exact);
  assert.equal(matchingRule([exact], 'https://developer.android.com/'), undefined);
  const { api, manager } = integration();
  const legacy = { ...exact, host: 'www.android.com', includeSubdomains: true };
  await api.storage.local.set({ rules: [legacy, rule('android.com', false, { includeSubdomains: true })] });
  const migrated = await manager.list();
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].enabled, false);
});

test('regional rules use the registrable name across public suffixes', () => {
  const group = rule('www.amazon.es/deals', true, { includeRegionalDomains: true });
  assert.equal(group.id, rule('amazon.com.au/deals', true, { includeRegionalDomains: true }).id);
  for (const url of ['https://www.amazon.com.au/deals/today', 'https://www.amazon.com/deals', 'https://amazon.es/deals', 'https://amazon.co.uk/deals']) {
    assert.equal(matchingRule([group], url).enabled, true);
  }
  for (const url of ['https://other.net/deals', 'https://amazon.evil.com/deals', 'https://amazon.github.io/deals', 'https://www.amazon.com.au/deals-extra',
    'https://seller.amazon.com/deals', 'https://amazon.com:8443/deals']) {
    assert.equal(matchingRule([group], url), undefined);
  }
  const family = rule('amazon.com/deals', true, { includeRegionalDomains: true, includeSubdomains: true });
  assert.equal(matchingRule([family], 'https://seller.amazon.com.au/deals').enabled, true);
  const exclusion = rule('www.amazon.com.au/deals', false);
  assert.equal(matchingRule([group, exclusion], 'https://www.amazon.com.au/deals').enabled, false);
  const another = rule('example.co.uk', true, { includeRegionalDomains: true });
  assert.equal(matchingRule([another], 'https://example.de/').enabled, true);
  assert.throws(() => rule('localhost', true, { includeRegionalDomains: true }), /not available/);
});

test('regional subdomain rules preserve the prefix and override broader regional rules', () => {
  const settings = { includeRegionalDomains: true };
  const exact = rule('fonts.google.com/icons', false, settings);
  const family = rule('fonts.google.com/icons', true, { ...settings, includeSubdomains: true });
  const parent = rule('fonts.google.com/icons', true, { ...settings, includeParentDomain: true });
  assert.equal(exact.id, rule('fonts.google.co.uk/icons', false, settings).id);
  assert.equal(parent.id, rule('google.com/icons', true, { ...settings, includeSubdomains: true }).id);
  assert.equal(matchingRule([parent, family, exact], 'https://fonts.google.es/icons/next'), exact);
  assert.equal(matchingRule([parent, exact, family], 'https://cdn.fonts.google.co.uk/icons'), family);
  assert.equal(matchingRule([exact], 'https://maps.google.es/icons'), undefined);
  assert.equal(matchingRule([exact], 'https://fonts.google.es/iconset'), undefined);
  const local = rule('fonts.google.es/icons');
  assert.equal(matchingRule([exact, local], 'https://fonts.google.es/icons'), local);
  assert.equal(inheritedExclusion(family, 'https://cdn.fonts.google.co.uk/icons').host, 'cdn.fonts.google.co.uk');
});

test('applying to the base domain covers the base and sibling subdomains on the same suffix', () => {
  const parent = rule('fonts.google.com/icons', true, { includeParentDomain: true });
  assert.equal(parent.id, rule('google.com/icons', true, { includeSubdomains: true }).id);
  assert.equal(matchingRule([parent], 'https://google.com/icons'), parent);
  assert.equal(matchingRule([parent], 'https://maps.google.com/icons'), parent);
  assert.equal(matchingRule([parent], 'https://maps.google.es/icons'), undefined);
});

test('regional scope honors suffix exceptions and upgrades legacy rules', async () => {
  assert.deepEqual(regionalDomain('x.y.ck'), { name: 'x', domain: 'x.y.ck', subdomain: '' });
  assert.deepEqual(regionalDomain('www.ck'), { name: 'www', domain: 'www.ck', subdomain: '' });
  const { api, manager } = integration();
  await api.storage.local.set({ rules: [{ id: '["amazon.es","/deals",false,true]', host: 'amazon.es',
    path: '/deals', includeSubdomains: false, includeRegionalDomains: true, enabled: true, createdAt: 10 }] });
  const [saved] = await manager.list();
  assert.equal(saved.createdAt, 10);
  assert.equal(saved.regionalName, 'amazon');
  assert.equal(matchingRule([saved], 'https://amazon.de/deals').enabled, true);
});

test('normalization merges trailing slash variants and rejects unsafe schemes', () => {
  assert.equal(rule('example.com/photos/').id, rule('https://example.com/photos?x=1#top').id);
  assert.equal(rule('example.com/photos', true, { scope: 'website' }).path, '/');
  assert.throws(() => rule('file:///tmp/test'));
  assert.throws(() => rule('https://name:secret@example.com'));
});

function integration() {
  const local = {};
  const session = {};
  const calls = [];
  const tab = { id: 7, url: 'https://example.com/articles/one' };
  const store = data => ({
    get: async keys => keys === null ? { ...data } : Object.fromEntries([keys].flat().map(key => [key, data[key]])),
    set: async value => Object.assign(data, value),
    remove: async keys => { for (const key of [keys].flat()) delete data[key]; }
  });
  const api = {
    storage: { local: store(local), session: store(session) },
    action: { getBadgeText: async () => 'auto', setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    tabs: { get: async () => tab, query: async () => [tab] },
    debugger: {
      attach: async () => calls.push('attach'), detach: async () => calls.push('detach'),
      sendCommand: async (...args) => calls.push(args)
    },
    scripting: {
      insertCSS: async value => calls.push(['insertCSS', value]),
      removeCSS: async value => calls.push(['removeCSS', value])
    }
  };
  const controller = new DarkModeController(api);
  return { api, controller, manager: new RuleManager(api, controller), tab, calls };
}

test('Autodetect reuses exact URL decisions and overlays all saved rules', async () => {
  const { api, manager, tab } = integration();
  tab.status = 'complete';
  let lastMessage;
  api.tabs.sendMessage = async (_id, message) => { lastMessage = message; return true; };
  let probes = 0;
  api.scripting.executeScript = async () => { probes++; return [{ result: true }]; };
  assert.equal((await manager.saveAutodetect({ enabled: true, preset: 'soft' })).pausedRules, true);
  assert.equal((await manager.ruleActivation()).rulesPaused, false);
  const address = tab.url;
  assert.equal((await manager.apply(tab.id)).autodetectUrl, address);
  assert.equal((await manager.listAutodetectCache())[address].decision, 'light');
  tab.status = 'loading';
  assert.equal((await manager.apply(tab.id, false, { loading: true })).autodetectUrl, address);
  assert.equal(lastMessage.immediate, true);
  tab.status = 'complete';
  assert.equal(probes, 1);
  await api.storage.local.set({ autodetectCache: { [address]: { decision: 'skip' } } });
  assert.equal((await manager.apply(tab.id)).enabled, false);
  await manager.setRulesPaused(false);
  await manager.save({ url: address, scope: 'section', enabled: true, preset: 'contrast' });
  assert.equal((await manager.apply(tab.id)).enabled, false);
  await manager.setAutodetectEnabled(false);
  assert.equal((await manager.apply(tab.id)).preset, 'contrast');
  await manager.setRulesPaused(true);
  assert.equal((await manager.apply(tab.id)).enabled, false);
  await manager.setAutodetectEnabled(true);
  await api.storage.local.set({ autodetectCache: { [address]: { decision: 'apply' } } });
  assert.equal((await manager.apply(tab.id)).autodetectUrl, address);
  await manager.save({ url: address, scope: 'section', enabled: false, preset: 'contrast' });
  assert.equal((await manager.apply(tab.id)).autodetectUrl, address);
  const excludedRules = await manager.list();
  await manager.setAutodetectEnabled(false);
  assert.equal((await manager.apply(tab.id)).enabled, false);
  assert.deepEqual(await manager.list(), excludedRules);
  assert.equal((await manager.ruleActivation()).rulesPaused, true);
  await manager.remove((await manager.list())[0].id);
  await manager.setAutodetectEnabled(true);
  tab.url += '?theme=light';
  assert.equal((await manager.apply(tab.id)).autodetectUrl, tab.url);
  assert.deepEqual(Object.keys(await manager.listAutodetectCache()), [address, tab.url]);
  tab.status = 'loading';
  assert.equal((await manager.apply(tab.id, false, { loading: true })).autodetectUrl, tab.url);
  assert.equal(lastMessage.immediate, true);
  tab.status = 'complete';
  assert.equal(probes, 2);
  await manager.updateAutodetectCache(tab.url, 'forget');
  assert.deepEqual(await manager.updateAutodetectCache(address, 'forget'), {});
  tab.url = address;
  tab.incognito = true;
  assert.equal((await manager.apply(tab.id)).autodetectUrl, address);
  assert.equal(probes, 3);
  assert.deepEqual(await manager.listAutodetectCache(), {});
});

test('Autodetect shares the persistent entry with an empty fragment and keeps other addresses distinct', async () => {
  const { api, manager, tab } = integration();
  const address = tab.url + '?variant=course';
  tab.url = address + '#';
  tab.status = 'complete';
  let probes = 0;
  api.scripting.executeScript = async ({ args }) => {
    probes++;
    assert.deepEqual(args, [address + '#']);
    return [{ result: true }];
  };
  api.tabs.sendMessage = async () => true;
  await manager.saveAutodetect({ enabled: true, preset: 'chromium' });
  assert.equal((await manager.apply(tab.id)).autodetectUrl, address);
  assert.deepEqual(Object.keys(await manager.listAutodetectCache()), [address]);
  assert.equal((await manager.rendererConfiguration(tab)).cached, 'light');
  tab.url = address;
  assert.equal((await manager.apply(tab.id)).autodetectUrl, address);
  assert.equal(probes, 1);
  assert.equal((await manager.rendererConfiguration({ ...tab, url: address + '#settings' })).cached, undefined);
  assert.equal((await manager.rendererConfiguration({ ...tab, url: address.replace('course', 'other') })).cached, undefined);
  assert.deepEqual((await manager.forgetAutodetectCacheEntry(address + '#')).cache, {});
});

test('Autodetect remembers fragment view kinds per tab without storing item identifiers', async () => {
  const { api, manager, tab } = integration();
  const base = tab.url;
  const detail = base + '#inbox/:item';
  tab.status = 'complete';
  const messages = [];
  api.tabs.sendMessage = async (_id, message) => { messages.push(message); return true; };
  let probes = 0;
  api.scripting.executeScript = async ({ args }) => {
    probes++;
    return [{ result: !args[0].endsWith('#settings') }];
  };
  await manager.saveAutodetect({ enabled: true, preset: 'chromium' });
  tab.url = base + '#inbox';
  assert.equal((await manager.apply(tab.id)).autodetectUrl, tab.url);
  tab.url = base + '#inbox/ABcdefghijklmnop1';
  assert.equal((await manager.apply(tab.id)).autodetectUrl, detail);
  messages.length = 0;
  tab.url = base + '#inbox';
  assert.equal((await manager.apply(tab.id)).autodetectUrl, tab.url);
  tab.url = base + '#inbox/OtherMessageId987';
  assert.equal((await manager.apply(tab.id)).autodetectUrl, detail);
  assert.equal(probes, 2);
  assert.ok(messages.length > 0 && messages.every(message => message.preset === 'chromium' && message.immediate));
  assert.equal((await manager.rendererConfiguration(tab)).cached, 'light');
  assert.equal((await manager.rendererConfiguration({ ...tab, id: 8 })).cached, undefined);
  assert.equal((await manager.rendererConfiguration({ ...tab, incognito: true })).cached, undefined);
  assert.doesNotMatch(JSON.stringify(await api.storage.session.get(null)), /ABcdefghijklmnop1|OtherMessageId987/);
  const inbox = base + '#inbox';
  const snapshot = await manager.autodetectCacheSnapshot();
  assert.deepEqual(Object.keys(snapshot.cache).sort(), [inbox, detail]);
  assert.equal(snapshot.cache[inbox].temporary, true);
  assert.equal(snapshot.cache[detail].temporary, true);
  assert.deepEqual(await manager.listAutodetectCache(), {});
  tab.url = base + '#settings';
  assert.equal((await manager.apply(tab.id)).enabled, false);
  assert.equal(probes, 3);
  const detailTab = { ...tab, url: base + '#inbox/OtherMessageId987' };
  await api.storage.session.set({ 'autodetectViews:7': { [detail]: Date.now() - 36 * 60 * 60 * 1000 } });
  assert.equal(await manager.cachedAutodetectDecision(detailTab, await manager.autodetectSettings()), undefined);
  await manager.saveAutodetect({ enabled: true, preset: 'chromium', cacheHours: 48 });
  manager.invalidateRendererConfiguration();
  assert.equal(await manager.cachedAutodetectDecision(detailTab, await manager.autodetectSettings()), 'light');
  assert.equal((await manager.rendererConfiguration(detailTab)).cached, 'light');
  await api.storage.session.set({ 'autodetectViews:8': { [inbox]: Date.now(), [detail]: Date.now() } });
  assert.deepEqual(Object.keys((await manager.autodetectCacheSnapshot()).cache).sort(), [inbox, detail]);
  assert.deepEqual(Object.keys((await manager.forgetAutodetectCacheEntry(detail)).cache), [inbox]);
  assert.equal(await manager.cachedAutodetectDecision(detailTab, await manager.autodetectSettings()), undefined);
  assert.equal(await manager.cachedAutodetectDecision({ ...detailTab, id: 8 }, await manager.autodetectSettings()), undefined);
  await manager.clearAutodetectCache();
  assert.deepEqual(await manager.autodetectCacheSnapshot(), { cache: {}, canClear: false });
  assert.equal((await api.storage.session.get('autodetectViews:7'))['autodetectViews:7'], undefined);
});

test('Autodetect probes uncached light pages covered by a regional exclusion', async () => {
  const { api, manager, tab } = integration();
  tab.url = 'https://www.example.org/articles/one';
  tab.status = 'complete';
  await manager.save({ url: 'https://example.com/', scope: 'website', enabled: false, includeRegionalDomains: true });
  const [exclusion] = await manager.list();
  assert.equal(matchingRule([exclusion], tab.url), exclusion);
  api.tabs.sendMessage = async () => true;
  api.scripting.executeScript = async ({ args }) => {
    assert.deepEqual(args, [tab.url]);
    return [{ result: true }];
  };
  await manager.saveAutodetect({ enabled: true, preset: 'chromium' });
  assert.equal((await manager.apply(tab.id)).autodetectUrl, tab.url);
  assert.equal((await manager.listAutodetectCache())[tab.url].decision, 'light');
  await manager.setAutodetectEnabled(false);
  assert.equal((await manager.apply(tab.id)).enabled, false);
  assert.deepEqual(await manager.list(), [exclusion]);
});

test('Autodetect verifies the original top document when a completed tab starts loading again', async () => {
  for (const [label, documentId, pending, expected] of [
    ['same document', 'sampled', false, true],
    ['same-URL replacement', 'replacement', false, false],
    ['pending navigation', 'sampled', true, false]
  ]) {
    const { api, manager, tab } = integration();
    tab.status = 'complete';
    await manager.saveAutodetect({ enabled: true, preset: 'soft' });
    api.tabs.sendMessage = async () => true;
    const targets = [];
    api.scripting.executeScript = async ({ target }) => {
      targets.push(target);
      if (targets.length === 1) {
        tab.status = 'loading';
        if (pending) tab.pendingUrl = tab.url;
        return [{ documentId: 'sampled', result: true }];
      }
      return [{ documentId, result: true }];
    };
    const result = await manager.apply(tab.id);
    assert.equal(result.enabled, expected, label);
    assert.equal((await manager.listAutodetectCache())[tab.url]?.decision, expected ? 'light' : undefined, label);
    if (!pending) assert.deepEqual(targets.at(-1), { tabId: tab.id, frameIds: [0] }, label);
  }
});

test('Renderer startup shares its settings read and respects cache eligibility', async () => {
  const { api, manager, tab } = integration();
  const read = api.storage.local.get;
  let reads = 0;
  api.storage.local.get = async keys => { reads++; return read(keys); };
  await api.storage.local.set({
    autodetect: { enabled: true, preset: 'chromium' },
    autodetectCache: { [tab.url]: { decision: 'light', detectedAt: Date.now() } }
  });
  const configurations = await Promise.all([
    manager.rendererConfiguration(tab),
    manager.rendererConfiguration({ ...tab, incognito: true }),
    manager.rendererConfiguration({ ...tab, url: tab.url + '?mode=dark' })
  ]);
  assert.deepEqual(configurations.map(configuration => configuration.cached), ['light', undefined, undefined]);
  assert.equal(reads, 1);

  await api.storage.local.set({ autodetectCache: {} });
  manager.invalidateRendererConfiguration();
  assert.equal((await manager.rendererConfiguration(tab)).cached, undefined);
  assert.equal(reads, 2);
});

test('clearing Autodetect cache removes manual choices and discards in-flight cache writes', async () => {
  const { api, manager, tab } = integration();
  tab.status = 'complete';
  api.tabs.sendMessage = async () => true;
  const settings = { enabled: true, preset: 'soft', emphasizeSeparators: 'low', cacheHours: 24 };
  await manager.saveAutodetect(settings);
  await manager.save({ url: 'https://example.org/', enabled: true, preset: 'contrast' });
  const rules = await manager.list();
  await api.storage.local.set({ autodetectCache: { 'https://example.net/': { decision: 'skip' } } });
  await manager.updateAutodetectCache('https://example.edu/', 'light');

  let startProbe;
  let finishProbe;
  const started = new Promise(resolve => { startProbe = resolve; });
  api.scripting.executeScript = () => new Promise(resolve => {
    finishProbe = resolve;
    startProbe();
  });
  const applying = manager.apply(tab.id);
  await started;
  await manager.clearAutodetectCache();
  finishProbe([{ result: true }]);
  assert.equal((await applying).preset, 'soft');
  assert.deepEqual(await manager.listAutodetectCache(), {});
  assert.deepEqual(await manager.autodetectSettings(), settings);
  assert.deepEqual(await manager.list(), rules);
  await api.storage.local.set({ autodetectCache: { 'https://example.net/': { decision: 'light', expiresAt: 1 } } });
  assert.deepEqual(await manager.autodetectCacheSnapshot(), { cache: {}, canClear: true });
  await manager.clearAutodetectCache();
  assert.deepEqual(await manager.autodetectCacheSnapshot(), { cache: {}, canClear: false });
});

test('Autodetect retention adjusts detections and preserves each manual pause state', async () => {
  const { api, manager, tab } = integration();
  const address = tab.url;
  const now = Date.now();
  await api.storage.local.set({ autodetectCache: { [address]: { decision: 'light', expiresAt: now - 60 * 60 * 1000 } } });
  assert.deepEqual(await manager.listAutodetectCache(), {});
  await manager.saveAutodetect({ enabled: false, cacheHours: 48 });
  assert.equal((await manager.listAutodetectCache())[address].decision, 'light');
  assert.equal((await manager.setAutodetectEnabled(true)).pausedRules, true);
  assert.equal((await manager.setAutodetectEnabled(false)).pausedRules, false);
  assert.equal((await manager.ruleActivation()).rulesPaused, false);
  await manager.setRulesPaused(true);
  await manager.saveAutodetect({ enabled: true, cacheHours: 8760 });
  await manager.setRulesPaused(false);
  assert.equal((await manager.saveAutodetect({ enabled: true, cacheHours: 24 })).pausedRules, false);
  assert.equal((await manager.ruleActivation()).rulesPaused, true);
  await manager.setAutodetectEnabled(false);
  assert.equal((await manager.ruleActivation()).rulesPaused, true);
  assert.deepEqual(await manager.listAutodetectCache(), {});
});

test('separator emphasis follows the winning rule across custom themes', async () => {
  const { api, manager, tab, calls } = integration();
  api.tabs.sendMessage = async (id, message) => { calls.push(message); return true; };
  await manager.save({ url: 'example.com', enabled: true, preset: 'chromium' });
  const section = normalizeRule({ url: 'example.com/articles', scope: 'section' });
  await manager.save({ url: 'example.com/articles', scope: 'section', enabled: true, preset: 'chromium' });
  await manager.update(section.id, { emphasizeSeparators: true });
  assert.equal((await manager.apply(tab.id)).emphasizeSeparators, true);
  assert.equal(calls.at(-1).emphasizeSeparators, true);
  tab.url = 'https://example.com/shop';
  assert.equal((await manager.apply(tab.id)).emphasizeSeparators, undefined);
  assert.equal(calls.at(-1).emphasizeSeparators, undefined);
  await manager.update(section.id, { preset: 'soft' });
  tab.url = 'https://example.com/articles';
  assert.equal((await manager.apply(tab.id)).emphasizeSeparators, true);
  assert.equal(calls.at(-1).emphasizeSeparators, true);
  await manager.update(section.id, { preset: 'contrast', emphasizeSeparators: 'maximum' });
  assert.equal((await manager.apply(tab.id)).emphasizeSeparators, 'maximum');
  await manager.update(section.id, { preset: 'native' });
  assert.equal((await manager.apply(tab.id)).emphasizeSeparators, undefined);
  assert.equal((await manager.list()).find(rule => rule.id === section.id).emphasizeSeparators, 'maximum');
  await manager.update(section.id, { preset: 'chromium' });
  assert.equal((await manager.apply(tab.id)).emphasizeSeparators, 'maximum');
});

test('an automatic CDN follows the current tab origin without changing the saved rule', async () => {
  const { api, manager, tab, calls } = integration();
  api.tabs.sendMessage = async (...args) => { calls.push(args); return true; };
  const [saved] = await manager.save({ url: 'https://claude.com', includeSubdomains: true,
    enabled: true, preset: 'chromium' });
  tab.url = 'https://support.claude.com/en/articles/1';
  assert.equal((await manager.apply(tab.id)).iconCdnOrigin, 'https://downloads.intercomcdn.com');
  assert.equal(calls[0][1].iconCdnOrigin, 'https://downloads.intercomcdn.com');
  assert.equal(calls[1][1].iconCdnOrigin, undefined);
  assert.deepEqual(await manager.list(), [saved]);
  tab.url = 'https://claude.com/';
  assert.equal((await manager.apply(tab.id)).iconCdnOrigin, undefined);
  assert.equal(calls[2][1].iconCdnOrigin, null);
});

test('verified CDN origins are recorded once on the winning rule and survive a settings edit', async () => {
  const { manager, tab } = integration();
  const [site] = await manager.save({ url: 'https://example.com', enabled: true, preset: 'chromium' });
  const input = { url: 'https://example.com/articles', scope: 'section', enabled: true, preset: 'chromium' };
  const [, section] = await manager.save(input);
  await manager.noteIconCdn(tab.id, tab.url + 'stale', 'https://stale.example.org');
  await manager.noteIconCdn(tab.id, tab.url, 'https://example.com');
  await Promise.all(Array.from({length: 2}, () => manager.noteIconCdn(tab.id, tab.url, 'https://art.example.org')));
  await manager.replaceScope(section.id, { ...input, emphasizeSeparators: true });
  const [savedSite, savedSection] = await manager.list();
  assert.deepEqual(savedSite, site);
  assert.deepEqual(savedSection.observedIconCdns, ['https://art.example.org']);
  assert.equal(savedSection.iconCdnOrigin, undefined);
  assert.equal(savedSection.emphasizeSeparators, true);
});

test('the extension store is protected without changing saved rules', async () => {
  assert.equal(isExtensionStore('https://chrome.google.com/webstore/detail/example'), true);
  assert.equal(isExtensionStore('https://chrome.google.com/other'), false);
  assert.equal(isExtensionStore('https://chromewebstore.google.com.example.org/'), false);
  assert.equal(isExtensionStore(undefined), false);
  const { manager, tab, calls } = integration();
  tab.url = 'https://chromewebstore.google.com/detail/example';
  for (const preset of [undefined, 'chromium']) {
    await manager.save({ url: tab.url, enabled: true, preset });
    assert.deepEqual(await manager.apply(tab.id), { enabled: false });
    assert.equal((await manager.list())[0].enabled, true);
  }
  assert.deepEqual(calls, []);
});

test('saved rules persist across managers; disable retains entry and detaches', async () => {
  const { api, controller, manager, calls } = integration();
  await manager.save({ url: 'example.com', scope: 'website', enabled: true });
  await new RuleManager(api, controller).applyAll();
  assert.equal((await controller.read(7)).enabled, true);
  const [saved] = await manager.list();
  await manager.update(saved.id, { enabled: false });
  await manager.applyAll();
  assert.equal((await manager.list()).length, 1);
  assert.equal((await manager.list())[0].enabled, false);
  assert.equal((await controller.read(7)).enabled, false);
  assert.ok(calls.includes('detach'));
});

test('navigation to an unrelated site clears the filter', async () => {
  const { controller, manager, tab } = integration();
  await manager.save({ url: 'example.com', scope: 'website', enabled: true });
  await manager.apply(7);
  tab.url = 'https://other.example/';
  await manager.apply(7);
  assert.equal((await controller.read(7)).enabled, false);
});

test('legacy image settings are ignored without losing saved website rules', async () => {
  const { api, controller, manager, calls } = integration();
  const legacy = { ...rule('example.com'), applyToImages: false };
  await api.storage.local.set({ rules: [legacy] });
  await manager.apply(7);
  assert.equal((await controller.read(7)).enabled, true);
  assert.equal(calls.some(call => ['insertCSS', 'removeCSS'].includes(call[0])), false);
  const [saved] = await manager.list();
  assert.equal(saved.host, 'example.com');
  assert.equal('applyToImages' in saved, false);
  await manager.update(saved.id, { enabled: false });
  await manager.apply(7);
  assert.equal((await controller.read(7)).enabled, false);
  assert.equal((await manager.list()).length, 1);
  assert.equal('applyToImages' in (await api.storage.local.get('rules')).rules[0], false);
});

test('cancellation pauses automatic rules until explicit resume', async () => {
  const { controller, manager, calls } = integration();
  await manager.save({ url: 'example.com', scope: 'website', enabled: true });
  await manager.apply(7);
  await controller.disconnected(7, 'canceled_by_user');
  const count = calls.length;
  await manager.apply(7);
  assert.equal(calls.length, count);
  await manager.apply(7, true);
  assert.equal((await controller.read(7)).enabled, true);
});

test('broadening a saved section replaces only that section and keeps sibling exclusions', async () => {
  const { manager } = integration();
  const root = { url: 'https://example.com/', scope: 'website', enabled: false };
  const section = { url: 'https://example.com/articles', scope: 'section', enabled: true };
  const sibling = { url: 'https://example.com/private', scope: 'section', enabled: false };
  await manager.save(root);
  await manager.save(section);
  await manager.save(sibling);
  await manager.save({ ...root, enabled: true }, normalizeRule(section).id);
  const rules = await manager.list();
  assert.equal(rules.length, 2);
  assert.equal(matchingRule(rules, section.url)?.path, '/');
  assert.equal(matchingRule(rules, section.url)?.enabled, true);
  assert.equal(matchingRule(rules, sibling.url)?.enabled, false);
});

test('concurrent rule saves do not overwrite each other', async () => {
  const { manager } = integration();
  await Promise.all([
    manager.save({ url: 'example.com', enabled: true }),
    manager.save({ url: 'other.example', enabled: true })
  ]);
  assert.equal((await manager.list()).length, 2);
});

test('checkbox scope changes preserve state and reject collisions with saved rules', async () => {
  const { manager } = integration();
  const [original] = await manager.save({ url: 'amazon.es', enabled: false });
  const [regional] = await manager.replaceScope(original.id, {
    url: 'amazon.es', includeRegionalDomains: true, enabled: true
  });
  assert.equal(regional.enabled, false);
  assert.equal(regional.includeRegionalDomains, true);
  assert.equal((await manager.list()).length, 1);
  const [, local] = await manager.save({ url: 'amazon.es', enabled: true });
  const before = await manager.list();
  await assert.rejects(manager.replaceScope(local.id, { url: 'amazon.es', includeRegionalDomains: true }), /already exists/);
  assert.deepEqual(await manager.list(), before);
});

test('unchecking subdomains keeps an existing exact rule and removes the broader scope', async () => {
  const { manager } = integration();
  const [exact] = await manager.save({ url: 'www.example.com/articles', scope: 'section', enabled: false });
  const [, broader] = await manager.save({ url: 'www.example.com/articles', scope: 'section', includeSubdomains: true, enabled: true });
  const rules = await manager.replaceScope(broader.id, { url: 'www.example.com/articles', scope: 'section' });
  assert.deepEqual(rules, [exact]);
  assert.equal(matchingRule(rules, 'https://docs.example.com/articles'), undefined);
  assert.equal(matchingRule(rules, 'https://www.example.com/articles').enabled, false);
});

test('unchecking regional domains keeps an existing single-domain rule and its subdomain setting', async () => {
  const { manager } = integration();
  const localInput = { url: 'www.amazon.com.au/deals', scope: 'section', includeSubdomains: true, enabled: false };
  const [local] = await manager.save(localInput);
  const [, regional] = await manager.save({ ...localInput, includeRegionalDomains: true, enabled: true });
  const rules = await manager.replaceScope(regional.id, localInput);
  assert.deepEqual(rules, [local]);
  assert.equal(matchingRule(rules, 'https://seller.amazon.com.au/deals').enabled, false);
  assert.equal(matchingRule(rules, 'https://www.amazon.com/deals'), undefined);
});

test('the subdomain action excludes the current host at the inherited section and keeps sibling rules', async () => {
  const { manager, tab } = integration();
  const [parent] = await manager.save({ url: 'www.amazon.es/deals', scope: 'section',
    includeRegionalDomains: true, includeSubdomains: true, enabled: true });
  tab.url = 'https://seller.amazon.com.au/deals/today';
  await assert.rejects(manager.excludeInheritedHost(7, 'https://seller.amazon.com/deals/today'), /no longer inherits/);
  const rules = await manager.excludeInheritedHost(7, tab.url);
  assert.deepEqual(rules[0], parent);
  assert.equal(rules[1].path, '/deals');
  assert.equal(matchingRule(rules, tab.url).enabled, false);
  assert.equal(matchingRule(rules, 'https://other.amazon.com.au/deals').enabled, true);
  await assert.rejects(manager.excludeInheritedHost(7, tab.url), /no longer inherits/);
});

test('the path action respects subpaths and preserves the parent and more specific rules', async () => {
  for (const [parentUrl, includeSubpaths] of [['example.com', false], ['example.com/articles', true]]) {
    const { manager, tab } = integration();
    tab.url = 'https://example.com/articles/one?view=print#top';
    const [parent] = await manager.save({ url: parentUrl, scope: 'section', enabled: true, preset: 'chromium' });
    const [, child] = await manager.save({ url: 'example.com/articles/one/preview', scope: 'section', enabled: true, preset: 'soft' });
    const rules = await manager.excludeInheritedPath(tab.id, tab.url, parent.id, includeSubpaths);
    const exclusion = matchingRule(rules, tab.url);
    assert.deepEqual(rules.slice(0, 2), [parent, child]);
    assert.equal(exclusion.path, '/articles/one');
    assert.equal(exclusion.enabled, false);
    assert.equal(exclusion.includeSubpaths !== false, includeSubpaths);
    assert.equal(exclusion.preset, 'chromium');
    assert.equal(matchingRule(rules, 'https://example.com/articles/two').id, parent.id);
    assert.equal(matchingRule(rules, 'https://example.com/articles/one/history').enabled, !includeSubpaths);
    assert.equal(matchingRule(rules, 'https://example.com/articles/one/preview').id, child.id);
    await assert.rejects(manager.excludeInheritedPath(tab.id, tab.url, parent.id, includeSubpaths), /no longer inherits/);
  }
});

test('the path action rejects a stale tab, a changed winning rule and the saved rule’s own path', async () => {
  const { manager, tab } = integration();
  const [website] = await manager.save({url:'example.com', enabled:true});
  const [, parent] = await manager.save({url:'example.com/articles', scope:'section', enabled:true});
  await assert.rejects(manager.excludeInheritedPath(tab.id, 'https://example.com/articles/two', parent.id, false), /no longer inherits/);
  await assert.rejects(manager.excludeInheritedPath(tab.id, tab.url, website.id, true), /no longer inherits/);
  tab.url = 'https://example.com/articles/';
  await assert.rejects(manager.excludeInheritedPath(tab.id, tab.url, parent.id, true), /no longer inherits/);
  assert.deepEqual(await manager.list(), [website, parent]);
});

test('a regional rule offers an exact exclusion for its www alias without subdomains enabled', async () => {
  const { manager, tab } = integration();
  const [regional] = await manager.save({ url: 'amazon.es', includeRegionalDomains: true, enabled: true });
  assert.equal(inheritedExclusion(regional, 'https://amazon.es/'), undefined);
  assert.equal(inheritedExclusion(regional, 'https://www.amazon.es/'), undefined);
  tab.url = 'https://www.amazon.com.au/';
  assert.equal(inheritedExclusion(regional, tab.url).host, 'amazon.com.au');
  const rules = await manager.excludeInheritedHost(7, tab.url);
  assert.equal(matchingRule(rules, tab.url).enabled, false);
  assert.equal(matchingRule(rules, 'https://www.amazon.es/').enabled, true);
  assert.equal(matchingRule(rules, 'https://amazon.com.au/').enabled, false);
});

test('native activation requires no CSS scripting even with a legacy input field', async () => {
  const { api, manager, controller } = integration();
  api.scripting.removeCSS = () => new Promise(() => {});
  await manager.save({ url: 'example.com', enabled: true, applyToImages: false });
  await manager.applyFromPopup(7);
  assert.equal((await controller.read(7)).enabled, true);
});

test('a stalled background tab does not prevent the popup request from completing', async () => {
  const { api, manager, controller } = integration();
  const get = api.tabs.get;
  api.tabs.get = id => id === 8 ? new Promise(() => {}) : get(id);
  api.tabs.query = async () => [{ id: 7 }, { id: 8 }];
  await manager.save({ url: 'example.com', enabled: true });
  await manager.applyFromPopup(7);
  assert.equal((await controller.read(7)).enabled, true);
});
test('date sorting keeps the saved sequence for legacy rules and tied timestamps', () => {
  const rules = [rule('c.example'), rule('b.example'), { ...rule('a.example'), createdAt: 10 },
    { ...rule('d.example'), createdAt: 10 }];
  assert.deepEqual(orderRules(rules, 'newest', 'en').map(rule => rule.host), ['d.example', 'a.example', 'b.example', 'c.example']);
  assert.deepEqual(orderRules(rules, 'oldest', 'en'), rules);
  assert.deepEqual(orderRules(rules, 'alphabetical', 'en').map(rule => rule.host), ['a.example', 'b.example', 'c.example', 'd.example']);
});
