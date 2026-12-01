import { regionalBaseForHost, regionalDomain } from './domains.js';
import { iconCdnPolicy } from './cdn-icon-resource.js';
import { pageLooksLight } from './autodetect.js';
import { autodetectCacheKey, autodetectSessionView } from './autodetect-view.js';

export const CUSTOM_PRESETS = ['soft', 'contrast', 'chromium'];

const millisecondsPerHour = 60 * 60 * 1000;
const autodetectCacheHours = [24, 48, 168, 336, 720, 4320, 8760];

function validAutodetectDecision(entry, now, cacheHours) {
  if (entry?.decision === 'apply' || entry?.decision === 'skip') return true;
  if (entry?.decision !== 'light') return false;
  const detectedAt = entry.detectedAt ?? entry.expiresAt - 24 * millisecondsPerHour;
  return validAutodetectTime(detectedAt, now, cacheHours);
}

function validAutodetectTime(detectedAt, now, cacheHours) {
  return Number.isFinite(detectedAt) && detectedAt > 0 && detectedAt <= now &&
    now - detectedAt < cacheHours * millisecondsPerHour;
}

export function isExtensionStore(address) {
  try {
    const url = new URL(address);
    return ['http:', 'https:'].includes(url.protocol) &&
      (url.hostname === 'chromewebstore.google.com' ||
        (url.hostname === 'chrome.google.com' && /^\/webstore(?:\/|$)/.test(url.pathname)));
  } catch { return false; }
}

export function ruleAddress({ host, path }) {
  // Use a scheme that preserves an explicitly stored port.
  return `${host.endsWith(':443') ? 'http' : 'https'}://${host}${path}`;
}

export function ruleHostPattern(rule) {
  if (!rule.includeRegionalDomains) return rule.host;
  const prefix = rule.regionalSubdomain ? `${rule.regionalSubdomain}.` : '';
  return `${prefix}${rule.regionalName}.*`;
}

function canonicalHost(url) {
  return regionalDomain(url.hostname)?.subdomain === 'www' ? url.host.slice(4) : url.host;
}

export function orderRules(rules, order, locale) {
  const ordered = [...rules];
  if (order === 'newest') {
    return ordered.reverse().sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }
  if (order === 'oldest') {
    return ordered.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  }
  const collator = new Intl.Collator(locale);
  const direction = order === 'reverse-alphabetical' ? -1 : 1;
  const key = rule => ruleHostPattern(rule) + rule.path;
  return ordered.sort((a, b) => direction * collator.compare(key(a), key(b)));
}

export function groupRulesByDomain(ordered, allRules, order, locale) {
  const regionalNames = new Set(allRules.filter(rule => rule.includeRegionalDomains).map(rule => rule.regionalName));
  const groups = new Map();
  for (const rule of ordered) {
    const site = regionalDomain(rule.host);
    const domain = regionalNames.has(site?.name) ? `${site.name}.*` :
      site?.domain ?? rule.host.replace(/^www\./, '');
    if (!groups.has(domain)) groups.set(domain, []);
    groups.get(domain).push(rule);
  }
  if (order === 'newest' || order === 'oldest') return groups;
  const collator = new Intl.Collator(locale);
  const direction = order === 'reverse-alphabetical' ? -1 : 1;
  return [...groups].sort(([first], [second]) => direction * collator.compare(first, second));
}

export const isSeparatorEmphasis = value => [false, true, 'very-low', 'low', 'high', 'maximum'].includes(value);
export const palettePresets = ['soft', 'contrast'];

