import { normalizeRule, orderRules, groupRulesByDomain, ruleAddress, ruleHostPattern, matchingRule, inheritedExclusion, inheritedPathExclusion,
  isExtensionStore, isSeparatorEmphasis, normalizeAutodetect, normalizeRuleDefaults } from './rules.js';
import { regionalBaseForHost, regionalDomain } from './domains.js';
import { requestWithTimeout } from './request.js';
import { MAX_BACKUP_BYTES, previewRemovals } from './backup.js';
import { LANGUAGES, initializeLanguage, setLanguage, translatePage, t, errorText } from './i18n.js';
import { initializeAppearance } from './appearance.js';
import { readChoice, writeChoice } from './choices.js';

const presetLabels = { native: 'websitePresetNative', soft: 'websitePresetSoft',
  contrast: 'websitePresetContrast', chromium: 'websitePresetChromium' };
const $ = selector => document.querySelector(selector);
const isManager = document.documentElement.dataset.page === 'options';
let tab;
let suggestedAddress;
let sectionToReplace;
let snapshot;
let busy = false;
let pendingImport;
let displayedRule;
let editingId;
const openDomains = new Set();
const panelHighlightTimers = new WeakMap();
let refreshAppearance;
let ruleToastTimer;
let ruleDefaults = {};
let unsupportedTabReason;
let popupRulesPaused = false;
let autodetectEnabled = false;

const domainDefaultsFor = scope => ruleDefaults.domains?.[scope] ?? ruleDefaults;

const appearanceMenu = $('.appearance-menu');
const appearanceTrigger = appearanceMenu?.querySelector('summary');

if (appearanceMenu) {
  $('#close-appearance').addEventListener('click', () => {
    appearanceMenu.open = false;
    appearanceTrigger.focus({ preventScroll: true });
  });
  document.addEventListener('pointerdown', event => {
    if (appearanceMenu.open && !appearanceMenu.contains(event.target)) appearanceMenu.open = false;
  });
}

function initializeTooltip(trigger) {
  const reset = () => trigger.removeAttribute('data-tooltip-dismissed');
  (trigger.querySelector('button, label') ?? trigger.firstElementChild).addEventListener('pointerenter', reset);
  trigger.addEventListener('focusin', reset);
  trigger.querySelector('.tooltip').addEventListener('click', () => {
    trigger.removeAttribute('data-tooltip-open');
    trigger.setAttribute('data-tooltip-dismissed', '');
  });
}
for (const trigger of document.querySelectorAll('.has-tooltip')) initializeTooltip(trigger);
document.addEventListener('pointerdown', event => {
  for (const trigger of document.querySelectorAll('.has-tooltip[data-tooltip-open]')) {
    if (!trigger.contains(event.target)) trigger.removeAttribute('data-tooltip-open');
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const dialog = document.querySelector('dialog[open]');
  if (!dialog && appearanceMenu?.open) {
    event.preventDefault();
    appearanceMenu.open = false;
    appearanceTrigger.focus({ preventScroll: true });
    return;
  }
  const visible = [...(dialog ?? document).querySelectorAll('.has-tooltip:not([data-tooltip-dismissed]):is([data-tooltip-open], :has(> :is(button, label, .tooltip):hover, :focus-visible))')]
    .filter(trigger => getComputedStyle(trigger.querySelector('.tooltip')).visibility === 'visible');
  if (!visible.length) return;
  event.preventDefault();
  for (const trigger of visible) {
    trigger.removeAttribute('data-tooltip-open');
    trigger.setAttribute('data-tooltip-dismissed', '');
  }
});

const site = $('#site');
const siteLabel = $('#site-full');
const siteButton = $('#site-short');
const siteTooltip = $('#site-tooltip');

function fitSiteLabel() {
  if (site.hidden || !siteTooltip.textContent) return;
  const row = site.parentElement;
  const probe = $('#site-measure');
  const badge = $('#popup-rule-state');
  const remaining = badge.hidden ? row.clientWidth :
    row.clientWidth - badge.offsetWidth - parseFloat(getComputedStyle(row).columnGap);
  const lines = parseFloat(document.documentElement.style.fontSize) > 100 ? 2 : 1;
  const width = lines === 1 && remaining >= row.clientWidth / 2 ? remaining : row.clientWidth;
  const height = Math.ceil(parseFloat(getComputedStyle(site).lineHeight) * lines);
  site.style.maxInlineSize = probe.style.inlineSize = `${width}px`;
  const hostname = siteTooltip.textContent;
  const fits = value => {
    probe.textContent = value;
    return probe.scrollHeight <= height;
  };
  let label = hostname;
  if (!fits(hostname)) {
    const domain = regionalDomain(hostname)?.domain;
    const suffix = domain && hostname.endsWith(`.${domain}`) ? domain : '';
    const keepSuffix = suffix && fits(`${hostname[0]}…${suffix}`);
    const shorten = count => {
      const end = keepSuffix ? suffix.length : Math.ceil(count / 2);
      const start = keepSuffix ? count : count - end;
      return `${hostname.slice(0, start)}…${end ? hostname.slice(-end) : ''}`;
    };
    let low = keepSuffix ? 1 : 0;
    let high = hostname.length - (keepSuffix ? suffix.length : 0);
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (fits(shorten(middle))) low = middle;
      else high = middle;
    }
    label = shorten(low);
  }
  probe.textContent = '';
  siteButton.textContent = label;
  siteButton.hidden = label === hostname;
  siteLabel.hidden = !siteButton.hidden;
  if (siteButton.hidden) site.removeAttribute('data-tooltip-open');
}

function showSite(hostname = '') {
  site.hidden = !hostname;
  siteLabel.textContent = siteTooltip.textContent = hostname;
  siteButton.setAttribute('aria-label', hostname);
  fitSiteLabel();
}

if (site) {
  const observer = new ResizeObserver(fitSiteLabel);
  observer.observe(site.parentElement);
  observer.observe($('#popup-rule-state'));
  siteButton.addEventListener('click', () => {
    const open = site.toggleAttribute('data-tooltip-open');
    site.toggleAttribute('data-tooltip-dismissed', !open);
  });
  siteTooltip.addEventListener('click', () => site.removeAttribute('data-tooltip-open'));
}

const languageFlags = {
  en: 'gb', es: 'es', fr: 'fr', pt_PT: 'pt', it: 'it', zh_CN: 'cn', ja: 'jp', ko: 'kr', de: 'de'
};
const languageCard = $('.language-control');
let languageCardSize;
let languageCardAnimation;

if (isManager) {
  const editor = $('.rule-editor');
  const toolbar = $('.text-size-toolbar');
  const rulesPanel = $('#saved-rules-panel');
  const filters = $('#saved-rules-filters');
  let toolbarHeight = 0;
  let filtersHeight = 0;
  const updateStickyFilters = () => {
    const available = window.innerHeight - toolbarHeight;
    const remaining = available - filtersHeight;
    // Keep space for several rows when controls wrap or the viewport is short.
    rulesPanel.toggleAttribute('data-sticky-filters', filtersHeight > 0 &&
      remaining >= Math.max(240, available * .55));
  };
  // A tall editor scrolls with the page until its bottom fits in the viewport.
  new ResizeObserver(([entry]) => {
    editor.style.setProperty('--editor-height', `${entry.borderBoxSize[0].blockSize}px`);
  }).observe(editor);
  new ResizeObserver(([entry]) => {
    toolbarHeight = entry.borderBoxSize[0].blockSize;
    document.documentElement.style.setProperty('--text-toolbar-height', `${toolbarHeight}px`);
    updateStickyFilters();
  }).observe(toolbar);
  new ResizeObserver(([entry]) => {
    filtersHeight = entry.borderBoxSize[0].blockSize;
    rulesPanel.style.setProperty('--saved-rules-filters-height', `${filtersHeight}px`);
    updateStickyFilters();
  }).observe(filters);
  window.addEventListener('resize', updateStickyFilters);
  new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.borderBoxSize[0];
    languageCardSize = { width: inlineSize, height: blockSize };
  }).observe(languageCard);
  for (const [code, name] of Object.entries(LANGUAGES)) {
    const option = document.createElement('option');
    const flag = document.createElement('img');
    flag.src = `flags/${languageFlags[code]}.svg`;
    flag.alt = '';
    flag.className = 'language-option-flag';
    option.value = code;
    option.append(flag, name);
    $('#language').append(option);
  }
}

function updateLanguageFlag(choice) {
  const country = languageFlags[choice];
  const flag = $('#language-current-flag');
  if (country) flag.src = `flags/${country}.svg`;
  flag.hidden = !country;
  $('#language-auto-icon').hidden = Boolean(country);
}

