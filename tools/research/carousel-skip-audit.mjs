import assert from 'node:assert/strict';

export function installSkipAudit(renderer, init) {
  function replace(source, replacement) {
    assert.equal(renderer.split(source).length, 2, source);
    renderer = renderer.replace(source, () => replacement);
  }

  // Start with the unmodified renderer's output key. Both null and undefined
  // mean there is no installed rule, even if the apply loop calls clear.
  const key = renderer.match(/^      const key = (paint && .*);$/m)?.[1];
  assert.ok(key);
  const batch = '    elements = [...batch];';
  replace(batch, batch + `
    const audit = preset === 'chromium' && elements.length >= 100 && skipAudit ? {
      targets: elements.length, inspected: 0, unchanged: 0, changed: 0, missing: 0, noRuleClears: 0,
      direct: { matches: 0, falseMatches: 0, ms: 0 },
      full: { matches: 0, falseMatches: 0, ms: 0 },
      guardedFull: { matches: 0, falseMatches: 0, extraMs: 0 },
      changedExamples: []
    } : null;
    if (audit) skipAudit.push(audit);
  `);
  const recordSignature = '        // Record only in document scans:';
  const inspect = '        updates.push([element, inspect(element, backdrops, switchingRenderer)]);\n' + recordSignature;
  replace(inspect, `        const current = audit && signable(element) ?
          readSkipSignatures(element, signatureBackdrops, audit) : null;
        const paint = inspect(element, backdrops, switchingRenderer);
        updates.push([element, paint]);
        if (audit) {
          const output = (${key}) ?? undefined;
          const installed = elementColorRules.get(element)?.key;
          if (paint === null && installed === undefined) audit.noRuleClears++;
          audit.inspected++;
          audit[output === installed ? 'unchanged' : 'changed']++;
          if (current) compareSkipSample(element, audit, current, installed, output);
        }
${recordSignature}`);
  replace(init, `  let skipAudit;
  const skipSamples = new WeakMap();
  globalThis.settledStartSkipAudit = () => { skipAudit = []; };
  globalThis.settledFinishSkipAudit = () => {
    const result = skipAudit;
    skipAudit = undefined;
    return result;
  };

  function readSkipSignatures(element, backdrops, audit) {
    const start = performance.now();
    const style = getComputedStyle(element);
    const direct = [style.color, style.webkitTextFillColor, style.backgroundColor, style.backgroundImage,
      style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor,
      style.display, style.visibility, style.opacity].join('\\u0001');
    const middle = performance.now();
    const full = sampleSignature(element, style, backdrops);
    const end = performance.now();
    const disabledContext = Boolean(element.closest(':disabled,[disabled],[aria-disabled="true"]'));
    audit.direct.ms += middle - start;
    audit.full.ms += end - middle;
    audit.guardedFull.extraMs += performance.now() - end;
    return { direct, full, disabledContext };
  }

  function compareSkipSample(element, audit, current, installed, output) {
    const previous = skipSamples.get(element);
    skipSamples.set(element, { ...current, output });
    const hasReference = previous && previous.output === installed;
    if (!hasReference) audit.missing++;
    const matches = [];
    for (const kind of ['direct', 'full']) {
      if (!hasReference || previous[kind] !== current[kind]) continue;
      audit[kind].matches++;
      matches.push(kind);
      if (output !== installed) audit[kind].falseMatches++;
    }
    if (matches.includes('full') && previous.disabledContext === current.disabledContext) {
      audit.guardedFull.matches++;
      matches.push('guardedFull');
      if (output !== installed) audit.guardedFull.falseMatches++;
    }
    if (output !== installed && (matches.length || audit.changedExamples.length < 8)) {
      audit.changedExamples.push({
        element: element.localName, id: element.id, classes: element.getAttribute('class'),
        parent: element.parentElement?.id, matches
      });
    }
  }
${init}`);
  return renderer;
}