export function normalizeRule(input) {
  const url = new URL(input.url.includes('://') ? input.url : `https://${input.url}`);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter an HTTP or HTTPS website without credentials.');
  }
  const path = input.scope === 'website' ? '/' : url.pathname.replace(/\/+$/, '') || '/';
  const exactPath = input.scope !== 'website' && input.includeSubpaths === false;
  const parent = input.includeParentDomain && regionalBaseForHost(url.hostname);
  if (parent?.subdomain) url.hostname = parent.domain;
  const includeSubdomains = Boolean(input.includeSubdomains || parent?.subdomain);
  // Preserve the existing normalization of broader www-prefixed rules.
  let host = includeSubdomains && url.hostname.startsWith('www.') && url.hostname.slice(4).includes('.')
    ? url.host.slice(4) : canonicalHost(url);
  const identity = [host, path, includeSubdomains];
  let regional;
  if (input.includeRegionalDomains === true) {
    regional = regionalBaseForHost(url.host);
    if (!regional) throw new Error('Regional domains are not available for this hostname.');
    host = regional.subdomain ? `${regional.subdomain}.${regional.domain}` : regional.domain;
    identity[0] = ruleHostPattern({ includeRegionalDomains: true, regionalName: regional.name,
      regionalSubdomain: regional.subdomain });
    identity.push(true);
  }
  if (exactPath && path === '/') identity.push('exact-path');
  // Older rules may have separate levels. Prefer the selected theme's saved value.
  const previousLevels = input.paletteSeparatorEmphasis;
  const selectedLevel = palettePresets.includes(input.preset) ? previousLevels?.[input.preset] : undefined;
  const emphasizeSeparators = [selectedLevel, input.emphasizeSeparators, previousLevels?.soft, previousLevels?.contrast]
    .find(level => level && isSeparatorEmphasis(level));
  const cdnOrigin = iconCdnOrigin(input.iconCdnOrigin);
  const observedIconCdns = normalizeObservedIconCdns(input.observedIconCdns);
  return {
    id: JSON.stringify(identity),
    host, path, includeSubdomains,
    ...(exactPath ? { includeSubpaths: false } : {}),
    ...(regional ? { includeRegionalDomains: true, regionalName: regional.name } : {}),
    ...(regional?.subdomain ? { regionalSubdomain: regional.subdomain } : {}),
    enabled: Boolean(input.enabled),
    ...(CUSTOM_PRESETS.includes(input.preset) ? { preset: input.preset } : {}),
    ...(emphasizeSeparators ? { emphasizeSeparators } : {}),
    ...(input.attenuateIntenseBackgrounds === true ? { attenuateIntenseBackgrounds: true } : {}),
    ...(cdnOrigin ? { iconCdnOrigin: cdnOrigin } : {}),
    ...(observedIconCdns.length ? { observedIconCdns } : {})
  };
}

export function iconCdnOrigin(value) {
  if (typeof value !== 'string' || value.length > 260) return undefined;
  let url;
  try { url = new URL(value.trim()); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.href !== url.origin + '/' ||
      !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]*$/i.test(url.hostname) ||
      /\.(?:localhost|local|internal|test|onion)$/i.test(url.hostname)) return undefined;
  return url.origin;
}

export const maxObservedIconCdns = 8;

function normalizeObservedIconCdns(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.slice(0, maxObservedIconCdns).map(iconCdnOrigin).filter(Boolean))];
}

export function matchingRule(rules, address) {
  let url;
  try { url = new URL(address); } catch { return undefined; }
  if (!['http:', 'https:'].includes(url.protocol)) return undefined;
  const regional = url.port ? undefined : regionalBaseForHost(url.hostname);
  const currentHost = canonicalHost(url);
  return rules.filter(rule => {
    const host = new URL(ruleAddress(rule));
    const localMatch = currentHost === rule.host || (
      rule.includeSubdomains && url.port === host.port && url.hostname.endsWith(`.${host.hostname}`)
    );
    const prefix = rule.regionalSubdomain ?? '';
    const subdomain = regional?.subdomain;
    const hostMatches = rule.includeRegionalDomains
      ? regional && regional.name === rule.regionalName && (
        subdomain === prefix || (rule.includeSubdomains && (!prefix || subdomain.endsWith(`.${prefix}`)))
      )
      : localMatch;
    return hostMatches && (rule.includeSubpaths === false
      ? (url.pathname.replace(/\/+$/, '') || '/') === rule.path
      : rule.path === '/' || url.pathname === rule.path || url.pathname.startsWith(`${rule.path}/`));
  }).sort((a, b) => b.path.length - a.path.length ||
    Number(Boolean(a.includeRegionalDomains)) - Number(Boolean(b.includeRegionalDomains)) ||
    (a.includeRegionalDomains && b.includeRegionalDomains
      ? (b.regionalSubdomain?.length ?? 0) - (a.regionalSubdomain?.length ?? 0)
      : b.host.length - a.host.length) ||
    Number(a.includeSubdomains) - Number(b.includeSubdomains) ||
    Number(a.includeSubpaths !== false) - Number(b.includeSubpaths !== false))[0];
}

