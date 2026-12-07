import assert from 'node:assert/strict';

export function installBackgroundReadStudy(source, init, {share, audit}) {
  if (!share && !audit) return source;
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, () => replacement);
  }

  const first = source.indexOf('  function inspect(element,');
  const last = source.indexOf('  function clearColorRule(element)');
  assert.ok(first >= 0 && last > first);
  const scope = source.slice(first, last);
  const property = /(?<![\w.])style\.backgroundImage\b/g;
  const scheme = /\bsheet\.disabled\s*=\s*(true|false|disabled)\b/g;
  assert.ok([...scope.matchAll(property)].length >= 60);
  assert.equal([...scope.matchAll(scheme)].length, 10);
  source = source.slice(0, first) + scope
    .replace(property, 'studyBackgroundImage(style)')
    .replace(scheme, (_, value)=>`studyBackgroundScope(${value})`) + source.slice(last);

  const snapshot = '      const style = getComputedStyle(element);\n      if (element.matches(\'input[placeholder],textarea[placeholder]\')) {';
  replace(snapshot, snapshot.replace('\n      if', '\n      if (element === backgroundStudyElement) backgroundStudySource = style;\n      if'));
  const classify = '    const style = getComputedStyle(element);\n    if (preserveWideGamutAction';
  replace(classify, classify.replace('\n    if', '\n    if (element === backgroundStudyElement) backgroundStudyClassifier = style;\n    if'));

  const comment = '        // Record only in document scans:';
  const inspect = '        updates.push([element, inspect(element, backdrops, switchingRenderer)]);';
  replace(inspect + '\n' + comment, `        const paint = preset === 'chromium' ?
          studyBackgroundInspection(element, backdrops, switchingRenderer${audit?', backgroundAudit':''}) :
          inspect(element, backdrops, switchingRenderer);
        updates.push([element, paint]);
        ${audit?`if (backgroundAudit) backgroundAudit.comparisons.push(paint ?
          [paint.declarations, paint.transition?.guard ?? '', paint.pseudoStyles] : null);`:''}
${comment}`);
  if (audit) {
    const batch = '    elements = [...batch];';
    replace(batch,batch + `
    const backgroundAudit = preset === 'chromium' && backgroundStudyResults && elements.length >= 100 ?
      { targets: elements.length, firstReads: 0, repeatedReads: 0, changedValues: 0, scopeSwitches: 0,
        imageReads: 0, comparisons: [] } : null;
    if (backgroundAudit) backgroundStudyResults.push(backgroundAudit);
    `);
  }
  replace(init, `  let backgroundStudyElement, backgroundStudySource, backgroundStudyClassifier, backgroundStudyValue;
  ${audit?`let backgroundStudyResults, backgroundStudyBatch;
  globalThis.settledStartStyleReadAudit = () => { backgroundStudyResults = []; };
  globalThis.settledFinishStyleReadAudit = () => {
    const results = backgroundStudyResults;
    backgroundStudyResults = undefined;
    return results;
  };`:''}

  function studyBackgroundInspection(element, backdrops, switchingRenderer${audit?', batch':''}) {
    backgroundStudyElement = element;
    ${audit?'backgroundStudyBatch = batch;':''}
    try { return inspect(element, backdrops, switchingRenderer); }
    finally {
      backgroundStudyElement = backgroundStudySource = backgroundStudyClassifier = backgroundStudyValue = undefined;
      ${audit?'backgroundStudyBatch = undefined;':''}
    }
  }

  function studyBackgroundScope(disabled) {
    // Drop the value when temporarily exposing the page's original paint and
    // when returning to the previous sheet state.
    backgroundStudyValue = undefined;
    ${audit?'if (backgroundStudyBatch) backgroundStudyBatch.scopeSwitches++;':''}
    sheet.disabled = disabled;
  }

  function studyBackgroundImage(style) {
    if (style !== backgroundStudySource && style !== backgroundStudyClassifier) return style.backgroundImage;
    ${audit?`
    if (backgroundStudyBatch) {
      const live = style.backgroundImage;
      if (backgroundStudyValue === undefined) {
        backgroundStudyValue = live;
        backgroundStudyBatch.firstReads++;
        if (live !== 'none') backgroundStudyBatch.imageReads++;
      } else {
        backgroundStudyBatch.repeatedReads++;
        if (backgroundStudyValue !== live) backgroundStudyBatch.changedValues++;
      }
      return ${share?'backgroundStudyValue':'live'};
    }`:''}
    return ${share?'backgroundStudyValue ??= style.backgroundImage':'style.backgroundImage'};
  }
${init}`);
  return source;
}
