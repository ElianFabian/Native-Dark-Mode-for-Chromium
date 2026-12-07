import assert from 'node:assert/strict';

function installPackingControl(readVerification) {
  const drained = () => preset==='chromium' && !elements && !pending.size && !dirtySurfaces.size &&
    idleBatch===undefined && viewportFrame===undefined && chromiumRefreshTimer===undefined;
  globalThis.signaturePackingReady = drained;
  globalThis.runSignaturePacking = async () => {
    if (!drained()) throw Error('Cannot start before the renderer drains');
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets,sheet];
    const controls = Array.from(document.querySelectorAll('.card')).slice(0,4);
    const stages = [];
    for (let step=0;step<7;step++) {
      sheet.replaceSync('.card:nth-child(2n)::before{content:"";position:absolute;width:16px;border-top:'+
        (step%2===0?'1px solid #ccc':'4px solid #444')+'}');
      let batches = 0;
      const start = performance.now();
      scheduleDocument();
      while (elements || pending.size) {
        if (++batches>200) throw Error('Document scan did not drain');
        cancelIdleCallback(idleBatch);
        paintBatch({didTimeout:true,timeRemaining:()=>0});
      }
      const ms = performance.now()-start;
      const paint = controls.map(element=>{
        const style = getComputedStyle(element,'::before');
        return [style.content,style.borderTopColor,style.borderTopWidth,element.getBoundingClientRect().height];
      });
      // Rules and geometry are sampled after the measured scan.
      const rules = Array.from(document.querySelectorAll('.card, .card *'),element=>
        elementColorRules.get(element)?.key ?? null);
      stages.push({batches,ms,paint,rules});
    }
    const encoder = new TextEncoder();
    for (const stage of stages) {
      const hash = await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(stage.rules)));
      stage.ruleDigest = btoa(String.fromCharCode(...new Uint8Array(hash)));
      delete stage.rules;
    }
    return {stages,...readVerification()};
  };
}

export function instrumentSignaturePacking(source) {
  const start = source.indexOf('  function sampleSignature(');
  const end = source.indexOf('  let inspectingElement;',start);
  assert.ok(start>=0 && end>start);
  const original = source.slice(start,end);
  let candidate = original.replace('function sampleSignature(','function compactSampleSignature(');
  const replace = (from,to) => {
    assert.equal(candidate.split(from).length,2,from);
    candidate = candidate.replace(from,to);
  };
  replace('const image = element instanceof HTMLImageElement ? element : element.firstElementChild instanceof HTMLImageElement ? element.firstElementChild : null;',
    'const child = element.firstElementChild;\n    const image = element instanceof HTMLImageElement ? element : child instanceof HTMLImageElement ? child : null;');
  replace('    return [\n      style.color,','    const values = [\n      style.color,');
  replace(`,\n      ...[before, after].flatMap(pseudo => ['none', 'normal'].includes(pseudo.content) ?\n        [pseudo.content] : generatedSignatureProperties.map(property => pseudo[property]))\n    ].join('\\u0001');`,[
    '',
    '    ];',
    '    for (const pseudo of [before,after]) {',
    '      const content = pseudo.content;',
    '      values.push(content);',
    "      if (content==='none' || content==='normal') continue;",
    '      for (let i=1;i<generatedSignatureProperties.length;i++) values.push(pseudo[generatedSignatureProperties[i]]);',
    '    }',
    "    return values.join('\\u0001');"
  ].join('\n'));
  assert.ok(source.includes("const generatedSignatureProperties = ['content',"));
  const stock = original.replace('function sampleSignature(','function stockSampleSignature(');
  const init = '  requestPreset();\n})();';
  assert.equal(source.split(init).length,2);
  return (source.slice(0,start)+stock+candidate+source.slice(end)).replace(init,[
    "  const signaturePackingMode = new URLSearchParams(location.search).get('ndmSignaturePacking');",
    '  let verifiedSignatures = 0;',
    '  let mismatchedSignatures = 0;',
    '  function sampleSignature(element,style,backdrops) {',
    "    if (signaturePackingMode==='compact') return compactSampleSignature(element,style,backdrops);",
    "    if (signaturePackingMode!=='verify') return stockSampleSignature(element,style,backdrops);",
    '    const cached = {...backdrops,solid:new Map(backdrops.solid)};',
    '    const original = stockSampleSignature(element,style,backdrops);',
    '    const compact = compactSampleSignature(element,style,cached);',
    '    if (original===compact) verifiedSignatures++;',
    '    else mismatchedSignatures++;',
    '    return original;',
    '  }',
    '  globalThis.readSignaturePackingVerification = ()=>({verified:verifiedSignatures,mismatches:mismatchedSignatures});',
    '  if (signaturePackingMode) ('+installPackingControl.toString()+')(readSignaturePackingVerification);',
    init
  ].join('\n'));
}