export function inheritedExclusion(rule, address) {
  if (!rule?.enabled || !matchingRule([rule], address)) return undefined;
  const url = new URL(address);
  if (canonicalHost(url) === rule.host) return undefined;
  if (!rule.includeRegionalDomains) {
    const parent = new URL(ruleAddress(rule)).hostname;
    if (!rule.includeSubdomains || !url.hostname.endsWith(`.${parent}`) || url.hostname === `www.${parent}`) return undefined;
  }
  return normalizeRule({ url: url.origin + rule.path, scope: 'section', enabled: false,
    includeSubpaths: rule.includeSubpaths });
}

export function inheritedPathExclusion(rule, address, includeSubpaths) {
  if (!rule?.enabled || !matchingRule([rule], address)) return undefined;
  const url = new URL(address);
  if (url.username || url.password) return undefined;
  const exclusion = normalizeRule({ url: address, scope: 'section', includeSubpaths, enabled: false,
    preset: rule.preset, emphasizeSeparators: rule.emphasizeSeparators,
    attenuateIntenseBackgrounds: rule.attenuateIntenseBackgrounds });
  return exclusion.path.length > rule.path.length ? exclusion : undefined;
}

function normalizeStoredRule(stored) {
  const rule = normalizeRule({ url: ruleAddress(stored), scope: 'section', enabled: stored.enabled,
    includeSubdomains: stored.includeSubdomains, includeRegionalDomains: stored.includeRegionalDomains,
    preset: stored.preset, includeSubpaths: stored.includeSubpaths, emphasizeSeparators: stored.emphasizeSeparators,
    iconCdnOrigin: stored.iconCdnOrigin, attenuateIntenseBackgrounds: stored.attenuateIntenseBackgrounds,
    observedIconCdns: stored.observedIconCdns,
    paletteSeparatorEmphasis: stored.paletteSeparatorEmphasis });
  if (Number.isSafeInteger(stored.createdAt)) rule.createdAt = stored.createdAt;
  return rule;
}

export function normalizeRuleDefaults(input = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const domains = Object.fromEntries(['website', 'section'].map(scope => {
    const settings = source.domains?.[scope] ?? source;
    return [scope, {
      subdomains: settings.subdomains === true, regional: settings.regional === true,
      parentDomain: settings.parentDomain === true,
      ...(scope === 'section' ? { subpaths: settings.subpaths !== false } : {})
    }];
  }));
  return { scope: source.scope === 'section' ? 'section' : 'website',
    preset: CUSTOM_PRESETS.includes(source.preset) ? source.preset : 'native',
    ...(source.attenuateIntenseBackgrounds === true ? { attenuateIntenseBackgrounds: true } : {}),
    emphasizeSeparators: isSeparatorEmphasis(source.emphasizeSeparators) ? source.emphasizeSeparators : false, domains };
}

export function normalizeAutodetect(input) {
  return { enabled: input?.enabled === true,
    preset: CUSTOM_PRESETS.includes(input?.preset) ? input.preset : 'native',
    emphasizeSeparators: isSeparatorEmphasis(input?.emphasizeSeparators) ? input.emphasizeSeparators : false,
    ...(input?.attenuateIntenseBackgrounds === true ? { attenuateIntenseBackgrounds: true } : {}),
    cacheHours: autodetectCacheHours.includes(input?.cacheHours) ? input.cacheHours : 24 };
}

