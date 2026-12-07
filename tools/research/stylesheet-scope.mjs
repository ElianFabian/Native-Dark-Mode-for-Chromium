// Observation only. Installed in an isolated copy of the renderer by the wheel probe.
import assert from 'node:assert/strict';

function setupScope(marker, transitionMarker, sampleMarker, localExamples) {
  const saved = new WeakMap();
  const history = [];
  const ownAttributes = new Set([marker, transitionMarker, sampleMarker]);
  const paintProperty = /^(?:color|background-color|visibility|border-(?:top|right|bottom|left)-color)$/;
  const simple = /^(?:[a-z][\w-]*|[.#][\w-]+)(?:[.#][\w-]+)*(?:(?:\s+|\s*>\s*)(?:[a-z][\w-]*|[.#][\w-]+)(?:[.#][\w-]+)*)*$/i;
  let pending = fresh(), pass;
  function fresh() {
    return {reasons:new Set(), selectors:new Set(), edits:0, changedRules:0, blockedProperties:{}, auditMs:0};
  }
  function snapshot(owner) {
    const sheet = owner.sheet;
    if (!sheet || owner.getRootNode() !== document || owner.media || sheet.disabled) return null;
    let list;
    try { list = sheet.cssRules; } catch { return null; }
    if (list.length > 600) return null;
    let length = 0;
    const rules = [];
    for (const rule of list) {
      const css = rule.cssText;
      if ((length += css.length) > 150000) return null;
      rules.push(css);
    }
    return rules;
  }
  function readRule(text) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    const rule = sheet.cssRules[0];
    if (sheet.cssRules.length !== 1 || !(rule instanceof CSSStyleRule) || rule.cssRules.length) return null;
    return rule;
  }
  function ruleDelta(a,b) {
    const left = a && readRule(a), right = b && readRule(b);
    if (a && !left || b && !right) { pending.reasons.add('groupOrNested'); return; }
    const sameSelector = left && right && left.selectorText === right.selectorText;
    const properties = new Set([...(left?.style ?? []), ...(right?.style ?? [])]);
    for (const property of properties) {
      const x = left?.style.getPropertyValue(property), y = right?.style.getPropertyValue(property);
      if (sameSelector && x === y && left.style.getPropertyPriority(property) === right.style.getPropertyPriority(property)) continue;
      if (!paintProperty.test(property) || [x,y].some(v=>v && !/^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\)|transparent|currentcolor|visible|hidden)$/i.test(v))) {
        pending.reasons.add('declaration');
        // Retain only predefined categories, never authored property names or values.
        const family = property.startsWith('--') ? 'customProperty' :
          paintProperty.test(property) ? 'paintExpression' :
          /^(font|line-height|letter-spacing)/.test(property) ? 'typography' :
          /^(display|position|inset|width|height|margin|padding|grid|flex|top|bottom|left|right)/.test(property) ? 'layout' : 'other';
        pending.blockedProperties[family] = (pending.blockedProperties[family] ?? 0) + 1;
        return;
      }
    }
    for (const rule of [left,right]) {
      if (!rule) continue;
      for (const raw of rule.selectorText.split(',')) {
        const host = raw.trim().replace(/::(?:before|after)$/i,'');
        if (host.length > 256 || !simple.test(host) || pending.selectors.size >= 32) {
          pending.reasons.add('selector');
          return;
        }
        pending.selectors.add(host);
      }
    }
  }
  function observeSheet(owner, inserted) {
    const before = saved.get(owner);
    const after = snapshot(owner);
    saved.set(owner,after);
    pending.edits++;
    if (!after) { pending.reasons.add('sheetUnavailableOrLarge'); return; }
    const old = before ?? (inserted ? [] : null);
    if (!old) { pending.reasons.add('unknownPrevious'); return; }
    let head = 0, tail = 0;
    while (head < old.length && head < after.length && old[head] === after[head]) head++;
    while (tail < old.length-head && tail < after.length-head && old[old.length-1-tail] === after[after.length-1-tail]) tail++;
    const count = Math.max(old.length,after.length)-head-tail;
    pending.changedRules += count;
    if (count > 32) { pending.reasons.add('ruleBudget'); return; }
    for (let i=0;i<count;i++) ruleDelta(i < old.length-head-tail ? old[head+i] : null,
      i < after.length-head-tail ? after[head+i] : null);
  }
  return {
    seed() {
      pending = fresh();
      pending.reasons.add('activation');
      for (const owner of document.querySelectorAll('style')) saved.set(owner,snapshot(owner));
    },
    unrelated(reason) { pending.reasons.add(reason); },
    batch(records) {
      const start = performance.now(), touched = new Map();
      for (const r of records) {
        if (r.type === 'attributes' && ownAttributes.has(r.attributeName)) continue;
        const target = r.target.nodeType === Node.ELEMENT_NODE ? r.target : r.target.parentElement;
        if (target instanceof HTMLStyleElement && r.type !== 'attributes') {
          if (!touched.has(target)) touched.set(target,false);
          continue;
        }
        if (r.type === 'childList' && target === document.head) {
          pending.reasons.add('headStructure');
          for (const node of r.addedNodes) if (node instanceof HTMLStyleElement) touched.set(node,true);
        } else pending.reasons.add('otherMutation');
      }
      for (const [owner,inserted] of touched) observeSheet(owner,inserted);
      pending.auditMs += performance.now()-start;
    },
    begin(mixed) {
      const data = pending;
      pending = fresh();
      if (mixed) data.reasons.add('dirtyScrollOrPreload');
      if (!data.edits) data.reasons.add('noTextEdit');
      if (!data.selectors.size) data.reasons.add('noSelectedRules');
      pass = {data, union:[...data.selectors].join(','), ancestors:new Set(), row:{targets:0, baselineSignatures:0,
        proposed:0, direct:0, descendants:0, ancestors:0, nonDocument:0, freshOrImage:0, signatureChanged:0, paintChanged:0, changedDespiteEqual:0,
        proposedSignatureMs:0, lookupMs:0}};
      if (data.reasons.size) return;
      const start = performance.now();
      for (const hit of document.querySelectorAll(pass.union)) {
        for (let parent=hit.parentElement;parent && !pass.ancestors.has(parent);parent=parent.parentElement) pass.ancestors.add(parent);
      }
      pass.row.lookupMs += performance.now()-start;
    },
    candidate(element, comparable) {
      if (!pass) return false;
      const {row,data} = pass;
      row.targets++;
      if (comparable) row.baselineSignatures++;
      if (data.reasons.size) return false;
      if (!comparable) { row.freshOrImage++; return false; }
      const start = performance.now();
      let field = 'proposed';
      if (element.getRootNode() !== document) field = 'nonDocument';
      else if (element.matches(pass.union)) field = 'direct';
      else if (element.closest(pass.union)) field = 'descendants';
      else if (pass.ancestors.has(element)) field = 'ancestors';
      row[field]++;
      row.lookupMs += performance.now()-start;
      return field === 'proposed';
    },
    checked(equal,ms) {
      pass.row.proposedSignatureMs += ms;
      if (!equal) pass.row.signatureChanged++;
    },
    classified(element,paint,previous,equal) {
      const key = paint ? paint.declarations + '\n' + (paint.transition?.guard ?? '') + '\n' + JSON.stringify(paint.pseudoStyles) : undefined;
      if (key === previous) return;
      pass.row[equal ? 'changedDespiteEqual' : 'paintChanged']++;
      if (localExamples && equal && !pass.row.example) {
        pass.row.example = {tag:element.localName, installed:previous ?? null, classified:key ?? null};
      }
    },
    finish() {
      const {row,data} = pass;
      Object.assign(row,{edits:data.edits,changedRules:data.changedRules,selectorCount:data.selectors.size,
        reasons:[...data.reasons].sort(),blockedProperties:data.blockedProperties,auditMs:data.auditMs,at:performance.now()});
      if (history.length < 128) history.push(row);
      performance.mark('ndm-scope:' + JSON.stringify(row));
      pass = undefined;
    },
    history
  };
}

