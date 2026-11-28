import { DarkModeController } from './controller.js';
import { RuleManager, isExtensionStore, isSeparatorEmphasis, matchingRule } from './rules.js';
import { createBackup, importBackup, mergeRules, parseConfigurationBackup } from './backup.js';
import { fingerprintRendererSource } from './renderer-fingerprint.js';
import { iconCdnPolicy, readCdnIcon, resolveCdnIcon } from './cdn-icon-resource.js';

const controller = new DarkModeController(chrome);
const manager = new RuleManager(chrome, controller);
const report = error => console.warn('Native Dark Mode:', error);
const cdnDocuments = new Map();
let cdnActive = 0;

function activeCdnDocument(sender) {
  const { tab, frameId, documentId, url } = sender;
  return Number.isInteger(tab?.id) && frameId === 0 && documentId &&
    sender.documentLifecycle === 'active' && /^https?:\/\//i.test(url ?? '') &&
    tab.url === url && !isExtensionStore(url);
}

async function cdnIconForFrame(source, sender) {
  const { tab, documentId, url } = sender;
  if (!activeCdnDocument(sender)) return { status: 'inactive-document' };
  const state = await controller.read(tab.id);
  if (!state.enabled || state.suspended || !state.preset || !state.iconCdnOrigin) return { status: 'inactive-origin' };
  const rule = matchingRule(await manager.list(), url);
  const policy = iconCdnPolicy(rule, url);
  if (rule?.preset !== state.preset || policy?.origin !== state.iconCdnOrigin) {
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
  if (tabId === undefined) return { state: {}, ...await manager.configuration() };
  const rules = await manager.list();
  const tab = await chrome.tabs.get(tabId);
  const matching = isExtensionStore(tab.pendingUrl ?? tab.url) ? undefined : matchingRule(rules, tab.url ?? '');
  const policy = iconCdnPolicy(matching, tab.url);
  return { state: await controller.read(tabId), rules, matching, effectiveCdnOrigin: policy?.origin };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !message) return;
  if (message.type === 'read-compact-cdn-icon-v1') {
    void cdnIconForFrame(message.source, sender).then(reply, () => reply(null));
    return true;
  }
  if (message.type === 'note-icon-cdn-v1') {
    if (!activeCdnDocument(sender)) return;
    void Promise.resolve(manager.noteIconCdn(sender.tab.id, sender.url, message.origin)).then(
      () => reply(true), error => { report(error); reply(false); });
    return true;
  }
  if (message.type === 'fingerprint-renderer-source-v1' && Number.isInteger(sender.tab?.id)) {
    // HTTP content worlds may lack WebCrypto. Hash only bounded own initializer source on request.
    void fingerprintRendererSource(message.source).then(digest => reply({ digest }), () => reply({ digest: null }));
    return true;
  }
  if (message.type === 'website-preset' && Number.isInteger(sender.tab?.id)) {
    // Only return the active preset. Embedded documents do not receive stored rules.
    if (isExtensionStore(sender.tab.url)) {
      reply({});
      return;
    }
    void controller.read(sender.tab.id).then(async state => {
      if (!state.preset) return {};
      const rule = matchingRule(await manager.list(), sender.tab.url ?? '');
      const cdnOrigin = iconCdnPolicy(rule, sender.tab.url)?.origin;
      return rule?.enabled && rule.preset === state.preset
        ? { preset: state.preset, emphasizeSeparators: rule.emphasizeSeparators,
            ...(state.preset === 'chromium' && rule.attenuateIntenseBackgrounds === true ? { attenuateIntenseBackgrounds: true } : {}),
            ...(sender.frameId === 0 && state.iconCdnOrigin && state.iconCdnOrigin === cdnOrigin
              ? { iconCdnOrigin: state.iconCdnOrigin } : {}) } : {};
    }).then(reply, () => reply({}));
    return true;
  }
  const fromManager = sender.url === chrome.runtime.getURL('options.html');
  if (!fromManager && !Number.isInteger(message.tabId)) return;
  const result = (async () => {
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
      if (current.matching?.enabled && current.matching.preset !== undefined &&
          (current.state.preset !== current.matching.preset ||
            current.state.emphasizeSeparators !== current.matching.emphasizeSeparators ||
            current.state.attenuateIntenseBackgrounds !== (current.matching.preset === 'chromium'
              ? current.matching.attenuateIntenseBackgrounds : undefined) ||
            current.state.iconCdnOrigin !== current.effectiveCdnOrigin)) {
        void manager.apply(message.tabId).catch(report);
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
chrome.runtime.onStartup.addListener(() => { void manager.applyAll().catch(report); });
chrome.runtime.onInstalled.addListener(() => { void manager.applyAll().catch(report); });
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId !== undefined) void controller.disconnected(source.tabId, reason).catch(report);
});
chrome.tabs.onRemoved.addListener(tabId => {
  void controller.enqueue(tabId, () => chrome.storage.session.remove(`tab:${tabId}`)).catch(report);
});