function separatorEmphasis() {
  const level = readChoice($('#chromium-separators'));
  return level === 'medium' ? true : level === 'off' ? false : level;
}

function showSeparatorEmphasis(rule) {
  const level = rule?.emphasizeSeparators;
  writeChoice($('#chromium-separators'), level === true ? 'medium' : level || 'off');
}

function addressHost(url) {
  try { return normalizeRule({ url }).host; }
  catch { return undefined; }
}

function draftAddress() {
  return $('#address').value.replace(/[ \t]*[\r\n]+[ \t]*/g, '').trim();
}

function draft(enabled) {
  const url = draftAddress();
  const host = $('#regional').checked && addressHost(url);
  return {
    url, scope: readChoice($('#scope')),
    includeSubdomains: $('#subdomains').checked,
    includeSubpaths: $('#subpaths').checked,
    includeParentDomain: $('#parent-domain').checked,
    includeRegionalDomains: Boolean(host && regionalBaseForHost(host)),
    preset: readChoice($('#website-preset')),
    emphasizeSeparators: separatorEmphasis(),
    attenuateIntenseBackgrounds: $('#attenuate-intense-backgrounds').checked,
    enabled
  };
}

function selected() {
  try {
    const id = normalizeRule(draft(false)).id;
    return snapshot?.rules.find(rule => rule.id === id);
  } catch { return undefined; }
}

function pathExclusionForDraft() {
  if (isManager || !tab || readChoice($('#scope')) !== 'section') return undefined;
  try {
    const candidate = normalizeRule(draft(false));
    const exclusion = inheritedPathExclusion(snapshot?.matching, tab.url, candidate.includeSubpaths !== false);
    return exclusion?.id === candidate.id ? exclusion : undefined;
  } catch { return undefined; }
}

async function tabWarning(tab) {
  let url;
  try { url = new URL(tab.pendingUrl ?? tab.url); }
  catch { return 'protectedBrowserPage'; }
  if (isExtensionStore(url.href)) return 'protectedExtensionStore';
  if ((url.protocol === 'chrome-extension:' && url.hostname === 'mhjfbmdgcfjbbpaeojofohoefgiehjai') ||
      (url.protocol === 'file:' && /\.pdf$/i.test(url.pathname)) ||
      /^data:(?:application|text)\/pdf[;,]/i.test(url.href)) return 'protectedPdfViewer';
  if (url.protocol === 'chrome-extension:' ||
      (['chrome:', 'brave:', 'edge:', 'opera:', 'vivaldi:'].includes(url.protocol) && url.hostname === 'extensions')) {
    return 'protectedExtensionPage';
  }
  if (!['http:', 'https:'].includes(url.protocol)) return 'protectedBrowserPage';
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: () => /^(?:application|text)\/pdf$/i.test(document.contentType) ||
        Boolean(document.body?.firstElementChild?.matches('embed[type="application/pdf"][internalid]'))
    });
    if (frame?.result) return 'protectedPdfViewer';
  } catch {
    // Some browsers block scripting the top-level PDF wrapper.
    if (/\.pdf$/i.test(url.pathname)) return 'protectedPdfViewer';
  }
  return undefined;
}

function updateButton() {
  const isPathScope = readChoice($('#scope')) === 'section';
  $('#subpaths-option').hidden = !isPathScope;
  $('#subpaths').disabled = busy || !isPathScope;
  const host = addressHost(draftAddress());
  const regionalBase = host && regionalBaseForHost(host);
  const parent = $('#parent-domain');
  const parentDomain = regionalBase?.subdomain && regionalBase.domain;
  $('#parent-domain-option').hidden = !parentDomain;
  $('#subdomains').disabled = busy || Boolean(parentDomain && parent.checked);
  $('#regional').disabled = busy || !regionalBase;
  const needsResume = snapshot?.state.suspended || snapshot?.state.error;
  displayedRule = selected();
  const matching = snapshot?.matching;
  const inheritsActiveParent = !isManager && parent.checked && matching?.enabled && displayedRule?.id === matching.id;
  parent.disabled = busy || !parentDomain || inheritsActiveParent;
  if (parentDomain) {
    $('#parent-domain-label').textContent = t(inheritsActiveParent ? 'includeInheritedParentDomain' : 'includeParentDomain',
      { domain: parentDomain });
  }
  const excludePath = !displayedRule && pathExclusionForDraft();
  const disables = Boolean(excludePath || (displayedRule?.enabled && !needsResume));
  $('#toggle').toggleAttribute('data-disables', disables);
  $('#toggle').toggleAttribute('data-reenables', displayedRule?.enabled === false);
  if (isManager) {
    $('#toggle').textContent = t(disables ? 'disableSave' : 'enableSave');
  } else {
    const broadRule = displayedRule && (displayedRule.includeRegionalDomains ||
      inheritedExclusion({ ...displayedRule, enabled: true }, tab?.url));
    $('#popup-disable-label').textContent = excludePath ? t('excludePath') : broadRule
      ? t('disableInheritedRule', { scope: ruleHostPattern(displayedRule) + displayedRule.path.replace(/^\/$/, '') })
      : t('disableSave');
    const help = $('#toggle-help');
    help.dataset.i18n = excludePath ? 'excludePathHelp' : 'toggleHelp';
    help.textContent = t(help.dataset.i18n);
  }
  const protectedPage = !isManager && Boolean(unsupportedTabReason);
  const canEdit = isManager ? Boolean(snapshot) : Boolean(tab?.id) && !protectedPage;
  if (!isManager) {
    $('#scope').disabled = protectedPage;
    $('#protected-store-warning').hidden = !protectedPage;
    if (protectedPage) $('#protected-page-reason').textContent = t(unsupportedTabReason);
    const state = $('#popup-rule-state');
    state.hidden = !snapshot || !host || protectedPage;
    state.toggleAttribute('data-enabled', displayedRule?.enabled === true);
    state.toggleAttribute('data-disabled', displayedRule?.enabled === false);
    state.textContent = t(displayedRule ? (displayedRule.enabled ? 'enabled' : 'disabled') : 'unsavedScope');
    const active = snapshot?.state;
    const autodetectState = $('#popup-autodetect-state');
    const autodetectLabel = !protectedPage && active?.enabled && active.autodetectUrl
      ? t('autodetectApplied', { theme: t(presetLabels[active.preset ?? 'native']) }) : '';
    if (autodetectState.textContent !== autodetectLabel) autodetectState.textContent = autodetectLabel;
    const pausedState = $('#popup-rules-paused');
    const pausedLabel = autodetectEnabled ? t('autodetectPausedRules') : popupRulesPaused ? t('rulesPaused') : '';
    if (pausedState.textContent !== pausedLabel) pausedState.textContent = pausedLabel;
    const remove = $('#remove-popup-rule');
    const tabHost = !protectedPage && tab && addressHost(tab.url);
    const ownsRule = displayedRule && (displayedRule.host === tabHost ||
      (displayedRule.includeSubdomains && `www.${displayedRule.host}` === tabHost));
    const inheritsRule = !ownsRule && Boolean(displayedRule && tab && matchingRule([displayedRule], tab.url));
    remove.hidden = !ownsRule && !inheritsRule;
    remove.disabled = busy || !canEdit;
    if (inheritsRule) {
      remove.setAttribute('aria-disabled', 'true');
      remove.setAttribute('aria-describedby', 'remove-popup-rule-help');
    } else {
      remove.removeAttribute('aria-disabled');
      remove.removeAttribute('aria-describedby');
    }
    $('#remove-popup-rule-help').textContent = t(inheritsRule ? 'removeInheritedRuleHelp' : 'moveRuleToTrash');
    const exclusion = inheritedExclusion(matching, tab?.url);
    $('#exclude-host').hidden = !exclusion;
    $('#exclude-host').disabled = busy || !canEdit || !exclusion;
    $('#exclude-host').textContent = matching?.includeRegionalDomains && exclusion
      ? t('excludeRegionalHost', { host: exclusion.host })
      : t('excludeSubdomain');
  }
  $('#toggle').disabled = busy || !canEdit;
  $('#save').disabled = busy || !canEdit;
  $('#website-preset').disabled = busy || !canEdit;
  $('#chromium-separators').disabled = readChoice($('#website-preset')) === 'native';
  if (isManager) {
    $('#toggle').hidden = Boolean(editingId);
    $('#cancel-edit').hidden = !editingId;
    $('#remove-editor-rule').hidden = !editingId;
    $('#remove-editor-rule').disabled = busy;
    $('#export').disabled = busy || !snapshot;
    $('#import').disabled = busy || !snapshot;
    const pause = $('#pause-rules');
    pause.disabled = busy || !snapshot;
    pause.textContent = t(snapshot?.rulesPaused ? 'resumeRules' : 'pauseRules');
    pause.toggleAttribute('data-resume', snapshot?.rulesPaused === true);
    if (autodetectEnabled) {
      pause.setAttribute('aria-disabled', 'true');
      pause.setAttribute('aria-describedby', 'pause-rules-help');
    } else {
      pause.removeAttribute('aria-disabled');
      pause.removeAttribute('aria-describedby');
    }
    $('#pause-rules-help').hidden = !autodetectEnabled;
    $('#saved-rules-panel').toggleAttribute('data-paused', autodetectEnabled || snapshot?.rulesPaused === true);
    if (pendingImport) updateImportImpact();
    $('#confirm-import').disabled = busy || !pendingImport || !Object.values(importSelection()).some(Boolean);
    $('#empty-trash').disabled = busy || !snapshot?.trash?.length;
    updateGroupToggle();
  }
  try {
    const rule = normalizeRule(draft(false));
    const scope = rule.includeRegionalDomains
      ? t(rule.includeSubdomains ? 'scopeRegionalFamily' : rule.regionalSubdomain ? 'scopeRegionalSubdomain' : 'scopeRegional',
        { scope: ruleHostPattern(rule) + rule.path })
      : t(rule.includeSubdomains ? 'scopeFamily' : 'scopeExact', { scope: `${rule.host}${rule.path}` });
    const sectionHint = isPathScope
      ? t(rule.includeSubpaths === false ? 'scopeSectionExact' : rule.path === '/' ? 'scopeSectionRoot' : 'scopeSectionDescendants')
      : '';
    $('#scope-hint').textContent = [scope, sectionHint].filter(Boolean).join(' ');
  } catch { $('#scope-hint').textContent = ''; }
}

