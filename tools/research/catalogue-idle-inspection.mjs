import assert from 'node:assert/strict';

export function installCatalogueIdleInspection(source, {candidate, audit}) {
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length,2,anchor);
    source = source.replace(anchor,()=>replacement);
  }
  if (candidate) {
    replace('function inspectLocal(elements, switchingRenderer = false) {',
      'function inspectLocal(elements, switchingRenderer = false, commitChromium = false) {');
    const snapshot = 'if (paint !== null) previous.push([element, paint]);';
    replace(snapshot,'if (paint !== null) previous.push([element, paint, commitChromium && elementColorRules.has(element)]);');
    const loop = 'const previousImageInkBatch = imageInkBatch;\n    try {\n      imageInkBatch = prepareImageInkBatch(elements);\n      const updates = [];';
    replace(loop,'const previousImageInkBatch = imageInkBatch;\n    let completed = false;\n    const updates = [];\n    try {\n      imageInkBatch = prepareImageInkBatch(elements);');
    const restore = `      return updates;
    } finally {
      imageInkBatch = previousImageInkBatch;
      for (const [element, paint] of previous) element.setAttribute(marker, paint);
      for (const element of headings) element.removeAttribute(sampleMarker);
      for (const element of exposed) element.removeAttribute(sampleMarker);
      if (scheme) rootPaint.setProperty('color-scheme', scheme, schemePriority);`;
    replace(restore,`      completed = true;
      return updates;
    } finally {
      imageInkBatch = previousImageInkBatch;
      for (const element of headings) element.removeAttribute(sampleMarker);
      for (const element of exposed) element.removeAttribute(sampleMarker);
      if (scheme) rootPaint.setProperty('color-scheme', scheme, schemePriority);
      try {
        if (completed && commitChromium) applyRoles(updates);
      } finally {
        // Keep equal rules, signature hits and source markers. A changed rule
        // already published its own marker, and a cleared rule needs no marker.
        for (const [element, paint, owned] of previous) {
          if (!commitChromium || !completed ||
              (!element.hasAttribute(marker) && (!owned || elementColorRules.has(element)))) {
            element.setAttribute(marker, paint);
          }
        }
      }`);
    replace('          applyRoles(inspectLocal([...batch]));',`          if (preset === 'chromium') inspectLocal([...batch], false, true);
          else applyRoles(inspectLocal([...batch]));`);
  }
  if (audit) {
    replace('  function inspect(element, backdrops, switchingRenderer = false) {',
      '  function unmeasuredCatalogueInspect(element, backdrops, switchingRenderer = false) {');
    const init = '  requestPreset();\n})();';
    replace(init,`  const catalogueSamples = new WeakMap();
  const catalogueAudit = {idleInspections:0,idleRepeats:0,idleSameOutput:0,
    idleRepeatNoChange:0,idleRepeatNoChangeMs:0,idleChangedOwnedRule:0,markerRestores:0,markerRemovalsForSampling:0};
  globalThis.catalogueReadInspectionAudit = () => ({...catalogueAudit, signatureHits:precheckSkipped});
  function inspect(element, backdrops, switchingRenderer) {
    const started = performance.now();
    const paint = unmeasuredCatalogueInspect(element, backdrops, switchingRenderer);
    const elapsed = performance.now() - started;
    const output = paint ? paint.declarations + '\\n' + (paint.transition?.guard ?? '') +
      '\\n' + JSON.stringify(paint.pseudoStyles) : undefined;
    const key = elementColorRules.get(element)?.key;
    if (precheckEligible !== null) {
      catalogueAudit.idleInspections++;
      if (catalogueSamples.has(element)) {
        catalogueAudit.idleRepeats++;
        if (catalogueSamples.get(element) === output) catalogueAudit.idleSameOutput++;
        if (output === key) {
          catalogueAudit.idleRepeatNoChange++;
          catalogueAudit.idleRepeatNoChangeMs += elapsed;
        }
      }
      if (key !== undefined && output !== key) catalogueAudit.idleChangedOwnedRule++;
    }
    catalogueSamples.set(element, output);
    return paint;
  }
  ${init.trimStart()}`);
    replace('    for (const [element] of previous) element.removeAttribute(marker);',`    for (const [element] of previous) {
      if (precheckEligible !== null) catalogueAudit.markerRemovalsForSampling++;
      element.removeAttribute(marker);
    }`);
    const restore = candidate ? '            element.setAttribute(marker, paint);' :
      '      for (const [element, paint] of previous) element.setAttribute(marker, paint);';
    const counted = candidate ? '            if (precheckEligible !== null) catalogueAudit.markerRestores++;\n'+restore :
      `      for (const [element, paint] of previous) {
        if (precheckEligible !== null) catalogueAudit.markerRestores++;
        element.setAttribute(marker, paint);
      }`;
    // The candidate's indented statement is also a suffix of deeper lines.
    const anchor = candidate ? '\n'+restore+'\n' : restore;
    replace(anchor,candidate ? '\n'+counted+'\n' : counted);
  }
  return source;
}
