import assert from 'node:assert/strict';

export function instrumentSampleInvalidation(source) {
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, () => replacement);
  }

  replace('  let sampleGeneration = 0;', `  let sampleGeneration = 0;
  let lastInvalidation = 'none';
  const sampleAudit = {global:{},staleInspections:{},imageLoads:0,imageLabelQueues:0,
    thumbnailLabelQueues:0,deferredRequests:{},
    crop:{completed:0,repeats:0,pixelMs:0,repeatPixelMs:0,lookupMs:0,untracked:0}};
  const sampledCrops = new WeakMap();
  function auditCrop(sample, bounds, pixelMs) {
    const metrics = sampleAudit.crop;
    metrics.completed++;
    metrics.pixelMs += pixelMs;
    const start = performance.now();
    const key = bounds.join(',');
    let prior = sampledCrops.get(sample);
    if (!prior) sampledCrops.set(sample, prior = new Set());
    if (prior.has(key)) {
      metrics.repeats++;
      metrics.repeatPixelMs += pixelMs;
    } else if (prior.size < 128) prior.add(key);
    else metrics.untracked++;
    metrics.lookupMs += performance.now() - start;
  }
  function countSampleAudit(group, reason) {
    group[reason] = (group[reason] ?? 0) + 1;
  }
  globalThis.readSampleInvalidation = () => sampleAudit;`);
  replace('function invalidateSourceSamples() {', `function invalidateSourceSamples(reason) {
    lastInvalidation = reason;
    countSampleAudit(sampleAudit.global, reason);`);
  replace('function refreshChromium(deferred = false) {', `function refreshChromium(deferred = false, reason = 'startup') {
    if (typeof deferred !== 'boolean') reason = 'resize';`);
  replace('    if (deferred === true) {', `    if (deferred === true) {
      countSampleAudit(sampleAudit.deferredRequests, reason);`);
  replace("if (pending && preset === 'chromium') refreshChromium();",
    "if (pending && preset === 'chromium') refreshChromium(false, 'deferred source edit');");
  replace('    invalidateSourceSamples();\n    // Root state', '    invalidateSourceSamples(reason);\n    // Root state');
  replace('    invalidateSourceSamples();\n    paintVisibleSurfaces();',
    "    invalidateSourceSamples('separator setting');\n    paintVisibleSurfaces();");
  replace("if (preset === 'chromium') refreshChromium();\n    else",
    "if (preset === 'chromium') refreshChromium(false, 'stylesheet load');\n    else");
  replace('refreshChromium(true);\n                continue;', "refreshChromium(true, 'root inline style');\n                continue;");
  replace('refreshChromium();\n              paintStateBeforeFrame();',
    "refreshChromium(false, target.matches('style,link') ? 'stylesheet attribute' : 'root attribute');\n              paintStateBeforeFrame();");
  replace('refreshChromium(scriptOnly);',
    "refreshChromium(scriptOnly, scriptOnly ? 'head script or text' : 'head or stylesheet content');");
  replace("node.matches?.('link[rel~=\"stylesheet\"]')) refreshChromium();",
    "node.matches?.('link[rel~=\"stylesheet\"]')) refreshChromium(false, 'stylesheet insertion');");
  replace('function inspect(element, backdrops, switchingRenderer = false) {', `function inspect(element, backdrops, switchingRenderer = false) {
    // A stale sample can span several refreshes. Record the latest reason as context.
    const priorGeneration = sampledElements.get(element);
    if (priorGeneration !== undefined && priorGeneration !== sampleGeneration)
      countSampleAudit(sampleAudit.staleInspections, lastInvalidation);`);
  replace('function stylesLoaded(event) {\n    if (event.target instanceof HTMLImageElement) {',
    'function stylesLoaded(event) {\n    if (event.target instanceof HTMLImageElement) {\n      sampleAudit.imageLoads++;');
  replace('if (label.isConnected) scheduleDirtySurface(label);', `if (label.isConnected) {
          sampleAudit.imageLabelQueues++;
          scheduleDirtySurface(label);
        }`);
  replace('if (preset && image.currentSrc === source && overlayRequests.get(element) === sample) scheduleDirtySurface(element);',
    `if (preset && image.currentSrc === source && overlayRequests.get(element) === sample) {
          sampleAudit.thumbnailLabelQueues++;
          scheduleDirtySurface(element);
        }`);
  replace('    let words = 0, visits = 0;', `    let words = 0, visits = 0;
    const cropBounds = [];
    let pixelMs = 0;`);
  replace('          for (let y = y0; y < y1; y++) {', `          cropBounds.push(x0,x1,y0,y1);
          const pixelStart = performance.now();
          for (let y = y0; y < y1; y++) {`);
  replace("    return colors.size ? { colors: [...colors.values()].map(v => v.color),", `    if (colors.size) auditCrop(sample, cropBounds, pixelMs);
    return colors.size ? { colors: [...colors.values()].map(v => v.color),`);
  replace('          }\n        }\n      }\n    }\n    if (colors.size) auditCrop',
    '          }\n          pixelMs += performance.now() - pixelStart;\n        }\n      }\n    }\n    if (colors.size) auditCrop');
  return source;
}