function matchesSearch(rule, query) {
  if ((ruleHostPattern(rule) + rule.path).toLowerCase().includes(query) ||
      (rule.host + rule.path).toLowerCase().includes(query)) return true;
  if (!rule.includeRegionalDomains) return false;
  try {
    const url = new URL(query.includes('://') ? query : `https://${query}`);
    return Boolean(matchingRule([rule], url.origin + rule.path)) &&
      (url.pathname === '/' || rule.path.toLowerCase().startsWith(url.pathname));
  } catch { return false; }
}

let ruleAddressCount = 0;
const ruleAddressObserver = new ResizeObserver(entries => {
  for (const { target } of entries) {
    if (!target.isConnected) {
      ruleAddressObserver.unobserve(target);
      continue;
    }
    const full = target.querySelector('.rule-address-full');
    const button = target.querySelector('button');
    const truncated = full.scrollWidth > target.clientWidth + 1;
    target.toggleAttribute('data-truncated', truncated);
    full.setAttribute('aria-hidden', String(truncated));
    button.hidden = !truncated;
    if (!truncated) target.removeAttribute('data-tooltip-open');
  }
});

function ruleHeading(rule, dateFormatter) {
  const heading = document.createElement('div');
  heading.className = 'rule-heading';
  const address = document.createElement('span');
  address.className = 'rule-address has-tooltip';
  const full = document.createElement('span');
  full.className = 'rule-address-full';
  const domain = document.createElement('strong');
  domain.textContent = `${rule.includeSubdomains ? '*.' : ''}${ruleHostPattern(rule)}`;
  const path = document.createElement('span');
  path.className = 'rule-path';
  path.textContent = rule.path;
  full.append(domain, path);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'rule-address-button';
  button.hidden = true;
  button.append(domain.cloneNode(true), path.cloneNode(true));
  const tooltip = document.createElement('span');
  tooltip.id = `rule-address-tooltip-${++ruleAddressCount}`;
  tooltip.className = 'tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.textContent = full.textContent;
  button.setAttribute('aria-describedby', tooltip.id);
  button.addEventListener('click', () => {
    const open = address.toggleAttribute('data-tooltip-open');
    address.toggleAttribute('data-tooltip-dismissed', !open);
  });
  address.append(full, button, tooltip);
  initializeTooltip(address);
  ruleAddressObserver.observe(address);
  heading.append(address);
  if (rule.includeSubpaths === false) {
    const scope = document.createElement('span');
    scope.className = 'rule-preset';
    scope.textContent = t('scopeSectionExact');
    heading.append(scope);
  }
  const state = document.createElement('span');
  state.className = 'rule-state';
  renderRuleState(state, rule.enabled);
  heading.append(state);
  if (rule.preset) {
    const preset = document.createElement('span');
    preset.className = 'rule-preset';
    preset.textContent = t(presetLabels[rule.preset]);
    heading.append(preset);
  }
  const createdAt = new Date(rule.createdAt);
  if (Number.isFinite(createdAt.getTime())) {
    const added = document.createElement('time');
    added.className = 'rule-added';
    added.dateTime = createdAt.toISOString();
    added.textContent = t('ruleAddedDate', { date: dateFormatter.format(createdAt) });
    heading.append(added);
  }
  return heading;
}

function renderRuleState(state, enabled) {
  state.toggleAttribute('data-disabled', !enabled);
  state.textContent = t(enabled ? 'enabled' : 'disabled');
}

function selectedSortOrder() {
  const descending = $('#sort-direction').hasAttribute('data-descending');
  if (readChoice($('#sort-rules')) === 'date') return descending ? 'newest' : 'oldest';
  return descending ? 'reverse-alphabetical' : 'alphabetical';
}

function updateGroupToggle() {
  const button = $('#toggle-domain-groups');
  const hasGroups = Boolean($('#rules .domain-group'));
  button.hidden = !$('#group-domains').checked;
  button.disabled = busy || !hasGroups;
  const label = t(hasGroups && !$('#rules .domain-group:not([open])') ? 'collapseAllGroups' : 'expandAllGroups');
  if (button.textContent !== label) button.textContent = label;
}

function showRule(rule) {
  sectionToReplace = undefined;
  const scope = rule ? (rule.path !== '/' || rule.includeSubpaths === false ? 'section' : 'website') :
    ruleDefaults.scope === 'section' ? 'section' : 'website';
  suggestedAddress = rule ? ruleAddress(rule) : '';
  if (!rule && tab) {
    const address = new URL(tab.url);
    suggestedAddress = address.origin + (scope === 'section' ? address.pathname : '/');
  }
  const tabSite = !isManager && tab && regionalBaseForHost(new URL(tab.url).host);
  const ruleSite = rule && regionalBaseForHost(rule.host);
  const pathDraft = !isManager && scope === 'section' && inheritedPathExclusion(rule, tab?.url);
  const inheritsParent = Boolean(!pathDraft && tabSite?.subdomain && rule?.includeSubdomains && ruleSite &&
    !ruleSite.subdomain && (rule.includeRegionalDomains ? tabSite.name === ruleSite.name : tabSite.domain === ruleSite.domain));
  if (inheritsParent) {
    const address = new URL(suggestedAddress);
    address.hostname = `${tabSite.subdomain}.${ruleSite.domain}`;
    suggestedAddress = address.href;
  }
  if (pathDraft) suggestedAddress = new URL(tab.url).origin + pathDraft.path;
  $('#address').value = suggestedAddress;
  writeChoice($('#scope'), scope);
  const domains = domainDefaultsFor(scope);
  $('#subpaths').checked = rule && !pathDraft ? rule.includeSubpaths !== false : domains.subpaths !== false;
  $('#subdomains').checked = !pathDraft && (rule ? rule.includeSubdomains && !inheritsParent : domains.subdomains === true);
  $('#parent-domain').checked = rule ? inheritsParent : domains.parentDomain === true;
  $('#regional').checked = !pathDraft && (rule ? rule.includeRegionalDomains === true : domains.regional === true);
  writeChoice($('#website-preset'), (rule ? rule.preset : ruleDefaults.preset) ?? 'native');
  showSeparatorEmphasis(rule ?? ruleDefaults);
  $('#attenuate-intense-backgrounds').checked = (rule ?? ruleDefaults).attenuateIntenseBackgrounds === true;
  updateButton();
}

