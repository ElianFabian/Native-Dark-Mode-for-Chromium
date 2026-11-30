import { DarkModeController, websitePresetOptions } from './controller.js';
import { RuleManager, isExtensionStore, isSeparatorEmphasis, matchingRule, selectWebsiteTheme } from './rules.js';
import { createBackup, importBackup, mergeRules, parseConfigurationBackup } from './backup.js';
import { fingerprintRendererSource } from './renderer-fingerprint.js';
import { iconCdnPolicy, readCdnIcon, resolveCdnIcon } from './cdn-icon-resource.js';

const controller = new DarkModeController(chrome);
const manager = new RuleManager(chrome, controller);
const report = error => console.warn('Native Dark Mode:', error);
const cdnDocuments = new Map();
let cdnActive = 0;

function activeTopDocument(sender) {
  const { tab, frameId, documentId, url } = sender;
  return Number.isInteger(tab?.id) && frameId === 0 && documentId &&
    sender.documentLifecycle === 'active' && /^https?:\/\//i.test(url ?? '') &&
    tab.url === url && !isExtensionStore(url);
}

async function cdnIconForFrame(source, sender) {
  const { tab, documentId, url } = sender;
  if (!activeTopDocument(sender)) return { status: 'inactive-document' };
  const state = await controller.read(tab.id);
  if (!state.enabled || state.suspended || !state.preset || !state.iconCdnOrigin) {
    return { status: 'inactive-origin' };
  }
  const rule = matchingRule(await manager.list(), url);
  const { rulesPaused, autodetect } = await manager.ruleActivation();
  const theme = selectWebsiteTheme(rule, rulesPaused, autodetect, url);
  if (!theme || theme.preset !== state.preset || theme.autodetectUrl !== state.autodetectUrl) {
    return { status: 'rule-mismatch' };
  }
  const policy = iconCdnPolicy(theme, url);
  if (policy?.origin !== state.iconCdnOrigin) {
    return { status: 'rule-mismatch' };
  }
  const request = resolveCdnIcon(source, policy.origin, policy.path);
  if (!request || new URL(url).origin === policy.origin) return { status: 'ineligible-resource' };

  let reads = cdnDocuments.get(documentId);
  if (!reads) {
    if (cdnDocuments.size >= 32) cdnDocuments.delete(cdnDocuments.keys().next().value);
    cdnDocuments.set(documentId, reads = new Map());
  }
  if (reads.has(request.url)) return reads.get(request.url);
  if (reads.size >= 16) return { status: 'document-limit' };
  if (cdnActive >= 4) return { status: 'busy' };
  cdnActive++;
  const pending = readCdnIcon(request).then(value => value ?? { status: 'download-failed' }).finally(() => cdnActive--);
  reads.set(request.url, pending);
  return pending;
}