export function selectWebsiteTheme(rule, paused, settings, address) {
  if (settings.enabled) {
    const view = autodetectSessionView(address);
    return { ...settings, preset: settings.preset === 'native' ? undefined : settings.preset,
      autodetectUrl: view ?? autodetectCacheKey(address) ?? address, ...(view ? { watchFragmentViews: true } : {}) };
  }
  return paused || rule?.enabled === false ? undefined : rule;
}

export class RuleManager {
  constructor(api, controller) {
    this.api = api;
    this.controller = controller;
    this.mutations = Promise.resolve();
    this.autodetectCacheRevision = 0;
  }

  async list() {
    const rules = (await this.api.storage.local.get('rules')).rules ?? [];
    return this.normalizeStoredRules(rules);
  }

  normalizeStoredRules(rules) {
    // Upgrade legacy www aliases and discard obsolete image fields. If an
    // explicit parent rule already exists, keep it over the old www alias.
    const normalized = new Map();
    for (const stored of rules) {
      const rule = normalizeStoredRule(stored);
      const alias = stored.host !== rule.host;
      if (!normalized.has(rule.id) || (!alias && normalized.get(rule.id).alias)) {
        normalized.set(rule.id, { rule, alias });
      }
    }
    return [...normalized.values()].map(entry => entry.rule);
  }

  enqueueMutation(operation) {
    const result = this.mutations.catch(() => {}).then(operation);
    this.mutations = result;
    return result;
  }

  mutate(operation) {
    return this.enqueueMutation(async () => {
      const rules = await operation(await this.list());
      await this.api.storage.local.set({ rules });
      return rules;
    });
  }

  async configuration() {
    return { rules: await this.list(), trash: await this.listTrash(),
      ruleDefaults: normalizeRuleDefaults((await this.api.storage.local.get('ruleDefaults')).ruleDefaults) };
  }

  mutateConfiguration(operation) {
    return this.enqueueMutation(async () => {
      const patch = operation(await this.configuration());
      await this.api.storage.local.set(patch);
      return patch;
    });
  }

  saveDefaults(value) {
    return this.enqueueMutation(() => this.api.storage.local.set({ ruleDefaults: normalizeRuleDefaults(value) }));
  }

  async ruleActivation() {
    const { rulesPaused, autodetect } = await this.api.storage.local.get(['rulesPaused', 'autodetect']);
    return { rulesPaused: rulesPaused === true, autodetect: normalizeAutodetect(autodetect) };
  }

  setRulesPaused(rulesPaused) {
    return this.enqueueMutation(async () => {
      if (!(await this.autodetectSettings()).enabled) await this.api.storage.local.set({ rulesPaused });
    });
  }

  async autodetectSettings() {
    return normalizeAutodetect((await this.api.storage.local.get('autodetect')).autodetect);
  }

  saveAutodetect(value) {
    return this.enqueueMutation(async () => this.writeAutodetect(await this.autodetectSettings(), normalizeAutodetect(value)));
  }

  setAutodetectEnabled(enabled) {
    return this.enqueueMutation(async () => {
      const previous = await this.autodetectSettings();
      return this.writeAutodetect(previous, { ...previous, enabled });
    });
  }

  async writeAutodetect(previous, autodetect) {
    const pausedRules = autodetect.enabled && !previous.enabled;
    await this.api.storage.local.set({ autodetect });
    return { autodetect, pausedRules };
  }

  async autodetectCacheSnapshot(includeViews = true) {
    const [{ autodetectCache }, { cacheHours }, tabCaches] = await Promise.all([
      this.api.storage.local.get('autodetectCache'), this.autodetectSettings(), includeViews ? this.viewCaches() : {}
    ]);
    const now = Date.now();
    const entries = Object.entries(autodetectCache ?? {});
    const cache = Object.fromEntries(entries.filter(([address, entry]) =>
      autodetectCacheKey(address) === address && validAutodetectDecision(entry, now, cacheHours)));
    const views = Object.values(tabCaches);
    for (const tabViews of views) {
      for (const [address, detectedAt] of Object.entries(tabViews)) {
        if (validAutodetectTime(detectedAt, now, cacheHours) && detectedAt > (cache[address]?.detectedAt ?? 0)) {
          cache[address] = { decision: 'light', detectedAt, temporary: true };
        }
      }
    }
    return { cache, canClear: entries.length > 0 || views.length > 0 };
  }

