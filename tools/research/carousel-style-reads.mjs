import assert from 'node:assert/strict';

export function installStyleReadStudy(source, init, {share, audit}) {
  if (!share && !audit) return source;
  const eligible = /getComputedStyle\(element(?:,\s*(?:pseudo(?: \|\| null)?|suffix|'::before'|'::after'))?\)/g;
  const first = source.indexOf('  function inspect(element,');
  const last = source.indexOf('  function inspectLocal(');
  assert.ok(first >= 0 && last > first);
  const covered = source.slice(first, last);
  assert.ok([...covered.matchAll(eligible)].length >= 20);
  source = source.slice(0, first) + covered.replace(eligible, call=>call.replace('getComputedStyle', 'studyComputedStyle')) +
    source.slice(last);

  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, () => replacement);
  }
  const update = '        updates.push([element, inspect(element, backdrops, switchingRenderer)]);';
  const comment = '        // Record only in document scans:';
  replace(update + '\n' + comment, `        const paint = studyInspect(element, backdrops, switchingRenderer);
        updates.push([element, paint]);
${comment}`);
  const batch = '    elements = [...batch];';
  replace(batch, batch + (audit ? `
    const audit = styleReadAudit && elements.length >= 100 ?
      { targets: elements.length, comparisons: [], reads: [0, 0, 0], shared: [0, 0, 0] } : null;
    if (audit) styleReadAudit.push(audit);
  ` : ''));
  if (audit) {
    replace('        const paint = studyInspect(element, backdrops, switchingRenderer);', `
        const paint = studyInspect(element, backdrops, switchingRenderer, audit);
        if (audit) audit.comparisons.push(paint ?
          [paint.declarations, paint.transition?.guard ?? '', paint.pseudoStyles] : null);`.trimEnd());
  }
  replace(init, `  let styleReadElement, ownStyleRead, beforeStyleRead, afterStyleRead;
  ${audit ? `let styleReadAudit, styleReadBatch;
  globalThis.settledStartStyleReadAudit = () => { styleReadAudit = []; };
  globalThis.settledFinishStyleReadAudit = () => {
    const result = styleReadAudit;
    styleReadAudit = undefined;
    return result;
  };` : ''}

  function studyInspect(element, backdrops, switchingRenderer${audit ? ', batch' : ''}) {
    styleReadElement = element;
    ${audit ? 'styleReadBatch = batch;' : ''}
    try { return inspect(element, backdrops, switchingRenderer); }
    finally {
      styleReadElement = ownStyleRead = beforeStyleRead = afterStyleRead = undefined;
      ${audit ? 'styleReadBatch = undefined;' : ''}
    }
  }

  function studyComputedStyle(element, pseudo) {
    if (element !== styleReadElement || (pseudo && pseudo !== '::before' && pseudo !== '::after'))
      return getComputedStyle(element, pseudo);
    ${audit ? `const index = pseudo === '::before' ? 1 : pseudo === '::after' ? 2 : 0;
    if (styleReadBatch) styleReadBatch.reads[index]++;` : ''}
    ${share ? `const saved = pseudo === '::before' ? beforeStyleRead : pseudo === '::after' ? afterStyleRead : ownStyleRead;
    if (saved) {
      ${audit ? 'if (styleReadBatch) styleReadBatch.shared[index]++;' : ''}
      return saved;
    }
    const style = getComputedStyle(element, pseudo);
    if (pseudo === '::before') beforeStyleRead = style;
    else if (pseudo === '::after') afterStyleRead = style;
    else ownStyleRead = style;
    return style;` : 'return getComputedStyle(element, pseudo);'}
  }
${init}`);
  return source;
}
