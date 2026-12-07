import assert from 'node:assert/strict';

export function installIdleHandoff(source, init, {share, audit}) {
  if (!share && !audit) return source;
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length,2,anchor);
    source = source.replace(anchor,()=>replacement);
  }

  const flush = '          if (targets.size) applyRoles(inspectLocal([...targets]));';
  replace(flush,`          if (targets.size) {
            const root = dirty.size === 1 && dirty.values().next().value;
            const recording = root && pending.has(root) && !repaintViewport && !scrolling.size;
            if (recording) {
              idleHandoff = { root, generation:sampleGeneration, samples:new WeakMap(), start:performance.now() };
              handoffRecording = true;
            }
            try { applyRoles(inspectLocal([...targets])); }
            finally { handoffRecording = false; }
          }`);

  const observer = '    observer = new MutationObserver(records => {';
  replace(observer,observer+`
      if (idleHandoff && records.some(record=>record.type!=='attributes' ||
          ![marker,transitionMarker,sampleMarker].includes(record.attributeName))) idleHandoff = null;
  `);

  const batch = '        const eligible = new Set();';
  replace(batch,batch+`
        const handoffTargets = idleHandoff && idleHandoff.generation===sampleGeneration &&
          performance.now()-idleHandoff.start<1000 ? new Set() : null;`);
  const root = '            documentScan = root === document.documentElement;';
  replace(root,root+'\n            handoffScanRoot = root;');
  const collect = '              if (documentScan) eligible.add(element);';
  replace(collect,collect+`
              if (handoffTargets && idleHandoff.root===handoffScanRoot && idleHandoff.samples.has(element))
                handoffTargets.add(element);`);
  replace('        precheckEligible = eligible;', '        precheckEligible = eligible;\n        handoffCandidates = handoffTargets;');
  replace('          precheckEligible = null;','          precheckEligible = null;\n          handoffCandidates = null;');

  const comment = '        // Record only in document scans:';
  replace('        updates.push([element, inspect(element, backdrops, switchingRenderer)]);\n'+comment,`
        let reusable = false;
        if (handoffCandidates?.has(element) && idleHandoff) {
          const sample = idleHandoff.samples.get(element);
          if (sample.parent===element.parentElement && hasCurrentSample(element) && !elementColorRules.has(element)) {
            const signature = idleHandoffSignature(element, signatureBackdrops);
            reusable = signature !== null && signature===sample.signature;
          }
          ${audit?`if (handoffAudit) handoffAudit[reusable?'matched':'missed']++;`:''}
        }
        ${share?`if (reusable) {
          ${audit?'if (handoffAudit) handoffAudit.reused++;':''}
          continue;
        }`:''}

        const paint = inspect(element, backdrops, switchingRenderer);
        updates.push([element, paint]);
        ${audit?`if (handoffAudit && handoffCandidates) {
          handoffAudit.idleInspected++;
          if (reusable && paint != null) handoffAudit.wrong++;
        }`:''}
        if (handoffRecording && paint == null && !elementColorRules.has(element) && idleHandoff.root.contains(element)) {
          const signature = idleHandoffSignature(element, signatureBackdrops);
          if (signature !== null) {
            idleHandoff.samples.set(element,{parent:element.parentElement,signature});
            ${audit?'if (handoffAudit) handoffAudit.recorded++;':''}
          }
        }
${comment}`);
  replace(init,`  let idleHandoff, handoffRecording, handoffScanRoot, handoffCandidates;
  ${audit?`let handoffAudit;
  globalThis.settledStartStyleReadAudit = () => {
    handoffAudit = { recorded:0, matched:0, missed:0, reused:0, wrong:0, idleInspected:0 };
  };
  globalThis.settledFinishStyleReadAudit = () => {
    const result = handoffAudit;
    handoffAudit = undefined;
    return result;
  };`:''}

  function idleHandoffSignature(element, backdrops) {
    // Restrict the experiment to plain, empty spans. Keep labels, semantic
    // wrappers, generated paint and shadow hosts on the ordinary path.
    if (element.localName!=='span' || element.hasChildNodes() ||
        element.getAttributeNames().some(name=>name!==sampleMarker) ||
        element.shadowRoot || chrome.dom?.openOrClosedShadowRoot(element)) return null;
    const style = getComputedStyle(element);
    if (style.display!=='inline-block' || style.position!=='static' || style.backgroundImage!=='none' ||
        style.backgroundColor!=='rgba(0, 0, 0, 0)' || style.animationName!=='none' ||
        style.transitionDuration!=='0s') return null;
    const before = getComputedStyle(element,'::before').content;
    const after = getComputedStyle(element,'::after').content;
    if ((before!=='none' && before!=='normal') || (after!=='none' && after!=='normal')) return null;
    return sampleSignature(element,style,backdrops) + '\\u0001' + Boolean(element.closest(':disabled,[disabled],[aria-disabled="true"]'));
  }
${init}`);
  return source;
}