  async listAutodetectCache() {
    return (await this.autodetectCacheSnapshot(false)).cache;
  }

  async viewCaches() {
    return Object.fromEntries(Object.entries(await this.api.storage.session.get(null))
      .filter(([key]) => key.startsWith('autodetectViews:')));
  }

  async cachedAutodetectDecision(tab, settings) {
    const key = !tab.incognito && autodetectCacheKey(tab.url);
    if (!key) return this.cachedViewDecision(tab, settings.cacheHours);
    const { autodetectCache } = await this.api.storage.local.get('autodetectCache');
    const entry = autodetectCache?.[key];
    return validAutodetectDecision(entry, Date.now(), settings.cacheHours) ? entry.decision : undefined;
  }

  async cachedViewDecision(tab, cacheHours) {
    const view = !tab.incognito && autodetectSessionView(tab.url);
    if (!view || !Number.isInteger(tab.id)) return undefined;
    const key = `autodetectViews:${tab.id}`;
    const values = await this.api.storage.session.get(key);
    return validAutodetectTime(values[key]?.[view], Date.now(), cacheHours) ? 'light' : undefined;
  }

  rememberViewDecision(tabId, view, revision, cacheHours) {
    return this.enqueueMutation(async () => {
      if (revision !== this.autodetectCacheRevision) return;
      const key = `autodetectViews:${tabId}`;
      const values = await this.api.storage.session.get(key);
      const now = Date.now();
      const recent = Object.entries(values[key] ?? {}).filter(([address, timestamp]) =>
        address !== view && validAutodetectTime(timestamp, now, cacheHours)).slice(-15);
      await this.api.storage.session.set({ [key]: Object.fromEntries([...recent, [view, now]]) });
    });
  }

  async rendererConfiguration(tab) {
    this.rendererConfigurationRead ??= this.api.storage.local.get([
      'rules', 'rulesPaused', 'autodetect', 'autodetectCache'
    ]).then(({ rules, rulesPaused, autodetect, autodetectCache }) => ({
      rules: this.normalizeStoredRules(rules ?? []), paused: rulesPaused === true,
      settings: normalizeAutodetect(autodetect), autodetectCache
    })).catch(error => {
      this.invalidateRendererConfiguration();
      throw error;
    });
    const { rules, paused, settings, autodetectCache } = await this.rendererConfigurationRead;
    const key = settings.enabled && !tab.incognito && autodetectCacheKey(tab.url);
    const entry = key && autodetectCache?.[key];
    const cached = validAutodetectDecision(entry, Date.now(), settings.cacheHours) ? entry.decision : undefined;
    return { rule: matchingRule(rules, tab.url ?? ''), paused, settings,
      cached: cached ?? (settings.enabled ? await this.cachedViewDecision(tab, settings.cacheHours) : undefined) };
  }

  invalidateRendererConfiguration() {
    this.rendererConfigurationRead = undefined;
  }

  clearAutodetectCache() {
    return this.enqueueMutation(async () => {
      await this.api.storage.local.set({ autodetectCache: {} });
      const viewKeys = Object.keys(await this.viewCaches());
      if (viewKeys.length) await this.api.storage.session.remove(viewKeys);
      this.autodetectCacheRevision++;
    });
  }

  updateAutodetectCache(address, decision, revision = this.autodetectCacheRevision) {
    return this.enqueueMutation(async () => {
      const cache = await this.listAutodetectCache();
      const key = autodetectCacheKey(address);
      if (!key) return cache;
      if (decision === 'light' && revision === this.autodetectCacheRevision && !cache[key]) {
        cache[key] = { decision, detectedAt: Date.now() };
      } else if (cache[key] && decision === 'forget') {
        delete cache[key];
      } else return cache;
      await this.api.storage.local.set({ autodetectCache: cache });
      return cache;
    });
  }