function renderRules(previousEditedId) {
  const list = $('#rules');
  const rules = snapshot?.rules ?? [];
  const query = $('#search').value.trim().toLowerCase();
  const order = selectedSortOrder();
  const visible = orderRules(rules.filter(rule => matchesSearch(rule, query)), order, document.documentElement.lang);
  for (const group of list.querySelectorAll('.domain-group')) {
    if (group.open) openDomains.add(group.dataset.domain);
    else openDomains.delete(group.dataset.domain);
  }
  if (previousEditedId && previousEditedId !== editingId) {
    const previousButton = list.querySelector(`[data-rule-id="${CSS.escape(previousEditedId)}"]`);
    if (previousButton?.closest('.domain-group')?.open) {
      for (const [domain, group] of groupRulesByDomain(rules, rules, 'newest')) {
        if (group.some(rule => rule.id === editingId)) {
          openDomains.add(domain);
          break;
        }
      }
    }
  }
  list.replaceChildren();
  $('#rule-count').textContent = visible.length < rules.length
    ? t('ruleCount', { shown: visible.length, total: rules.length }) : '';
  if (!visible.length) list.textContent = t(rules.length ? 'noSearchResults' : 'noRules');
  const groups = $('#group-domains').checked
    ? groupRulesByDomain(visible, rules, order, document.documentElement.lang)
    : [[null, visible]];
  const completeGroups = query && $('#group-domains').checked
    ? new Map(groupRulesByDomain(rules, rules, 'newest')) : null;
  const dateFormatter = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium' });
  for (const [domain, group] of groups) {
    let container = list;
    if (domain) {
      container = document.createElement('details');
      container.className = 'domain-group';
      container.dataset.domain = domain;
      container.open = openDomains.has(domain);
      const title = document.createElement('summary');
      title.textContent = domain;
      container.append(title);
      list.append(container);
    }
    for (const rule of group) container.append(renderRule(rule, dateFormatter));
    if (domain) {
      const removeGroup = document.createElement('button');
      removeGroup.type = 'button';
      removeGroup.className = 'rule-remove remove-domain-group';
      removeGroup.textContent = t('removeDomainGroup');
      removeGroup.addEventListener('click', () => {
        const ids = (completeGroups?.get(domain) ?? group).map(rule => rule.id);
        const count = new Intl.NumberFormat(document.documentElement.lang).format(ids.length);
        if (window.confirm(t('confirmRemoveDomainGroup', { domain, count }))) {
          void request({ type: 'remove-group', ids }, { removedRow: container });
        }
      });
      container.append(removeGroup);
    }
  }
  updateGroupToggle();
}

function createRuleRow(rule, dateFormatter) {
  const item = document.createElement('div');
  item.className = 'rule';
  item.append(ruleHeading(rule, dateFormatter));
  const actions = document.createElement('div');
  actions.className = 'rule-actions';
  item.append(actions);
  return { item, actions };
}

function renderRule(rule, dateFormatter) {
  const { item, actions } = createRuleRow(rule, dateFormatter);
  const toggle = document.createElement('button');
  toggle.dataset.ruleId = rule.id;
  toggle.append(document.createElement('span'));
  renderRuleToggle(toggle, rule.enabled, item);
  toggle.addEventListener('click', () => {
    const current = snapshot.rules.find(entry => entry.id === rule.id);
    if (current) void request({ type: 'update', id: rule.id, patch: { enabled: !current.enabled } }, { retainedButton: toggle });
  });
  const edit = document.createElement('button');
  edit.className = 'rule-edit';
  edit.textContent = t('edit');
  edit.addEventListener('click', () => {
    editingId = rule.id;
    showRule(rule);
    $('#address').focus();
    highlightPanel($('.rule-editor'));
  });
  const remove = document.createElement('button');
  remove.className = 'rule-remove';
  remove.textContent = t('remove');
  remove.addEventListener('click', () => request({ type: 'remove', id: rule.id }, { removedRow: item }));
  actions.append(toggle, edit, remove);
  return item;
}

function highlightPanel(panel) {
  panel.classList.add('is-highlighted');
  clearTimeout(panelHighlightTimers.get(panel));
  panelHighlightTimers.set(panel, setTimeout(() => panel.classList.remove('is-highlighted'), 800));
}

function notifyRule(message) {
  const toast = $('#rule-toast');
  clearTimeout(ruleToastTimer);
  toast.textContent = t(message);
  ruleToastTimer = setTimeout(() => { toast.textContent = ''; }, 4000);
}

async function animateRuleHeight(target, direction = 'normal') {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const height = target.getBoundingClientRect().height;
  if (!height) return;
  const animation = target.animate([
    { height: `${height}px`, opacity: 1, overflow: 'hidden', boxSizing: 'border-box' },
    { height: '0px', opacity: 0, overflow: 'hidden', boxSizing: 'border-box',
      paddingBlock: '0px', borderBlockWidth: '0px', marginBlock: '0px' }
  ], { duration: 220, easing: 'ease-in-out', direction,
    fill: direction === 'reverse' ? 'backwards' : 'forwards' });
  await animation.finished.catch(() => {});
}

function animateRuleRemoval(row) {
  const group = row.parentElement;
  return animateRuleHeight(group.matches('.domain-group') && group.querySelectorAll(':scope > .rule').length === 1 ? group : row);
}

async function revealRestoredRule(id) {
  if (!id) return;
  const row = $(`[data-rule-id="${CSS.escape(id)}"]`)?.closest('.rule');
  if (!row) return;
  const group = row.closest('.domain-group');
  if (group) {
    group.open = true;
    highlightPanel(group);
  }
  highlightPanel(row);
  row.scrollIntoView({ block: 'nearest' });
  await animateRuleHeight(row, 'reverse');
}

function renderRuleToggle(button, enabled, item = button.closest('.rule')) {
  item.toggleAttribute('data-rule-disabled', !enabled);
  button.className = enabled ? 'rule-toggle rule-disable' : 'rule-toggle rule-enable';
  button.firstElementChild.textContent = t(enabled ? 'disable' : 'enable');
  button.dataset.alternateLabel = t(enabled ? 'enable' : 'disable');
  renderRuleState(item.querySelector('.rule-state'), enabled);
}

function renderTrash(entries) {
  $('#trash-count').textContent = new Intl.NumberFormat(document.documentElement.lang).format(entries.length);
  const list = $('#trash-rules');
  list.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('p');
    empty.textContent = t('trashEmpty');
    list.append(empty);
  }
  const dateFormatter = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium' });
  for (const { id, rule } of entries) {
    const { item, actions } = createRuleRow(rule, dateFormatter);
    const restore = document.createElement('button');
    restore.className = 'rule-edit';
    restore.textContent = t('restoreRule');
    restore.addEventListener('click', () => request({ type: 'restore', id }));
    const remove = document.createElement('button');
    remove.className = 'rule-remove';
    remove.textContent = t('deleteTrashRule');
    remove.addEventListener('click', async () => {
      const scope = `${rule.includeSubdomains ? '*.' : ''}${ruleHostPattern(rule)}${rule.path}`;
      if (!window.confirm(t('confirmDeleteTrashRule', { scope }))) return;
      const next = item.nextElementSibling?.querySelector('.rule-edit') ??
        item.previousElementSibling?.querySelector('.rule-edit');
      await request({ type: 'empty-trash', ids: [id] }, { removedRow: item });
      (next?.isConnected ? next : $('#trash-title')).focus({ preventScroll: true });
    });
    actions.append(restore, remove);
    list.append(item);
  }
}

function renderStatus(state) {
  $('#status').textContent = state.error ? errorText(state.error) : '';
}

function render(value, toggledButton, previousEditedId) {
  if (value.ruleDefaults) ruleDefaults = normalizeRuleDefaults(value.ruleDefaults);
  const previous = snapshot;
  snapshot = value;
  renderStatus(value.state);
  if (isManager) $('#diagnostic').textContent = JSON.stringify(value,
    (key, field) => key === 'iconCdnOrigin' || key === 'observedIconCdns' ? undefined : field, 2);
  if (editingId && !value.rules.some(rule => rule.id === editingId)) {
    editingId = undefined;
    showRule();
  }
  const toggledRule = toggledButton && value.rules.find(rule => rule.id === toggledButton.dataset.ruleId);
  const listUnchanged = toggledRule && previous.rules.length === value.rules.length &&
    value.rules.every((rule, index) => {
      const old = previous.rules[index];
      const comparable = rule === toggledRule ? { ...rule, enabled: old.enabled } : rule;
      return JSON.stringify(comparable) === JSON.stringify(old);
    });
  if (listUnchanged) renderRuleToggle(toggledButton, toggledRule.enabled);
  else if (isManager) renderRules(previousEditedId);
  if (isManager && (!toggledButton || JSON.stringify(previous.trash) !== JSON.stringify(value.trash))) {
    renderTrash(value.trash ?? []);
  }
  updateButton();
}

