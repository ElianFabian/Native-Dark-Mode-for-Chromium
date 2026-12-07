// Attribute synchronous reads in a copied renderer. No per-element trace marks.
import assert from 'node:assert/strict';

function installReadProbe() {
  const rows = [];
  let pass, serial = 0, first = false;
  function span(name, read) {
    if (!pass) return read();
    const start = performance.now();
    try { return read(); }
    finally { pass.intervals.push([name,start,performance.now()]); }
  }
  return {
    rows,
    start() {
      const id = ++serial;
      pass = {id, start:performance.mark('ndm-reads-start-'+id).startTime, intervals:[], calls:0};
    },
    end() {
      pass.end = performance.mark('ndm-reads-end-'+pass.id).startTime;
      if (rows.length === 128) rows.shift();
      rows.push(pass);
      pass = undefined;
    },
    span,
    signature(element, backdrops, sample) {
      if (!pass) return sample(element,getComputedStyle(element),backdrops);
      pass.calls++;
      if (pass.calls > 1) return span('laterSignatures',()=>sample(element,getComputedStyle(element),backdrops));
      const style = span('firstStyleHandle',()=>getComputedStyle(element));
      first = true;
      try { return span('firstSignatureBody',()=>sample(element,style,backdrops)); }
      finally { first = false; }
    },
    rect(element) {
      return first ? span('firstGeometry',()=>element.getBoundingClientRect()) : element.getBoundingClientRect();
    }
  };
}

export function instrumentReads(source) {
  const replaceOnce = (input, from, to) => {
    assert.equal(input.split(from).length,2,from);
    return input.replace(from,()=>to);
  };
  const init = '  requestPreset();\n})();';
  source = replaceOnce(source,init,'  const readProbe = (' + installReadProbe.toString() +
    ')();\n  globalThis.readWheelIntervals = () => readProbe.rows;\n' + init);
  for (const [mark,method] of [['start','start'],['end','end']]) {
    const anchor = "performance.mark('ndm-full-"+mark+"');";
    const call = 'readProbe.'+method+'();';
    source = replaceOnce(source,anchor,mark==='start' ? anchor+call : call+anchor);
  }
  source = replaceOnce(source,'function sampleSignature(element, style, backdrops) {\n    const rect = element.getBoundingClientRect();',
    'function sampleSignature(element, style, backdrops) {\n    const rect = readProbe.rect(element);');
  const start = source.indexOf('  function paintVisibleSurfaces('), end = source.indexOf('  function collectVisibleSurfaces(',start);
  assert.ok(start>0 && end>start);
  let body = source.slice(start,end);
  for (const [name, expr] of [
    ['collection','collectVisibleSurfaces(onlyUnpainted, includeLookahead, changedRoots)'],
    ['disableSheet','sheet.disabled = true'],['rootScheme','getComputedStyle(document.documentElement).colorScheme'],
    ['classification','inspect(element, backdrops, switchingRenderer)'],['restoreSheet','sheet.disabled = disabled'],
    ['application','applyRoles(updates)']
  ]) body = replaceOnce(body,expr,"readProbe.span('"+name+"',()=>"+expr+")");
  const signature = 'sampleSignature(element, getComputedStyle(element), signatureBackdrops)';
  assert.equal(body.split(signature).length,3);
  body = body.replaceAll(signature,'readProbe.signature(element, signatureBackdrops, sampleSignature)');
  return source.slice(0,start)+body+source.slice(end);
}

// Blink events and both clock anchors must belong to the document's main thread.
// Union overlapping style/layout slices. firstGeometry nests in firstSignatureBody.
export function correlateReads(events, rows, arm, presentation) {
  const thread = events.filter(e=>e.pid===arm.pid && e.tid===arm.tid);
  const navigation = arm.args?.data?.navigationId;
  assert.ok(navigation,'Missing document navigation ID');
  const marks = new Map(thread.filter(e=>e.name.startsWith('ndm-reads-') &&
    e.args?.data?.navigationId===navigation).map(e=>[e.name,e.ts]));
  const blink = thread.filter(e=>['UpdateLayoutTree','Layout'].includes(e.name) && e.ph==='X' && e.dur>0);
  function overlap(intervals, from, to) {
    let sum = 0, used = from;
    for (const [left,right] of intervals) {
      sum += Math.max(0,Math.min(to,right)-Math.max(used,left));
      used = Math.max(used,right);
    }
    return sum/1000;
  }
  const result = [];
  for (const row of rows) {
    const start = marks.get('ndm-reads-start-'+row.id), end = marks.get('ndm-reads-end-'+row.id);
    if (start===undefined || end===undefined || start<arm.ts) continue;
    const clockErrorUs = Math.abs((end-start)-(row.end-row.start)*1000);
    assert.ok(clockErrorUs < 500,'Page and trace clocks differ by '+clockErrorUs+' microseconds');
    const slices = blink.filter(e=>e.ts<end && e.ts+e.dur>start);
    const ranges = slices.map(e=>[e.ts,e.ts+e.dur]).sort((a,b)=>a[0]-b[0]);
    const phases = {};
    function add(name, left, right) {
      const phase = phases[name] ??= {calls:0,ms:0,blinkMs:0};
      phase.calls++;
      phase.ms += (right-left)/1000;
      phase.blinkMs += overlap(ranges,left,right);
    }
    for (const [name,left,right] of row.intervals) {
      add(name,start+(left-row.start)*1000,start+(right-row.start)*1000);
    }
    // Publish disjoint phases so readers can sum them directly.
    if (row.calls) {
      assert.equal(phases.firstGeometry.calls,1);
      phases.firstSignatureBody.ms -= phases.firstGeometry.ms;
      phases.firstSignatureBody.blinkMs -= phases.firstGeometry.blinkMs;
      phases.firstSignatureRemainder = phases.firstSignatureBody;
      delete phases.firstSignatureBody;
    }
    result.push({beforeFirstPresentation:end<=presentation, calls:row.calls, ms:(end-start)/1000,
      blinkMs:overlap(ranges,start,end), styleEvents:slices.filter(e=>e.name==='UpdateLayoutTree').length,
      layoutEvents:slices.filter(e=>e.name==='Layout').length, clockErrorUs, phases});
  }
  const completed = [...marks].filter(([name,ts])=>name.startsWith('ndm-reads-start-') &&
    ts>=arm.ts && marks.has(name.replace('start','end')));
  assert.equal(result.length,completed.length,'Missing measured intervals for a complete refresh');
  return result;
}