async function snapshot(tabId) {
  const { rulesPaused, autodetect } = await manager.ruleActivation();
  if (tabId === undefined) return { state: {}, ...await manager.configuration(), autodetect, rulesPaused };
  const rules = await manager.list();
  const tab = await chrome.tabs.get(tabId);
  const matching = isExtensionStore(tab.pendingUrl ?? tab.url) ? undefined : matchingRule(rules, tab.url ?? '');
  const policy = iconCdnPolicy(matching, tab.url);
  return { state: await controller.read(tabId), rules, matching, effectiveCdnOrigin: policy?.origin, rulesPaused, autodetect };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !message) return;
  if (message.type === 'read-compact-cdn-icon-v1') {
    void cdnIconForFrame(message.source, sender).then(reply, () => reply(null));
    return true;
  }
  if (message.type === 'note-icon-cdn-v1') {
    if (!activeTopDocument(sender)) return;
    void Promise.resolve(manager.noteIconCdn(sender.tab.id, sender.url, message.origin)).then(
      () => reply(true), error => { report(error); reply(false); });
    return true;
  }
  if (message.type === 'fingerprint-renderer-source-v1' && Number.isInteger(sender.tab?.id)) {
    // HTTP content worlds may lack WebCrypto. Hash only bounded own initializer source on request.
    void fingerprintRendererSource(message.source).then(digest => reply({ digest }), () => reply({ digest: null }));
    return true;
  }
  if (message.type === 'website-restored') {
    if (activeTopDocument(sender)) void manager.apply(sender.tab.id, false, { restored: true }).catch(report);
    return;
  }
  if (message.type === 'website-preset' && Number.isInteger(sender.tab?.id)) {
    const { tab, frameId, url } = sender;
    // Chrome can still report the outgoing tab URL at document_start.
    const topDocument = frameId === 0 && sender.documentLifecycle === 'active' && /^https?:\/\//i.test(url ?? '');
    const address = topDocument ? url : tab.url;
    if (isExtensionStore(address)) {
      reply({});
      return;
    }
    const stateRequest = controller.read(tab.id);
    const configurationRequest = topDocument
      ? manager.rendererConfiguration({ ...tab, url: address })
      : stateRequest.then(state => state.preset ? manager.rendererConfiguration(tab) : undefined);
    void Promise.all([stateRequest, configurationRequest]).then(([state, configuration]) => {
      if (!configuration || state.suspended) return {};
      const { rule, paused, settings, cached } = configuration;
      const theme = selectWebsiteTheme(rule, paused, settings, address);
      if (!theme?.preset) return {};
      const restored = topDocument && message.restored === true && (!tab.pendingUrl || tab.pendingUrl === address);
      const automatic = Boolean(theme.autodetectUrl);
      const active = theme.preset === state.preset && theme.autodetectUrl === state.autodetectUrl;
      const cachedStartup = automatic && topDocument && Boolean(cached) && cached !== 'skip';
      if (automatic) {
        if (cached === 'skip' || (!cachedStartup && !(active && (restored || (tab.status === 'complete' && !tab.pendingUrl))))) {
          return {};
        }
      } else if (!active) {
        return {};
      }
      const origin = frameId === 0 ? iconCdnPolicy(theme, address)?.origin : undefined;
      return { ...websitePresetOptions(theme),
        ...(cachedStartup || restored ? { immediate: true } : {}),
        ...(origin && (automatic || origin === state.iconCdnOrigin) ? { iconCdnOrigin: origin } : {}) };
    }).then(reply, () => reply({}));
    return true;
  }
  const fromManager = sender.url === chrome.runtime.getURL('options.html');
  if (sender.url === chrome.runtime.getURL('popup.html') && message.type === 'toggle-autodetect' &&
      typeof message.enabled === 'boolean') {
    void manager.setAutodetectEnabled(message.enabled).then(result => {
      void manager.applyAll().catch(report);
      reply(result);
    }, error => reply({ error: String(error.message ?? error) }));
    return true;
  }
  if (!fromManager && !Number.isInteger(message.tabId)) return;
  const result = (async () => {
    if (fromManager && message.type === 'pause-rules' && typeof message.paused === 'boolean') {
      await manager.setRulesPaused(message.paused);
      void manager.applyAll().catch(report);
      return snapshot(undefined);
    }
    if (fromManager && message.type === 'empty-trash' && Array.isArray(message.ids)) {
      await manager.emptyTrash(message.ids);
      return snapshot(undefined);
    }
    if (fromManager && message.type === 'save-defaults') {
      await manager.saveDefaults(message.value);
      return snapshot(undefined);
    }
    if (fromManager && message.type === 'save-autodetect') {
      const result = await manager.saveAutodetect(message.value);
      void manager.applyAll().catch(report);
      return result;
    }
    if (fromManager && message.type === 'list-autodetect-cache') return manager.autodetectCacheSnapshot();
    if (fromManager && message.type === 'clear-autodetect-cache') {
      await manager.clearAutodetectCache();
      return { cache: {} };
    }
    if (fromManager && message.type === 'delete-autodetect-cache-entry') {
      const cache = await manager.updateAutodetectCache(message.address, 'forget');
      return { cache };
    }
    if (message.type === 'export') {
      const configuration = await manager.enqueueMutation(() => manager.configuration());
      return { backup: createBackup(configuration.rules, configuration) };
    }
    if (message.type === 'preview-import') {
      const existing = await manager.list();
      const incoming = parseConfigurationBackup(message.text);
      const { summary, removedIds } = mergeRules(existing, incoming.rules, 'replace-all');
      const removalSet = new Set(removedIds);
      return { summary, removedRules: existing.filter(rule => removalSet.has(rule.id)),
        available: { rules: true, trash: Object.hasOwn(incoming, 'trash'), ruleDefaults: Object.hasOwn(incoming, 'ruleDefaults') },
        trashCount: incoming.trash?.length ?? 0, ruleDefaults: incoming.ruleDefaults };
    }
    if (message.type === 'import') {
      const summary = await importBackup(manager, message.text, message.conflictPolicy, message.confirmedRemovalIds, message.selection);
      // Imported settings respect tabs paused by the user. Do not wait for all
      // debugger operations before acknowledging the saved configuration.
      if (!message.selection || message.selection.rules === true) void manager.applyAll().catch(report);
      return { ...await snapshot(message.tabId), importSummary: summary };
    }
    if (message.type === 'save') await manager.save(message.rule, fromManager ? undefined : message.replacedSectionId);
    else if (message.type === 'exclude-inherited-host') await manager.excludeInheritedHost(message.tabId, message.url);
    else if (message.type === 'exclude-inherited-path') {
      await manager.excludeInheritedPath(message.tabId, message.url, message.ruleId, message.includeSubpaths);
    }
    else if (message.type === 'replace-scope') await manager.replaceScope(message.id, message.rule);
    else if (message.type === 'update') await manager.update(message.id, message.patch ?? {});
    else if (message.type === 'remove') await manager.remove(message.id);
    else if (message.type === 'remove-group' && fromManager && Array.isArray(message.ids)) await manager.removeMany(message.ids);
    else if (message.type === 'restore') await manager.restore(message.id);
    else if (message.type !== 'status') throw new Error('Unknown request.');
    if (message.type === 'status' && !fromManager) {
      const current = await snapshot(message.tabId);
      // Opening the popup is a chance to inspect the current document after
      // a previous load-time probe missed the page's settled appearance.
      if (sender.url === chrome.runtime.getURL('popup.html') && current.autodetect.enabled &&
          !current.state.enabled && !current.state.suspended && current.matching?.enabled !== false) {
        void manager.apply(message.tabId).catch(report);
      }
      if (!current.rulesPaused && !current.autodetect.enabled && current.matching?.enabled && current.matching.preset) {
        const expected = websitePresetOptions(current.matching);
        if (current.state.preset !== expected.preset ||
            current.state.emphasizeSeparators !== expected.emphasizeSeparators ||
            current.state.attenuateIntenseBackgrounds !== expected.attenuateIntenseBackgrounds ||
            current.state.iconCdnOrigin !== current.effectiveCdnOrigin) {
          void manager.apply(message.tabId).catch(report);
        }
      }
      return current;
    }
    if (message.type !== 'status') {
      if (fromManager) void manager.applyAll().catch(report);
      else if (message.type === 'update' && (isSeparatorEmphasis(message.patch?.emphasizeSeparators) ||
          typeof message.patch?.attenuateIntenseBackgrounds === 'boolean')) {
        // A saved appearance preference must survive a delayed or failed renderer update.
        void manager.applyFromPopup(message.tabId, false).catch(report);
      }
      else await manager.applyFromPopup(message.tabId, !['replace-scope', 'remove'].includes(message.type));
    }
    return snapshot(message.tabId);
  })();
  result.then(reply, error => reply({ error: String(error.message ?? error) }));
  return true;
});