  async forgetAutodetectCacheEntry(address) {
    if (autodetectCacheKey(address)) {
      await this.updateAutodetectCache(address, 'forget');
    } else if (typeof address === 'string') {
      await this.enqueueMutation(async () => {
        const remaining = {}, emptyKeys = [];
        for (const [key, views] of Object.entries(await this.viewCaches())) {
          if (!Object.hasOwn(views, address)) continue;
          delete views[address];
          if (Object.keys(views).length) remaining[key] = views;
          else emptyKeys.push(key);
        }
        if (Object.keys(remaining).length) await this.api.storage.session.set(remaining);
        if (emptyKeys.length) await this.api.storage.session.remove(emptyKeys);
        this.autodetectCacheRevision++;
      });
    }
    return this.autodetectCacheSnapshot();
  }

  save(input, replacedSectionId) {
    const rule = normalizeRule(input);
    return this.mutate(rules => {
      const section = rules.find(existing => existing.id === replacedSectionId);
      if (replacedSectionId) {
        const broader = section && (section.path !== '/' || section.includeSubpaths === false) &&
          normalizeRule({ ...section, url: ruleAddress(section), scope: 'website' });
        if (!broader || broader.id !== rule.id) {
          throw new Error('The original rule changed. Reopen the popup to edit it.');
        }
      }
      const existing = rules.find(entry => entry.id === rule.id);
      const createdAt = existing ? existing.createdAt : section?.createdAt ?? Date.now();
      const keepCdn = input.iconCdnOrigin === undefined && existing?.iconCdnOrigin;
      const keepAttenuation = input.attenuateIntenseBackgrounds === undefined &&
        (existing ?? section)?.attenuateIntenseBackgrounds;
      const replacement = { ...rule, ...(keepCdn ? { iconCdnOrigin: keepCdn } : {}),
        ...(existing?.observedIconCdns ? { observedIconCdns: existing.observedIconCdns } : {}),
        ...(keepAttenuation ? { attenuateIntenseBackgrounds: true } : {}),
        ...(createdAt === undefined ? {} : { createdAt }) };
      const remaining = rules.filter(entry => entry.id !== replacedSectionId);
      if (!existing) return [...remaining, replacement];
      return remaining.map(entry => entry.id === rule.id ? replacement : entry);
    });
  }

  async excludeInheritedHost(tabId, expectedUrl) {
    const { url } = await this.api.tabs.get(tabId);
    return this.mutate(rules => {
      const exclusion = url === expectedUrl && inheritedExclusion(matchingRule(rules, url), url);
      if (!exclusion) throw new Error('The tab no longer inherits a rule. Reopen the popup.');
      return [...rules, { ...exclusion, createdAt: Date.now() }];
    });
  }

  excludeInheritedPath(tabId, expectedUrl, expectedRuleId, includeSubpaths) {
    return this.mutate(async rules => {
      const { url, pendingUrl } = await this.api.tabs.get(tabId);
      const current = url === expectedUrl && (!pendingUrl || pendingUrl === url) && matchingRule(rules, url);
      const exclusion = current?.id === expectedRuleId && typeof includeSubpaths === 'boolean' &&
        inheritedPathExclusion(current, url, includeSubpaths);
      if (!exclusion || rules.some(rule => rule.id === exclusion.id)) {
        throw new Error('The tab no longer inherits a rule. Reopen the popup.');
      }
      return [...rules, { ...exclusion, createdAt: Date.now() }];
    });
  }