async function withBusy(operation, progress, statusElement = $('#status'), retainedButton) {
  if (busy) return;
  busy = true;
  if (progress) statusElement.textContent = progress;
  document.querySelectorAll('button, input, select, textarea').forEach(element => {
    if (element !== retainedButton) element.disabled = true;
  });
  try {
    return await operation();
  } catch (error) {
    statusElement.textContent = errorText(error);
    if (isManager) $('#diagnostic').textContent = String(error.message ?? error);
  } finally {
    busy = false;
    document.querySelectorAll('button, input, select, textarea').forEach(element => { element.disabled = false; });
    updateButton();
  }
}

async function request(message, { retainedButton, removedRow } = {}) {
  const hadFocus = retainedButton && document.activeElement === retainedButton;
  await withBusy(async () => {
    const restoredId = message.type === 'restore'
      ? snapshot?.trash?.find(entry => entry.id === message.id)?.rule.id
      : undefined;
    const value = await send(message);
    if (message.replacedSectionId) sectionToReplace = undefined;
    if (editingId && message.type === 'replace-scope') editingId = normalizeRule(message.rule).id;
    if (removedRow) await animateRuleRemoval(removedRow);
    render(value, retainedButton, message.type === 'replace-scope' ? message.id : undefined);
    if (['exclude-inherited-host', 'exclude-inherited-path'].includes(message.type) && value.matching) showRule(value.matching);
    if (isManager && (message.type === 'save' || message.type === 'replace-scope')) {
      showSavedScope(message.rule);
      notifyRule('ruleSaved');
    }
    if (message.type === 'remove' || message.type === 'remove-group') {
      notifyRule('ruleTrashed');
      if (isManager) highlightPanel($('.trash-panel'));
      else showRule(value.matching);
    }
    if (isManager && message.type === 'restore') {
      notifyRule('ruleRestored');
      await revealRestoredRule(restoredId);
    }
    if (isManager && message.type === 'empty-trash') notifyRule('trashRuleDeleted');
  }, isManager ? t('saving') : undefined, $('#status'), retainedButton);
  if (hadFocus && !retainedButton.isConnected) {
    $(`[data-rule-id="${CSS.escape(message.id)}"]`)?.focus({ preventScroll: true });
  }
}

async function send(message) {
  const response = await requestWithTimeout(chrome.runtime, isManager ? message : { ...message, tabId: tab.id });
  if (response.error) throw new Error(response.error);
  return response;
}

$('#pause-rules')?.addEventListener('click', event => {
  if (!snapshot || autodetectEnabled) return;
  void request({ type: 'pause-rules', paused: !snapshot.rulesPaused }, { retainedButton: event.currentTarget });
});

function showSavedScope(draftRule) {
  if (!draftRule.includeParentDomain) return;
  const saved = selected();
  if (saved) showRule(saved);
}

function selectExistingParentScope(checkbox) {
  if (isManager || checkbox.id !== 'parent-domain') return false;
  const rule = draft(false);
  const current = displayedRule;
  const exact = normalizeRule({ ...rule, includeParentDomain: false,
    includeSubdomains: false, includeRegionalDomains: false });
  const exactRule = snapshot?.rules.find(entry => entry.id === exact.id);
  if (!exactRule) return false;
  if (!checkbox.checked && current?.includeSubdomains) {
    showRule(exactRule);
    return true;
  }
  if (checkbox.checked && current?.id === exactRule.id) {
    const parent = selected() ?? (rule.includeRegionalDomains ? undefined
      : snapshot.rules.find(entry => entry.id === normalizeRule({ ...rule, includeRegionalDomains: true }).id));
    if (parent) {
      showRule(parent);
      return true;
    }
  }
  return false;
}

function saveCheckboxChange(event) {
  const checkbox = event.currentTarget;
  sectionToReplace = undefined;
  const previous = displayedRule;
  if (!previous || busy || (isManager && previous.id !== editingId)) {
    updateButton();
    return;
  }
  if (selectExistingParentScope(checkbox)) return;
  const rule = { ...draft(previous.enabled), preset: previous.preset };
  void withBusy(async () => {
    try {
      const value = await send({ type: 'replace-scope', id: previous.id, rule });
      if (editingId) editingId = normalizeRule(rule).id;
      render(value, undefined, previous.id);
      if (isManager) {
        showSavedScope(rule);
        notifyRule('ruleSaved');
      }
    } catch (error) {
      checkbox.checked = !checkbox.checked;
      throw error;
    }
  }, isManager ? t('saving') : undefined);
}

$('#export')?.addEventListener('click', () => withBusy(async () => {
  const { backup } = await send({ type: 'export' });
  const blob = new Blob([JSON.stringify(backup, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'native-dark-mode-rules.json';
  document.body.append(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000); }
  $('#backup-status').textContent = t('exportFullPrepared', { rules: backup.rules.length, trash: backup.trash?.length ?? 0 });
}, t('exportPreparing'), $('#backup-status')));

$('#import')?.addEventListener('click', () => {
  $('#import-file').value = '';
  $('#import-file').click();
});

$('#import-file')?.addEventListener('change', async () => {
  const file = $('#import-file').files[0];
  if (!file) return;
  const ready = await withBusy(async () => {
    pendingImport = undefined;
    if (file.size > MAX_BACKUP_BYTES) throw new Error('Choose a JSON backup smaller than 1 MiB.');
    const text = await file.text();
    const preview = await send({ type: 'preview-import', text });
    const { summary } = preview;
    // An unpacked extension can briefly serve a new UI alongside an older worker.
    const existing = !Array.isArray(preview.removedRules) && Array.isArray(preview.removedIds)
      ? (await send({ type: 'status' })).rules
      : undefined;
    const removedRules = previewRemovals(preview, existing);
    const removals = $('#import-removals');
    removals.replaceChildren(...removedRules.map(rule => {
      const entry = document.createElement('li');
      entry.textContent = `${rule.includeSubdomains ? '*.' : ''}${ruleHostPattern(rule)}${rule.path}`;
      return entry;
    }));
    removals.scrollTop = 0;
    pendingImport = { text, removedRules, summary, trashCount: preview.trashCount ?? 0,
      available: preview.available ?? { rules: true } };
    for (const [key, id] of [['rules', 'rules'], ['trash', 'trash'], ['ruleDefaults', 'defaults']]) {
      const input = $(`#import-${id}-part`);
      input.disabled = pendingImport.available[key] !== true;
      input.checked = !input.disabled && key === 'rules';
    }
    $('#import-parts-note').textContent = t('importPartsNote', { count: preview.trashCount ?? 0 });
    writeChoice($('#conflict-policy'), 'keep');
    $('#import-summary').textContent = t('previewSummary', { added: summary.added, matching: summary.updated });
    $('#import-status').textContent = '';
    updateImportImpact();
    $('#backup-status').textContent = t('fileValidated');
    return true;
  }, t('validating'), $('#backup-status'));
  if (ready) $('#import-preview').showModal();
});

function importSelection() {
  return Object.fromEntries([['rules', 'rules'], ['trash', 'trash'], ['ruleDefaults', 'defaults']].map(([key, id]) => {
    const input = $(`#import-${id}-part`);
    return [key, Boolean(input?.checked && pendingImport?.available[key] === true)];
  }));
}

function updateImportImpact() {
  for (const [key, id] of [['rules', 'rules'], ['trash', 'trash'], ['ruleDefaults', 'defaults']]) {
    $(`#import-${id}-part`).disabled = busy || pendingImport?.available[key] !== true;
  }
  const policy = readChoice($('#conflict-policy'));
  const selection = importSelection();
  if (pendingImport) {
    $('#import-summary').textContent = t('previewSummary', {
      added: pendingImport.summary.added, matching: pendingImport.summary.updated });
    $('#import-parts-note').textContent = t('importPartsNote', { count: pendingImport.trashCount });
  }
  $('#import-summary').hidden = !selection.rules;
  const replacing = selection.rules && policy === 'replace-all';
  $('#conflict-policy').disabled = busy || !selection.rules;
  $('#import-defaults-impact').hidden = !selection.ruleDefaults;
  $('#confirm-import').disabled = busy || !pendingImport || !Object.values(selection).some(Boolean);
  const removedCount = pendingImport?.removedRules.length ?? 0;
  $('#confirm-import').toggleAttribute('data-destructive', replacing);
  $('#import-impact').hidden = !selection.rules;
  $('#import-impact').textContent = replacing
    ? t('importRemovalImpact', { count: removedCount })
    : t('importKeepImpact');
  $('#import-removals').hidden = !replacing || !removedCount;
}

function cancelImport() {
  pendingImport = undefined;
  $('#backup-status').textContent = t('importCanceled');
  updateButton();
}

$('#conflict-policy')?.addEventListener('change', updateImportImpact);
$('#import-parts')?.addEventListener('change', updateImportImpact);
function dismissImport() {
  if (busy) return;
  $('#import-preview').close();
  cancelImport();
  $('#import').focus({ preventScroll: true });
}

function dismissOnBackdrop(dialog, dismiss) {
  dialog?.addEventListener('click', event => {
    if (event.target !== dialog || busy) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
  });
}

const discardSettingsDialog = $('#discard-settings-dialog');
let settingsToDiscard;
discardSettingsDialog?.addEventListener('close', () => {
  if (discardSettingsDialog.returnValue === 'discard') settingsToDiscard?.close();
  settingsToDiscard = undefined;
});

function guardSettingsDialog(dialog, form, ...closeButtons) {
  if (!dialog) return;
  let original;
  const read = () => JSON.stringify(Array.from(form.querySelectorAll('input, select'), field =>
    field.matches('[type=checkbox], [type=radio]') ? field.checked : field.value));
  function dismiss() {
    if (form.querySelector('button[type=submit]:disabled')) return;
    if (read() === original) {
      dialog.close();
    } else {
      settingsToDiscard = dialog;
      discardSettingsDialog.returnValue = '';
      discardSettingsDialog.showModal();
    }
  }
  for (const button of closeButtons) button.addEventListener('click', dismiss);
  dismissOnBackdrop(dialog, dismiss);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  });
  return () => {
    original = read();
    dialog.showModal();
  };
}