const pendingLightRechecks = new Map();
function cancelLightRecheck(tabId) {
  clearTimeout(pendingLightRechecks.get(tabId));
  pendingLightRechecks.delete(tabId);
}

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.status === 'loading' || change.status === 'complete') cancelLightRecheck(tabId);
  if (change.url || change.status === 'loading' || change.status === 'complete') {
    const applied = manager.apply(tabId, false, { loading: change.status === 'loading' });
    void applied.catch(report);
    if (change.status === 'complete' && /^https?:\/\//i.test(tab.url ?? '')) {
      // Client-rendered pages can still replace placeholders after window load.
      // Recheck once outside the controller queue; a navigation cancels it.
      pendingLightRechecks.set(tabId, setTimeout(() => {
        pendingLightRechecks.delete(tabId);
        void (async () => {
          const state = await applied;
          if (state.enabled || state.suspended) return;
          const current = await chrome.tabs.get(tabId);
          if (current.url !== tab.url || current.status !== 'complete' || current.pendingUrl) return;
          const { settings, rule, cached } = await manager.rendererConfiguration(current);
          if (settings.enabled && rule?.enabled !== false && cached !== 'skip') await manager.apply(tabId);
        })().catch(report);
      }, 850));
    }
  }
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void controller.tabActivated(tabId).catch(report);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.rules || changes.rulesPaused || changes.autodetect || changes.autodetectCache)) {
    manager.invalidateRendererConfiguration();
  }
});
chrome.runtime.onStartup.addListener(() => { void manager.applyAll().catch(report); });
chrome.runtime.onInstalled.addListener(() => { void manager.applyAll().catch(report); });
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId !== undefined) void controller.disconnected(source.tabId, reason).catch(report);
});
chrome.tabs.onRemoved.addListener(tabId => {
  cancelLightRecheck(tabId);
  void controller.enqueue(tabId, () => chrome.storage.session.remove(`tab:${tabId}`)).catch(report);
});