export function instrumentScope(source, localExamples = false) {
  function change(from,to) {
    assert.equal(source.split(from).length,2,from);
    source = source.replace(from,()=>to);
  }
  change('  requestPreset();\n})();', '  const scope = ('+setupScope.toString()+')(marker,transitionMarker,sampleMarker,'+Boolean(localExamples)+');\n' +
    '  globalThis.readWheelScope = () => scope.history;\n  requestPreset();\n})();');
  change('observer = new MutationObserver(records => {','if (next === "chromium") scope.seed();\n    observer = new MutationObserver(records => {\n      if (preset === "chromium") scope.batch(records);');
  change('function refreshChromium(deferred = false) {','function refreshChromium(deferred = false, fromStyleText = false) {\n    if (!fromStyleText) scope.unrelated("otherRefresh");');
  change('refreshChromium(scriptOnly);','refreshChromium(scriptOnly, target instanceof HTMLStyleElement);');
  change("performance.mark('ndm-full-start');","scope.begin(dirty.size || scrolling.size || preload || includeLookahead);\n          performance.mark('ndm-full-start');");
  change("performance.mark('ndm-full-end');","performance.mark('ndm-full-end');\n          scope.finish();");
  const old = '          if (sampledElements.has(element) && !(element instanceof HTMLImageElement)) {';
  change(old,'          const propose = scope.candidate(element, sampledElements.has(element) && !(element instanceof HTMLImageElement) && fullSignatures.has(element));\n' +old);
  const markCurrent = source.includes('function hasCurrentSample(') ? 'sampledElements.set(element, sampleGeneration);' : '';
  const check = 'if (recorded !== undefined && sampleSignature(element, getComputedStyle(element), signatureBackdrops) === recorded) {\n' +
    (markCurrent ? '              '+markCurrent+'\n' : '')+'              fullSkipped++;';
  change(check,`const started = propose && performance.now();
            const equal = recorded !== undefined && sampleSignature(element, getComputedStyle(element), signatureBackdrops) === recorded;
            if (propose) {
              scope.checked(equal, performance.now()-started);
              // Exercise full classification even on a production signature hit.
              // Keep the production decision on signature hits. Use a private
              // backdrop cache for the additional diagnostic classification.
              const previous = elementColorRules.get(element)?.key;
              const actual = inspect(element, equal ? {images:new Map(),solid:new Map()} : backdrops, switchingRenderer);
              scope.classified(element,actual,previous,equal);
              if (equal) { ${markCurrent} fullSkipped++; }
              else {
                updates.push([element,actual]);
                fullSignatures.set(element,sampleSignature(element,getComputedStyle(element),signatureBackdrops));
              }
              continue;
            }
            if (equal) {
              ${markCurrent}
              fullSkipped++;`);
  return source;
}
