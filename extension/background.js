import { DarkModeController, websitePresetOptions } from './controller.js';
import { RuleManager, isExtensionStore, isSeparatorEmphasis, matchingRule } from './rules.js';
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
  if (!rule?.enabled || rule.preset !== state.preset || await manager.rulesPaused()) return { status: 'rule-mismatch' };
  const policy = iconCdnPolicy(rule, url);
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
  const rulesPaused = await manager.rulesPaused();
  if (tabId === undefined) return { state: {}, ...await manager.configuration(), rulesPaused };
  const rules = await manager.list();
  const tab = await chrome.tabs.get(tabId);
  const matching = isExtensionStore(tab.pendingUrl ?? tab.url) ? undefined : matchingRule(rules, tab.url ?? '');
  const policy = iconCdnPolicy(matching, tab.url);
  return { state: await controller.read(tabId), rules, matching, effectiveCdnOrigin: policy?.origin, rulesPaused };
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
      const { rule, paused } = configuration;
      if (paused || !rule?.enabled || !rule.preset || rule.preset !== state.preset) return {};
      const restored = topDocument && message.restored === true && (!tab.pendingUrl || tab.pendingUrl === address);
      const origin = frameId === 0 ? iconCdnPolicy(rule, address)?.origin : undefined;
      return { ...websitePresetOptions(rule),
        ...(restored ? { immediate: true } : {}),
        ...(origin && origin === state.iconCdnOrigin ? { iconCdnOrigin: origin } : {}) };
    }).then(reply, () => reply({}));
    return true;
  }
  const fromManager = sender.url === chrome.runtime.getURL('options.html');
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
      if (!current.rulesPaused && current.matching?.enabled && current.matching.preset) {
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

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url || change.status === 'loading' || change.status === 'complete') {
    void manager.apply(tabId).catch(report);
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.rules || changes.rulesPaused) {
    manager.invalidateRendererConfiguration();
  }
  if (changes.imageDimming?.newValue?.enabled === true && changes.imageDimming.oldValue?.enabled !== true) {
    // Open documents from before the extension reload may lack the dimmer.
    void chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }).then(tabs => Promise.allSettled(
      tabs.filter(tab => Number.isInteger(tab.id) && !isExtensionStore(tab.pendingUrl ?? tab.url)).map(tab =>
        chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['image-dimming.js'] }))
    )).catch(report);
  }
});
chrome.runtime.onStartup.addListener(() => { void manager.applyAll().catch(report); });
chrome.runtime.onInstalled.addListener(() => { void manager.applyAll().catch(report); });
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId !== undefined) void controller.disconnected(source.tabId, reason).catch(report);
});
chrome.tabs.onRemoved.addListener(tabId => {
  void controller.enqueue(tabId, () => chrome.storage.session.remove(`tab:${tabId}`)).catch(report);
});