  replaceScope(id, input) {
    const target = normalizeRule(input);
    return this.mutate(rules => {
      const current = rules.find(rule => rule.id === id);
      if (!current) throw new Error('The original rule changed. Reopen the popup to edit it.');
      if (target.id !== id && rules.some(rule => rule.id === target.id)) {
        // Narrowing to a saved scope keeps its explicit settings.
        const narrowsScope = (current.includeSubdomains && !target.includeSubdomains) ||
          (current.includeRegionalDomains && !target.includeRegionalDomains);
        if (narrowsScope && normalizeRule({
          ...input,
          includeSubdomains: current.includeSubdomains || target.includeSubdomains,
          includeRegionalDomains: current.includeRegionalDomains || target.includeRegionalDomains
        }).id === current.id) {
          return rules.filter(rule => rule.id !== id);
        }
        throw new Error('A rule already exists for this scope. Edit it from the saved list.');
      }
      return rules.map(rule => rule.id === id ? { ...target, enabled: current.enabled,
        ...(target.id === current.id && input.iconCdnOrigin === undefined && current.iconCdnOrigin ?
          { iconCdnOrigin: current.iconCdnOrigin } : {}),
        ...(target.host === current.host && target.path === current.path && current.observedIconCdns ?
          { observedIconCdns: current.observedIconCdns } : {}),
        ...(current.createdAt === undefined ? {} : { createdAt: current.createdAt }) } : rule);
    });
  }

  noteIconCdn(tabId, address, value) {
    const origin = iconCdnOrigin(value);
    if (!origin) return;
    return this.enqueueMutation(async () => {
      const { rulesPaused, autodetect } = await this.ruleActivation();
      if (rulesPaused || autodetect.enabled) return;
      const rules = await this.list();
      const { url, pendingUrl } = await this.api.tabs.get(tabId);
      if (url !== address || (pendingUrl && pendingUrl !== url) || new URL(url).origin === origin) return;
      const rule = matchingRule(rules, url);
      if (!rule?.enabled || !rule.preset) return;
      const previous = rule.observedIconCdns ?? [];
      if (previous.includes(origin) || previous.length >= maxObservedIconCdns) return;
      const next = { ...rule, observedIconCdns: [...previous, origin] };
      await this.api.storage.local.set({ rules: rules.map(entry => entry === rule ? next : entry) });
    });
  }

  update(id, patch) {
    return this.mutate(rules => rules.map(rule => {
      if (rule.id !== id) return rule;
      const next = { ...rule };
      if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
      if (CUSTOM_PRESETS.includes(patch.preset)) next.preset = patch.preset;
      else if (patch.preset === 'native') delete next.preset;
      if (patch.emphasizeSeparators === false) delete next.emphasizeSeparators;
      else if (isSeparatorEmphasis(patch.emphasizeSeparators)) next.emphasizeSeparators = patch.emphasizeSeparators;
      if (patch.attenuateIntenseBackgrounds === true) next.attenuateIntenseBackgrounds = true;
      else if (patch.attenuateIntenseBackgrounds === false) delete next.attenuateIntenseBackgrounds;
      const cdnOrigin = iconCdnOrigin(patch.iconCdnOrigin);
      if (patch.iconCdnOrigin === '') delete next.iconCdnOrigin;
      else if (cdnOrigin) next.iconCdnOrigin = cdnOrigin;
      return next;
    }));
  }

  remove(id) {
    return this.removeMany([id]);
  }

  removeMany(ids) {
    const confirmed = new Set(ids);
    return this.enqueueMutation(async () => {
      const rules = await this.list();
      const removed = rules.filter(rule => confirmed.has(rule.id));
      if (!removed.length) return;
      const trash = await this.listTrash();
      await this.api.storage.local.set({ rules: rules.filter(rule => !confirmed.has(rule.id)),
        trash: [...removed.map(rule => ({ id: crypto.randomUUID(), rule })), ...trash] });
    });
  }

  async listTrash() {
    const trash = (await this.api.storage.local.get('trash')).trash ?? [];
    return trash.map(entry => ({ ...entry, rule: normalizeStoredRule(entry.rule) }));
  }

  emptyTrash(ids) {
    const confirmed = new Set(ids);
    return this.enqueueMutation(async () => {
      const trash = await this.listTrash();
      await this.api.storage.local.set({ trash: trash.filter(entry => !confirmed.has(entry.id)) });
    });
  }