function createStyleReuseProbe() {
  const mode = new URLSearchParams(location.search).get('ndmStyleReuse');
  let last;
  const stats = {verified:0,mismatches:0,reusedClassifications:0,reusedSaves:0};
  return {
    remember(element,style) {
      last = style ? {element,style} : undefined;
    },
    style(element,style,route) {
      if (!style || mode==='stock' || !mode) return getComputedStyle(element);
      if (route==='classifier') stats.reusedClassifications++;
      else stats.reusedSaves++;
      if (mode!=='verify') return style;
      const fresh = getComputedStyle(element);
      return new Proxy(style,{
        get(target,key) {
          const value = Reflect.get(target,key,target);
          if (typeof value==='function') return value.bind(target);
          const reference = Reflect.get(fresh,key,fresh);
          if (value===reference) stats.verified++;
          else stats.mismatches++;
          return value;
        }
      });
    },
    saveStyle(element) {
      const style = last?.element===element ? last.style : undefined;
      last = undefined;
      return this.style(element,style,'save');
    },
    read: () => stats
  };
}

export function instrumentComputedStyleReuse(source) {
  const inspect = '  function inspect(element, backdrops, switchingRenderer = false) {';
  const classifier = '  function chromiumColors(element, backdrops, switchingRenderer) {';
  const init = '  requestPreset();\n})();';
  const remember = '    sampledElements.set(element, sampleGeneration);\n    const previous = inspectingElement;';
  const save = '.save(element,()=>sampleSignature(element, getComputedStyle(element), signatureBackdrops))';
  for (const anchor of [inspect,classifier,init,remember]) assert.equal(source.split(anchor).length,2,anchor);
  assert.equal(source.split(save).length,3,save);
  source = source.replace(inspect,inspect+'\n    let inspectionStyle;');
  const start = source.indexOf(inspect);
  const end = source.indexOf(remember,start);
  const inspectBody = source.slice(start,end);
  const ownStyle = '      const style = getComputedStyle(element);';
  assert.equal(inspectBody.split(ownStyle).length,2);
  source = source.slice(0,start)+inspectBody.replace(ownStyle,'      const style = inspectionStyle = getComputedStyle(element);')+source.slice(end);
  source = source.replace(remember,'    styleReuseProbe.remember(element,inspectionStyle);\n'+remember)
    .replace('chromiumColors(element, backdrops, switchingRenderer) :','chromiumColors(element, backdrops, switchingRenderer, inspectionStyle) :')
    .replaceAll(save,save.replace('getComputedStyle(element)','styleReuseProbe.saveStyle(element)'))
    .replace(classifier,classifier.replace('switchingRenderer)','switchingRenderer, inspectionStyle)'));
  const begin = source.indexOf('  function chromiumColors(');
  const finish = source.indexOf('  function svgControlContext(',begin);
  const body = source.slice(begin,finish);
  assert.ok(begin>=0 && finish>begin);
  // Both own-style lookups belong to mutually exclusive element types.
  assert.equal(body.split('getComputedStyle(element)').length,3);
  source = source.slice(0,begin)+body.replaceAll('getComputedStyle(element)',
    "styleReuseProbe.style(element,inspectionStyle,'classifier')")+source.slice(finish);
  return source.replace(init,[
    '  const styleReuseProbe = ('+createStyleReuseProbe.toString()+')();',
    '  globalThis.readSignaturePackingVerification = styleReuseProbe.read;',
    '  ('+installPackingControl.toString()+')(styleReuseProbe.read);',
    init
  ].join('\n'));
}

function createIdleBoundaryAudit() {
  let first;
  const counts = {pairs:0,related:0,relatedElements:0,differentCallback:0,sameCallback:0,discarded:0,checkMs:0};
  return {
    record(batch,eligible,generation,callback) {
      if (batch.size!==16 || eligible.size!==batch.size) {
        if (first) counts.discarded++;
        first = undefined;
        return;
      }
      if (!first || first.generation!==generation) {
        if (first) counts.discarded++;
        first = {batch,generation,callback};
        return;
      }
      const start = performance.now();
      counts.pairs++;
      counts[first.callback===callback?'sameCallback':'differentCallback']++;
      let dependent = 0;
      for (const element of batch) {
        for (let node = element; node;) {
          node = node.assignedSlot ?? node.parentElement ?? node.getRootNode().host;
          if (first.batch.has(node)) {
            dependent++;
            break;
          }
        }
      }
      if (dependent) counts.related++;
      counts.relatedElements += dependent;
      counts.checkMs += performance.now()-start;
      first = undefined;
    },
    read: () => counts
  };
}