$('#cancel-import')?.addEventListener('click', dismissImport);
$('#close-import')?.addEventListener('click', dismissImport);
dismissOnBackdrop($('#import-preview'), dismissImport);
$('#import-preview')?.addEventListener('cancel', event => {
  event.preventDefault();
  dismissImport();
});

$('#confirm-import')?.addEventListener('click', async () => {
  if (!pendingImport || busy) return;
  const conflictPolicy = readChoice($('#conflict-policy'));
  const selection = importSelection();
  if (!Object.values(selection).some(Boolean)) return;
  if (selection.rules && conflictPolicy === 'replace-all') {
    const count = pendingImport.removedRules.length;
    const warning = count ? `\n\n${t('importRemovalImpact', { count })}` : '';
    if (!window.confirm(t('confirmReplaceAll') + warning)) return;
  }
  const imported = await withBusy(async () => {
    const value = await send({ type: 'import', text: pendingImport.text,
      confirmedRemovalIds: pendingImport.removedRules.map(rule => rule.id), conflictPolicy, selection });
    render(value);
    const { added, updated, skipped } = value.importSummary;
    pendingImport = undefined;
    $('#import-preview').close();
    $('#backup-status').textContent = [
      selection.rules ? t('importSaved', { added, updated, skipped }) : '',
      selection.trash ? t('importTrashSaved', { added: value.importSummary.trashAdded, skipped: value.importSummary.trashSkipped }) : '',
      selection.ruleDefaults ? t('importDefaultsSaved') : ''
    ].filter(Boolean).join(' ');
    return true;
  }, t('importing'), $('#import-status'));
  (imported ? $('#import') : $('#confirm-import')).focus();
});

$('#language')?.addEventListener('change', async event => {
  if (busy) return;
  const select = event.currentTarget;
  const hadFocus = document.activeElement === select;
  const root = document.documentElement;
  root.setAttribute('data-changing-language', '');
  await withBusy(async () => {
    const previousSize = languageCardSize ?? languageCard.getBoundingClientRect();
    await setLanguage(select.value);
    updateLanguageFlag(select.value);
    translatePage();
    refreshAppearance?.();
    if (snapshot) render(snapshot);
    languageCardAnimation?.cancel();
    const { width, height } = languageCard.getBoundingClientRect();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches &&
        (Math.abs(width - previousSize.width) > .5 || Math.abs(height - previousSize.height) > .5)) {
      languageCardAnimation = languageCard.animate([
        { width: `${previousSize.width}px`, height: `${previousSize.height}px` },
        { width: `${width}px`, height: `${height}px` }
      ], { duration: 200, easing: 'ease-out' });
    }
  });
  if (hadFocus) select.focus({ preventScroll: true });
  requestAnimationFrame(() => root.removeAttribute('data-changing-language'));
});