  restore(id) {
    return this.enqueueMutation(async () => {
      const trash = await this.listTrash();
      const deleted = trash.find(entry => entry.id === id);
      if (!deleted) return;
      const rules = await this.list();
      if (rules.some(rule => rule.id === deleted.rule.id)) {
        throw new Error('A rule already exists for this scope. Edit it from the saved list.');
      }
      await this.api.storage.local.set({ rules: [...rules, deleted.rule], trash: trash.filter(entry => entry.id !== id) });
    });
  }

  apply(tabId, resume = false, { loading = false, restored = false } = {}) {
    return this.controller.reconcile(tabId, async () => {
      const tab = await this.api.tabs.get(tabId);
      if (isExtensionStore(tab.pendingUrl ?? tab.url)) return undefined;
      const [rules, { rulesPaused, autodetect: settings }] = await Promise.all([this.list(), this.ruleActivation()]);
      const theme = selectWebsiteTheme(matchingRule(rules, tab.url ?? ''), rulesPaused, settings, tab.url);
      if (!theme) return undefined;
      const policy = iconCdnPolicy(theme, tab.url);
      const resolved = policy && policy.origin !== theme.iconCdnOrigin ? { ...theme, iconCdnOrigin: policy.origin } : theme;
      if (!settings.enabled) return restored ? { ...resolved, immediate: true } : resolved;
      if ((tab.pendingUrl && tab.pendingUrl !== tab.url) || !/^https?:\/\//i.test(tab.url ?? '')) return undefined;
      const cached = await this.cachedAutodetectDecision(tab, settings);
      if (cached === 'skip') return undefined;
      if (!cached && (loading || tab.pendingUrl)) return undefined;
      const automatic = cached || restored ? { ...resolved, immediate: true } : resolved;
      if (cached) return automatic;
      const key = !tab.incognito && autodetectCacheKey(tab.url);
      const view = !tab.incognito && autodetectSessionView(tab.url);
      return { ...automatic, probe: async () => {
          const revision = this.autodetectCacheRevision;
          try {
            const [sample] = await this.api.scripting.executeScript({
              target: { tabId }, injectImmediately: true, func: pageLooksLight, args: [tab.url]
            });
            if (sample?.result !== true) return false;
            const current = await this.api.tabs.get(tabId);
            if (current.url !== tab.url || current.pendingUrl) return false;
            if (current.status !== 'complete') {
              // A subframe can mark the tab as loading after the main document
              // completes. Confirm the top document has not been replaced.
              const [top] = await this.api.scripting.executeScript({
                target: { tabId, frameIds: [0] }, injectImmediately: true, args: [tab.url],
                func: address => location.href === address && document.readyState === 'complete'
              });
              if (!sample.documentId || top?.documentId !== sample.documentId || top.result !== true) return false;
            }
            const latest = await this.autodetectSettings();
            if (!latest.enabled || latest.preset !== settings.preset ||
              latest.emphasizeSeparators !== settings.emphasizeSeparators ||
              (resolved.preset === 'chromium' && latest.attenuateIntenseBackgrounds !== settings.attenuateIntenseBackgrounds)) return false;
            if (!key) {
              if (view) await this.rememberViewDecision(tabId, view, revision, latest.cacheHours).catch(() => {});
              return true;
            }
            const updated = await this.updateAutodetectCache(key, 'light', revision).catch(() => ({}));
            return updated[key]?.decision !== 'skip';
          } catch { return false; }
        } };
    }, !resume);
  }

  async applyAll() {
    const tabs = await this.api.tabs.query({});
    await Promise.allSettled(tabs.map(tab => this.apply(tab.id)));
  }

  async applyFromPopup(tabId, resume = true) {
    const result = await this.apply(tabId, resume);
    // A background or loading tab must not hold the current popup open.
    void this.api.tabs.query({}).then(tabs => Promise.allSettled(
      tabs.filter(tab => tab.id !== tabId).map(tab => this.apply(tab.id))
    )).catch(error => console.warn('Background rule update:', error));
    return result;
  }
}
