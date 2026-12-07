import assert from 'node:assert/strict';

function createSignaturePhaseAudit(checkBackdropReuse) {
  const phases = {};
  const calls = {};
  const backdropReuse = {};
  const batches = new WeakSet();
  let context = 'unknown';
  let first = false;
  let paintBackdrops;
  const lateGeometry = new URLSearchParams(location.search).has('ndmLateGeometry');

  function time(name,start) {
    const elapsed = performance.now()-start;
    const row = phases[context+' '+name] ??= {calls:0,ms:0,firstCalls:0,firstMs:0,slowCalls:0,slowMs:0};
    row.calls++;
    row.ms += elapsed;
    if (first) {
      row.firstCalls++;
      row.firstMs += elapsed;
    }
    if (elapsed>=1) {
      row.slowCalls++;
      row.slowMs += elapsed;
    }
  }

  return {
    time,lateGeometry,
    project(element,signatureCache,compute) {
      if (!checkBackdropReuse) return compute();
      const fromSignatureCache = signatureCache.has(element);
      const fromPaintCache = paintBackdrops?.has(element);
      const start = performance.now();
      const value = compute();
      const elapsed = performance.now()-start;
      const row = backdropReuse[context] ??= {calls:0,signatureCached:0,paintAvailable:0,same:0,different:0,sameMs:0};
      row.calls++;
      if (fromSignatureCache) row.signatureCached++;
      else if (fromPaintCache) {
        row.paintAvailable++;
        if (String(value)===String(paintBackdrops.get(element))) {
          row.same++;
          row.sameMs += elapsed;
        } else row.different++;
      }
      return value;
    },
    run(kind,batch,paint,run) {
      const previous = context;
      const wasFirst = first;
      const oldPaintBackdrops = paintBackdrops;
      context = kind;
      first = !batches.has(batch);
      batches.add(batch);
      paintBackdrops = paint.solid;
      const start = performance.now();
      try {
        return run();
      } finally {
        const row = calls[kind] ??= {calls:0,ms:0};
        row.calls++;
        row.ms += performance.now()-start;
        context = previous;
        first = wasFirst;
        paintBackdrops = oldPaintBackdrops;
      }
    },
    read: () => ({calls,phases,...(checkBackdropReuse ? {backdropReuse} : {})})
  };
}

export function instrumentSignaturePhases(source,{checkBackdropReuse=false}={}) {
  const start = source.indexOf('  function sampleSignature(');
  const end = source.indexOf('  let inspectingElement;',start);
  assert.ok(start>=0 && end>start);
  let signature = source.slice(start,end);
  const replace = (from,to) => {
    assert.equal(signature.split(from).length,2,from);
    signature = signature.replace(from,to);
  };
  replace('    const rect = element.getBoundingClientRect();',[
    '    let tick = performance.now();',
    '    let rect;',
    '    if (!signaturePhases.lateGeometry) {',
    '      rect = element.getBoundingClientRect();',
    '      signaturePhases.time("geometry",tick);',
    '    }',
    '    tick = performance.now();'
  ].join('\n'));
  replace("getComputedStyle(element, '::after');","getComputedStyle(element, '::after');\n"+
    '    signaturePhases.time("pseudo handles",tick);\n    tick = performance.now();');
  replace('    return [\n      style.color,','    signaturePhases.time("structure",tick);\n'+
    '    tick = performance.now();\n    const values = [\n      style.color,');
  replace('      style.fill, style.stroke, style.fillOpacity, style.strokeOpacity,\n      String(chromiumTextBackdrop(element, backdrops.solid)),',[
    '      style.fill, style.stroke, style.fillOpacity, style.strokeOpacity',
    '    ];',
    '    signaturePhases.time("element style",tick);',
    '    tick = performance.now();',
    ...(checkBackdropReuse ?
      ['    values.push(String(signaturePhases.project(element,backdrops.solid,()=>chromiumTextBackdrop(element,backdrops.solid))));'] :
      ['    values.push(String(chromiumTextBackdrop(element, backdrops.solid)));']),
    '    signaturePhases.time("derived backdrop",tick);',
    '    tick = performance.now();',
    '    if (signaturePhases.lateGeometry) {',
    '      rect = element.getBoundingClientRect();',
    '      signaturePhases.time("geometry",tick);',
    '      tick = performance.now();',
    '    }',
    '    values.push('
  ].join('\n'));
  replace("card ? card.getElementsByTagName('img').length + '|' + (card.querySelector('img')?.currentSrc ?? '') : '',\n      ...[before, after].flatMap(pseudo => ['none', 'normal'].includes(pseudo.content) ?\n        [pseudo.content] : generatedSignatureProperties.map(property => pseudo[property]))\n    ].join('\\u0001');",[
    "card ? card.getElementsByTagName('img').length + '|' + (card.querySelector('img')?.currentSrc ?? '') : '');",
    '    signaturePhases.time("attributes and images",tick);',
    '    for (const pseudo of [before,after]) {',
    '      tick = performance.now();',
    '      const content = pseudo.content;',
    '      signaturePhases.time("pseudo content",tick);',
    '      tick = performance.now();',
    '      if (content==="none" || content==="normal") {',
    '        values.push(pseudo.content);',
    '        signaturePhases.time("empty pseudo",tick);',
    '      } else {',
    '        values.push(...generatedSignatureProperties.map(property=>pseudo[property]));',
    '        signaturePhases.time("generated pseudo",tick);',
    '      }',
    '    }',
    '    tick = performance.now();',
    "    const result = values.join('\\u0001');",
    '    signaturePhases.time("join",tick);',
    '    return result;'
  ].join('\n'));
  source = source.slice(0,start)+signature+source.slice(end);
  const call = 'sampleSignature(element, getComputedStyle(element), signatureBackdrops)';
  for (const [begin,end,kind,map] of [
    ['  function inspectLocal(','  function paintVisibleSurfaces(','idle','inspectSignatures'],
    ['  function paintVisibleSurfaces(','  function collectVisibleSurfaces(','full','fullSignatures']
  ]) {
    const from = source.indexOf(begin);
    const to = source.indexOf(end,from);
    assert.ok(from>=0 && to>from);
    const loop = source.slice(from,to);
    const check = call+' === recorded';
    const save = map+'.set(element, '+call+')';
    assert.equal(loop.split(check).length,2);
    assert.equal(loop.split(save).length,2);
    const instrumented = loop.replace(check,`signaturePhases.run('${kind} check',signatureBackdrops,backdrops,()=>${call}) === recorded`)
      .replace(save,`${map}.set(element, signaturePhases.run('${kind} save',signatureBackdrops,backdrops,()=>${call}))`);
    source = source.slice(0,from)+instrumented+source.slice(to);
  }
  const init = '  requestPreset();\n})();';
  assert.equal(source.split(init).length,2);
  return source.replace(init,'  const signaturePhases = ('+createSignaturePhaseAudit.toString()+')('+checkBackdropReuse+');\n'+
    '  globalThis.readSignaturePhases = signaturePhases.read;\n'+init);
}