$('#toggle').addEventListener('click', () => {
  const rule = selected();
  const exclusion = !rule && pathExclusionForDraft();
  if (exclusion) {
    void request({ type: 'exclude-inherited-path', url: tab.url, ruleId: snapshot.matching.id,
      includeSubpaths: exclusion.includeSubpaths !== false }, { retainedButton: $('#toggle') });
    return;
  }
  const needsResume = snapshot?.state.suspended || snapshot?.state.error;
  void request({ type: 'save', replacedSectionId: sectionToReplace?.id,
    rule: draft(!rule?.enabled || Boolean(needsResume)) });
});
$('#save').addEventListener('click', () => {
  void request({
    type: editingId ? 'replace-scope' : 'save', id: editingId, replacedSectionId: sectionToReplace?.id,
    rule: draft(sectionToReplace?.enabled ?? selected()?.enabled ?? false)
  });
});
$('#cancel-edit')?.addEventListener('click', () => { editingId = undefined; showRule(); });
$('#search')?.addEventListener('input', () => renderRules());
async function saveListPreferences() {
  renderRules();
  try {
    await chrome.storage.local.set({ ruleListPreferences: { order: selectedSortOrder(), group: $('#group-domains').checked } });
  } catch (error) { $('#status').textContent = errorText(error); }
}
$('#sort-rules')?.addEventListener('change', saveListPreferences);
$('#sort-direction')?.addEventListener('click', event => {
  event.currentTarget.toggleAttribute('data-descending');
  void saveListPreferences();
});
$('#group-domains')?.addEventListener('change', saveListPreferences);
$('#toggle-domain-groups')?.addEventListener('click', () => {
  const open = Boolean($('#rules .domain-group:not([open])'));
  for (const group of document.querySelectorAll('#rules .domain-group')) group.open = open;
  updateGroupToggle();
});
$('#rules')?.addEventListener('toggle', updateGroupToggle, true);
$('#empty-trash')?.addEventListener('click', async () => {
  const ids = snapshot?.trash?.map(entry => entry.id) ?? [];
  if (!ids.length || !window.confirm(t('confirmEmptyTrash'))) return;
  await withBusy(async () => {
    const value = await send({ type: 'empty-trash', ids });
    const panel = $('.trash-panel');
    const before = panel.getBoundingClientRect().height;
    render(value);
    $('#trash-status').textContent = '';
    notifyRule('trashEmptied');
    const after = panel.getBoundingClientRect().height;
    if (before !== after && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const animation = panel.animate([before, after].map(height => ({
        height: `${height}px`, boxSizing: 'border-box', overflow: 'hidden'
      })), { duration: 220, easing: 'ease-in-out' });
      await animation.finished.catch(() => {});
    }
  }, undefined, $('#trash-status'));
  ($('#empty-trash').disabled ? $('#trash-title') : $('#empty-trash')).focus();
});
$('#manage')?.addEventListener('click', async () => {
  try { await chrome.runtime.openOptionsPage(); }
  catch (error) { $('#status').textContent = errorText(error); }
});
$('#manage-extension').addEventListener('click', async () => {
  const agent = navigator.userAgent;
  const details = `extensions/?id=${chrome.runtime.id}`;
  const url = /\bOPR\//.test(agent) ? 'opera://extensions/' :
    `${/\bEdg\//.test(agent) ? 'edge' : 'chrome'}://${details}`;
  try { await chrome.tabs.create({ url }); }
  catch (error) { $('#status').textContent = errorText(error); }
});
$('#exclude-host')?.addEventListener('click', () => request({ type: 'exclude-inherited-host', url: tab.url }));
const removeRuleDialog = $('#remove-rule-dialog');
const ruleToRemove = () => isManager ? snapshot?.rules.find(rule => rule.id === editingId) : displayedRule;
const removeRuleButton = $('#remove-editor-rule, #remove-popup-rule');
removeRuleButton.addEventListener('click', () => {
  const rule = ruleToRemove();
  if (removeRuleButton.hidden || removeRuleButton.hasAttribute('aria-disabled') || busy || !rule) return;
  $('#remove-rule-address').textContent = `${rule.includeSubdomains ? '*.' : ''}${ruleHostPattern(rule)}${rule.path}`;
  removeRuleDialog.dataset.ruleId = rule.id;
  removeRuleDialog.showModal();
});
removeRuleDialog?.addEventListener('submit', event => {
  event.preventDefault();
  const { ruleId } = removeRuleDialog.dataset;
  removeRuleDialog.close();
  if (event.submitter?.value === 'remove' && !removeRuleButton.hidden &&
      !removeRuleButton.hasAttribute('aria-disabled') && ruleToRemove()?.id === ruleId) {
    void request({ type: 'remove', id: ruleId });
  }
});
function refreshDraftScope() {
  const rule = selected();
  if (rule) writeChoice($('#website-preset'), rule.preset ?? 'native');
  if (rule) showSeparatorEmphasis(rule);
  if (rule || (displayedRule && !sectionToReplace)) {
    $('#attenuate-intense-backgrounds').checked = (rule ?? ruleDefaults).attenuateIntenseBackgrounds === true;
  }
  updateButton();
}
$('#address').addEventListener('input', () => {
  sectionToReplace = undefined;
  refreshDraftScope();
});
$('#scope').addEventListener('change', event => {
  if (!event.target.matches('input[name="scope"]')) return;
  const address = $('#address');
  const scope = readChoice($('#scope'));
  const isSuggested = address.value === suggestedAddress;
  sectionToReplace = scope === 'website' && !isManager && displayedRule &&
    (displayedRule.path !== '/' || displayedRule.includeSubpaths === false)
    ? displayedRule : undefined;
  if (scope === 'website') {
    const url = draft(false).url;
    if (url) {
      try {
        const base = new URL(url.includes('://') ? url : `https://${url}`);
        if (['http:', 'https:'].includes(base.protocol) && !base.username && !base.password) {
          address.value = `${base.origin}/`;
          if (isSuggested) suggestedAddress = address.value;
        }
      } catch { /* Leave incomplete addresses available for editing. */ }
    }
  } else if (tab && isSuggested) {
    const scopeAddress = new URL(address.value);
    const tabAddress = new URL(tab.url);
    const inherited = inheritedPathExclusion(snapshot?.matching, tab.url);
    const section = inherited || scopeAddress.host === tabAddress.host ? tabAddress : scopeAddress;
    section.pathname = tabAddress.pathname;
    section.search = '';
    section.hash = '';
    suggestedAddress = section.href;
    address.value = suggestedAddress;
    if (inherited) {
      $('#subpaths').checked = domainDefaultsFor('section').subpaths !== false;
      for (const id of ['subdomains', 'regional', 'parent-domain']) $('#' + id).checked = false;
    }
  }
  refreshDraftScope();
});
$('#website-preset').addEventListener('change', event => {
  if (event.target.name !== 'website-preset') return;
  updateButton();
  const rule = selected();
  if (!rule || busy) return;
  void withBusy(async () => {
    try {
      const value = await send({ type: 'update', id: rule.id,
        patch: { preset: readChoice($('#website-preset')) } });
      render(value);
      showSeparatorEmphasis(selected());
      if (isManager) notifyRule('ruleSaved');
    } catch (error) {
      writeChoice($('#website-preset'), rule.preset ?? 'native');
      throw error;
    }
  }, isManager ? t('saving') : undefined);
});
$('#chromium-separators').addEventListener('change', event => {
  if (event.target.name !== 'separator-emphasis') return;
  const rule = selected();
  if (!rule || busy) return;
  const emphasizeSeparators = separatorEmphasis();
  void withBusy(async () => {
    try {
      const value = await send({ type: 'update', id: rule.id, patch: { emphasizeSeparators } });
      render(value);
      showSeparatorEmphasis(value.rules.find(saved => saved.id === rule.id));
      if (isManager) notifyRule('ruleSaved');
    } catch (error) {
      showSeparatorEmphasis(rule);
      throw error;
    }
  }, isManager ? t('saving') : undefined);
});
$('#attenuate-intense-backgrounds').addEventListener('change', event => {
  const input = event.target, rule = selected();
  if (!rule || busy) return;
  const attenuateIntenseBackgrounds = input.checked;
  const hadFocus = document.activeElement === input;
  void withBusy(async () => {
    try {
      const value = await send({ type: 'update', id: rule.id, patch: { attenuateIntenseBackgrounds } });
      render(value);
      if (isManager) notifyRule('ruleSaved');
    } catch (error) {
      input.checked = rule.attenuateIntenseBackgrounds === true;
      throw error;
    }
  }, isManager ? t('saving') : undefined).finally(() => {
    if (hadFocus && document.activeElement === document.body) input.focus({ preventScroll: true });
  });
});
$('#subdomains').addEventListener('change', saveCheckboxChange);
$('#subpaths').addEventListener('change', saveCheckboxChange);
$('#regional').addEventListener('change', saveCheckboxChange);
$('#parent-domain').addEventListener('change', saveCheckboxChange);

const defaultsDialog = $('#rule-defaults');
const popupAutodetect = $('#popup-autodetect');
popupAutodetect?.addEventListener('change', async () => {
  popupAutodetect.disabled = true;
  try {
    const response = await requestWithTimeout(chrome.runtime, { type: 'toggle-autodetect', enabled: popupAutodetect.checked });
    if (response.error) throw new Error(response.error);
    popupAutodetect.checked = autodetectEnabled = response.autodetect.enabled;
    updateButton();
  } catch (error) {
    const { autodetect } = await chrome.storage.local.get('autodetect');
    popupAutodetect.checked = normalizeAutodetect(autodetect).enabled;
    $('#status').textContent = errorText(error);
  } finally {
    popupAutodetect.disabled = false;
  }
});
const autodetectDialog = $('#autodetect');
const openAutodetectSettings = guardSettingsDialog(autodetectDialog, $('#autodetect-form'),
  $('#close-autodetect'), $('#cancel-autodetect'));
const autodetectPreset = $('#autodetect-preset');
const autodetectSeparators = $('#autodetect-separators');
const autodetectAttenuation = $('#autodetect-attenuate-intense-backgrounds');
const autodetectCache = $('#autodetect-cache');
const clearAutodetectCache = $('#clear-autodetect-cache');
const confirmClearAutodetectCache = $('#confirm-clear-autodetect-cache');
const searchAutodetectCache = $('#search-autodetect-cache');
const autodetectCacheHours = $('#autodetect-cache-hours');
const legacyCacheLabels = { apply: 'autodetectCacheApply', skip: 'autodetectCacheSkip' };
let cacheView = { cache: {}, canClear: false };