export function instrumentIdleGroupSize(source,{traceAncestry=false,auditBoundaries=false}={}) {
  const size = "const batchLimit = preset === 'chromium' ? 16 : 4;";
  const callback = '  function paintBatch(idleDeadline) {';
  const init = '  requestPreset();\n})();';
  assert.equal(source.split(size).length,2);
  assert.equal(source.split(callback).length,2);
  assert.equal(source.split(init).length,2);
  if (auditBoundaries) {
    const schedule = '        precheckEligible = eligible;';
    assert.equal(source.split(schedule).length,2);
    source = source.replace(schedule,'        idleBoundaryAudit.record(batch,eligible,sampleGeneration,idleGroupStats.calls);\n'+schedule);
  }
  if (traceAncestry) {
    const start = source.indexOf('  function inspectLocal(');
    const end = source.indexOf('  function paintVisibleSurfaces(',start);
    assert.ok(start>=0 && end>start);
    let local = source.slice(start,end);
    const classify = 'updates.push([element, inspect(element, backdrops, switchingRenderer)]);';
    assert.equal(local.split(classify).length,2);
    local = local.replace(classify,[
      "const tracked = element.matches('.ink-parent span') && element===document.querySelectorAll('.ink-parent span')[4];",
      '        const parent = element.parentElement;',
      '        const parentPaint = tracked && previous.find(([node])=>node===parent)?.[1];',
      '        const restoreForProbe = parentPaint && restoreGroupProbeParent;',
      '        if (restoreForProbe) parent.setAttribute(marker,parentPaint);',
      '        if (tracked && groupAncestryTrace.length<64) {',
      '          const style = getComputedStyle(element);',
      '          groupAncestryTrace.push({parentInGroup:batch.has(parent),parentMarked:parent.hasAttribute(marker),',
      '            sourceColor:style.color,parentColor:getComputedStyle(parent).color,restored:Boolean(restoreForProbe)});',
      '        }',
      '        try { '+classify+' }',
      '        finally { if (restoreForProbe) parent.removeAttribute(marker); }'
    ].join('\n'));
    source = source.slice(0,start)+local+source.slice(end);
  }
  return source.replace(size,"const batchLimit = preset === 'chromium' ? idleGroupSize : 4;")
    .replace(callback,callback.replace('paintBatch(','originalIdleGroupBatch('))
    .replace(init,[
      "  const idleGroupSize = new URLSearchParams(location.search).get('ndmIdleGroupSize')==='32' ? 32 : 16;",
      '  const idleGroupStats = {calls:0,totalMs:0,maxMs:0,over8Ms:0,over16Ms:0};',
      '  globalThis.readIdleGroupStats = ()=>idleGroupStats;',
      ...(auditBoundaries ? [
        '  const idleBoundaryAudit = ('+createIdleBoundaryAudit.toString()+')();',
        '  globalThis.readIdleBoundaryAudit = idleBoundaryAudit.read;'
      ] : []),
      ...(traceAncestry ? [
        '  const groupAncestryTrace = [];',
        "  const restoreGroupProbeParent = new URLSearchParams(location.search).has('ndmRestoreProbeParent');",
        '  globalThis.readGroupAncestryTrace = ()=>groupAncestryTrace;'
      ] : []),
      '  function paintBatch(deadline) {',
      '    const start = performance.now();',
      '    try { originalIdleGroupBatch(deadline); } finally {',
      '      const elapsed = performance.now()-start;',
      '      idleGroupStats.calls++;',
      '      idleGroupStats.totalMs += elapsed;',
      '      idleGroupStats.maxMs = Math.max(idleGroupStats.maxMs,elapsed);',
      '      if (elapsed>8) idleGroupStats.over8Ms++;',
      '      if (elapsed>16) idleGroupStats.over16Ms++;',
      '    }',
      '  }',
      '  ('+installPackingControl.toString()+')(()=>({groupSize:idleGroupSize}));',
      init
    ].join('\n'));
}