function renderAutodetectCache(focusIndex) {
  const list = $('#autodetect-cache-list');
  const status = $('#autodetect-cache-status');
  const query = searchAutodetectCache.value.trim().toLowerCase();
  list.replaceChildren();
  const entries = Object.entries(cacheView.cache)
    .map(([address, entry]) => {
      const detail = entry.temporary && address.endsWith('/:item');
      const label = detail ? address.replace(/\/:item$/, '') : address;
      const noteKey = entry.temporary
        ? (detail ? 'autodetectCacheSessionDetail' : 'autodetectCacheSessionView')
        : legacyCacheLabels[entry.decision];
      return { address, label, note: noteKey ? t(noteKey) : '' };
    })
    .filter(({ label, note }) => `${label} ${note}`.toLowerCase().includes(query))
    .sort((a, b) => a.address.localeCompare(b.address));
  status.textContent = entries.length ? '' : t(Object.keys(cacheView.cache).length ? 'autodetectCacheNoMatches' : 'autodetectCacheEmpty');
  for (const [index, { address, label, note }] of entries.entries()) {
    const row = document.createElement('div');
    row.className = 'rule';
    const path = document.createElement('div');
    path.textContent = label;
    if (note) {
      const description = document.createElement('div');
      description.className = 'note';
      description.textContent = note;
      path.append(description);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'rule-remove';
    remove.textContent = t('remove');
    path.id = `autodetect-cache-address-${index}`;
    remove.setAttribute('aria-describedby', path.id);
    remove.addEventListener('click', async () => {
      await commitAutodetectCache({ type: 'delete-autodetect-cache-entry', address }, index);
      if (remove.isConnected) remove.focus();
    });
    row.append(path, remove);
    list.append(row);
  }
  list.inert = false;
  clearAutodetectCache.disabled = !(cacheView.canClear ?? Object.keys(cacheView.cache).length > 0);
  if (focusIndex !== undefined) {
    const buttons = list.querySelectorAll('button');
    (buttons[Math.min(focusIndex, buttons.length - 1)] ?? searchAutodetectCache).focus();
  }
}

searchAutodetectCache?.addEventListener('input', () => renderAutodetectCache());

async function commitAutodetectCache(message, focusIndex) {
  const list = $('#autodetect-cache-list');
  const wasClearable = !clearAutodetectCache.disabled;
  list.inert = true;
  searchAutodetectCache.disabled = true;
  clearAutodetectCache.disabled = true;
  try {
    cacheView = await send(message);
    searchAutodetectCache.disabled = false;
    renderAutodetectCache(focusIndex);
  } catch (error) {
    $('#autodetect-cache-status').textContent = errorText(error);
    list.inert = false;
    searchAutodetectCache.disabled = false;
    clearAutodetectCache.disabled = !wasClearable;
  }
}

clearAutodetectCache?.addEventListener('click', () => {
  confirmClearAutodetectCache.returnValue = '';
  confirmClearAutodetectCache.showModal();
});
confirmClearAutodetectCache?.addEventListener('close', async () => {
  if (confirmClearAutodetectCache.returnValue !== 'clear') return;
  await commitAutodetectCache({ type: 'clear-autodetect-cache' });
  (clearAutodetectCache.disabled ? autodetectCache.querySelector('summary') : clearAutodetectCache).focus();
});

autodetectCache?.addEventListener('toggle', async () => {
  if (!autodetectCache.open) return;
  const list = $('#autodetect-cache-list');
  list.replaceChildren();
  clearAutodetectCache.disabled = true;
  searchAutodetectCache.disabled = true;
  try {
    cacheView = await send({ type: 'list-autodetect-cache' });
    if (autodetectCache.open) {
      searchAutodetectCache.disabled = false;
      renderAutodetectCache();
    }
  } catch (error) {
    $('#autodetect-cache-status').textContent = errorText(error);
  }
});

$('#open-autodetect')?.addEventListener('click', async () => {
  const { autodetect } = await chrome.storage.local.get('autodetect');
  const settings = normalizeAutodetect(autodetect);
  $('#autodetect-enabled').checked = settings.enabled;
  autodetectCacheHours.value = settings.cacheHours;
  writeChoice(autodetectPreset, settings.preset);
  const level = settings.emphasizeSeparators;
  writeChoice(autodetectSeparators, level === true ? 'medium' : level || 'off');
  autodetectSeparators.disabled = settings.preset === 'native';
  autodetectAttenuation.checked = settings.attenuateIntenseBackgrounds === true;
  autodetectAttenuation.disabled = settings.preset !== 'chromium';
  $('#autodetect-status').textContent = '';
  searchAutodetectCache.value = '';
  autodetectCache.open = false;
  openAutodetectSettings();
});
autodetectPreset?.addEventListener('change', () => {
  const preset = readChoice(autodetectPreset);
  autodetectSeparators.disabled = preset === 'native';
  autodetectAttenuation.disabled = preset !== 'chromium';
});
$('#autodetect-form')?.addEventListener('submit', async event => {
  event.preventDefault();
  const level = readChoice(autodetectSeparators);
  const value = { enabled: $('#autodetect-enabled').checked, preset: readChoice(autodetectPreset),
    emphasizeSeparators: level === 'medium' ? true : level === 'off' ? false : level,
    attenuateIntenseBackgrounds: autodetectAttenuation.checked,
    cacheHours: Number(autodetectCacheHours.value) };
  event.submitter.disabled = true;
  try {
    const { pausedRules } = await send({ type: 'save-autodetect', value });
    autodetectDialog.close();
    if (pausedRules) notifyRule('autodetectPausedRules');
  } catch (error) {
    $('#autodetect-status').textContent = errorText(error);
  } finally {
    event.submitter.disabled = false;
  }
});

const defaultsForm = $('#rule-defaults-form');
const openDefaultsSettings = guardSettingsDialog(defaultsDialog, defaultsForm,
  $('#close-rule-defaults'), $('#cancel-rule-defaults'));
const domainDefaultFields = ['subdomains', 'regional', 'parentDomain'];

$('#open-rule-defaults')?.addEventListener('click', () => {
  writeChoice($('#default-scope'), ruleDefaults.scope);
  writeChoice($('#default-preset'), ruleDefaults.preset);
  const level = ruleDefaults.emphasizeSeparators;
  writeChoice($('#default-separators'), level === true ? 'medium' : level);
  $('#default-attenuate-intense-backgrounds').checked = ruleDefaults.attenuateIntenseBackgrounds === true;
  for (const scope of ['website', 'section']) {
    const source = domainDefaultsFor(scope);
    for (const name of domainDefaultFields) {
      defaultsForm.elements[`${scope}-${name}`].checked = source[name] === true;
    }
  }
  defaultsForm.elements['section-subpaths'].checked = domainDefaultsFor('section').subpaths !== false;
  $('#rule-defaults-status').textContent = '';
  openDefaultsSettings();
});

defaultsForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const domains = Object.fromEntries(['website', 'section'].map(scope => [
    scope, Object.fromEntries(domainDefaultFields.map(name => [name, defaultsForm.elements[`${scope}-${name}`].checked]))
  ]));
  domains.section.subpaths = defaultsForm.elements['section-subpaths'].checked;
  const level = readChoice($('#default-separators'));
  const next = {
    scope: readChoice($('#default-scope')),
    preset: readChoice($('#default-preset')),
    emphasizeSeparators: level === 'medium' ? true : level === 'off' ? false : level,
    attenuateIntenseBackgrounds: $('#default-attenuate-intense-backgrounds').checked,
    domains
  };
  event.submitter.disabled = true;
  try {
    await send({ type: 'save-defaults', value: next });
    ruleDefaults = next;
    if (!editingId && !draftAddress()) showRule();
    defaultsDialog.close();
  } catch (error) {
    $('#rule-defaults-status').textContent = errorText(error);
  } finally {
    event.submitter.disabled = false;
  }
});

try {
  const language = await initializeLanguage();
  translatePage();
  refreshAppearance = await initializeAppearance();
  const settings = await chrome.storage.local.get(['ruleDefaults', 'autodetect', 'rulesPaused']);
  popupRulesPaused = settings.rulesPaused === true;
  autodetectEnabled = normalizeAutodetect(settings.autodetect).enabled;
  ruleDefaults = normalizeRuleDefaults(settings.ruleDefaults);
  if (popupAutodetect) {
    popupAutodetect.checked = autodetectEnabled;
    popupAutodetect.disabled = false;
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || (!changes.rulesPaused && !changes.autodetect)) return;
    if (changes.autodetect) {
      autodetectEnabled = normalizeAutodetect(changes.autodetect.newValue).enabled;
      if (popupAutodetect) popupAutodetect.checked = autodetectEnabled;
    }
    if (changes.rulesPaused) {
      popupRulesPaused = changes.rulesPaused.newValue === true;
      if (snapshot) snapshot.rulesPaused = popupRulesPaused;
    }
    if (!busy) updateButton();
  });
  if (isManager) {
    $('#language').value = language;
    updateLanguageFlag(language);
    const { ruleListPreferences } = await chrome.storage.local.get('ruleListPreferences');
    const order = ruleListPreferences?.order;
    writeChoice($('#sort-rules'), order === 'newest' || order === 'oldest' ? 'date' : 'alphabetical');
    $('#sort-direction').toggleAttribute('data-descending', order === 'newest' || order === 'reverse-alphabetical');
    $('#group-domains').checked = Boolean(ruleListPreferences?.group);
  }
  if (!isManager) {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('The active tab could not be found.');
    unsupportedTabReason = await tabWarning(tab);
    if (unsupportedTabReason) {
      const address = tab.pendingUrl ?? tab.url;
      const webAddress = address && /^https?:\/\//i.test(address) ? new URL(address) : undefined;
      showSite(webAddress?.hostname);
    } else {
      tab.url ??= tab.pendingUrl;
      const tabAddress = new URL(tab.url);
      showSite(tabAddress.hostname);
      chrome.storage.onChanged.addListener((changes, area) => {
        const state = changes[`tab:${tab?.id}`]?.newValue;
        if (area !== 'session' || !state || !snapshot) return;
        snapshot.state = state;
        if (busy) return;
        renderStatus(state);
        updateButton();
      });
    }
  }
  if (isManager || !unsupportedTabReason) {
    render(await send({ type: 'status' }));
    showRule(snapshot.matching);
    if (isManager) {
      $('#open-rule-defaults').disabled = false;
      $('#open-autodetect').disabled = false;
    }
  }
  updateButton();
} catch (error) {
  tab = undefined;
  if (!isManager) $('#site').hidden = true;
  $('#status').textContent = errorText(error);
  updateButton();
} finally {
  $('#website-preset').removeAttribute('data-loading');
}
