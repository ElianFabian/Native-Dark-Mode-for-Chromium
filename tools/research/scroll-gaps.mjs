import assert from 'node:assert/strict';

export function withShortScrollLookahead(source) {
  const original = 'const lookahead = includeLookahead ? innerHeight * 1.25 : 0;';
  assert.equal(source.split(original).length,2);
  return source.replace(original,
    'const lookahead = includeLookahead ? innerHeight * (verifyEmpty ? .25 : 1.25) : 0;');
}

export function withDenseLookaheadControl(source, compareGeneration = false) {
  const original = 'const lookahead = includeLookahead ? innerHeight * 1.25 : 0;';
  const anchor = '  requestPreset();\n})();';
  assert.equal(source.split(original).length,2);
  assert.equal(source.split(anchor).length,2);
  if (compareGeneration) {
    const paint = 'const visible = paintVisibleSurfaces(false, false);';
    const scan = 'for (const element of collectVisibleSurfaces(false, true)) if (!visible?.has(element)) forgetSample(element);';
    assert.equal(source.split(paint).length,2);
    assert.equal(source.split(scan).length,2);
    source = source.replace(paint,'if (includeLookahead && generationLookahead) invalidateSourceSamples();\n          '+paint)
      .replace(scan,[
        "performance.mark('dense-invalidation-start');",
        'if (!generationLookahead) '+scan,
        "performance.mark('dense-invalidation-end');"
      ].join('\n            '));
  }
  return source.replace(original,
    'const lookahead = includeLookahead ? innerHeight * (verifyEmpty && shortDenseLookahead ? .25 : 1.25) : 0;')
    .replace(anchor,()=>`  const shortDenseLookahead = new URLSearchParams(location.search).has('shortDenseLookahead');
  const generationLookahead = new URLSearchParams(location.search).has('generationLookahead');
  document.addEventListener('ndm-dense-refresh', () => {
    // The fixture edits CSSOM synchronously. Establish the same visible pass
    // and generation in both modes before input, and measure background work
    // separately after the gesture.
    invalidateSourceSamples();
    if (${compareGeneration}) {
      scheduleViewport();
      scheduleViewport(true);
      cancelAnimationFrame(viewportFrame);
      flushViewport(performance.now());
    } else paintVisibleSurfaces(false, false);
  },{once:true});
  globalThis.denseLookaheadProbe = {
    mode:generationLookahead ? 'generation' : shortDenseLookahead ? 'short' : 'stock',
    jump(position = 1550) {
      window.scrollTo(0,position);
      scheduleViewport(true);
      cancelAnimationFrame(viewportFrame);
      flushViewport(performance.now());
    },
    finish() { scheduleDocument(); }
  };
` + anchor);
}

export function instrumentScrollGaps(source) {
  const wrappers = [];
  for (const [name,phase] of [
    ['paintBatch','idle'],['flushViewport','viewport'],
    ['paintVisibleSurfaces','full'],['inspectLocal','localInspection']
  ]) {
    const signature = 'function '+name+'(';
    assert.equal(source.split(signature).length,2);
    const original = 'scrollOriginal_'+name;
    source = source.replace(signature,'function '+original+'(');
    wrappers.push(`  function ${name}(...args) {
    if (performance.now() >= scrollProbeUntil${phase==='full' ? " || preset!=='chromium' || args[0] || args[3]" : ''}) return ${original}(...args);
    performance.mark('ndm-scroll-start-${phase}');
    try { return ${original}(...args); }
    finally { performance.mark('ndm-scroll-end-${phase}'); }
  }`);
  }
  const anchor = '  requestPreset();\n})();';
  assert.equal(source.split(anchor).length,2);
  const collectDirty = 'if (dirty.size) collectVisibleSurfaces(false, false, dirty, targets);';
  assert.equal(source.split(collectDirty).length,2);
  source = source.replace(collectDirty,collectDirty+'\n          const dirtyTargets = targets.size;');
  const inspect = 'if (targets.size) applyRoles(inspectLocal([...targets]));';
  assert.equal(source.split(inspect).length,2);
  source = source.replace(inspect,[
    'if (targets.size) {',
    "  if (performance.now() < scrollProbeUntil) performance.mark('ndm-scroll-batch',{detail:{",
    '    targets:targets.size,dirtyTargets,dirtyRoots:dirty.size,scrollRoots:scrolling.size,',
    '    viewport:repaintViewport,lookahead:includeLookahead,preload',
    '  }});',
    '  applyRoles(inspectLocal([...targets]));',
    '}'
  ].join('\n          '));
  return source.replace(anchor,()=>[
    '  let scrollProbeUntil = 0;',
    "  document.addEventListener('ndm-start-wheel-profile',()=>{ scrollProbeUntil = performance.now()+1800; },{once:true});",
    ...wrappers,anchor
  ].join('\n'));
}

function overlapped(intervals, start, end) {
  let covered = start, total = 0;
  for (const [left,right] of intervals) {
    if (left>=end) break;
    total += Math.max(0,Math.min(end,right)-Math.max(left,covered));
    covered = Math.max(covered,right);
  }
  return total / 1000;
}

export function summarizeScrollGaps(events,arm,frames) {
  const nav = arm.args?.data?.navigationId;
  const thread = events.filter(e=>e.pid===arm.pid && e.tid===arm.tid).sort((a,b)=>a.ts-b.ts);
  const phaseNames = ['idle','viewport','full','localInspection'];
  const spans = Object.fromEntries(phaseNames.map(name=>[name,[]]));
  const opening = new Map();
  for (const e of thread) {
    if (e.args?.data?.navigationId!==nav) continue;
    const found = /^ndm-scroll-(start|end)-(\w+)$/.exec(e.name);
    if (!found || !spans[found[2]]) continue;
    const [,side,phase] = found;
    if (side==='start') {
      assert.ok(!opening.has(phase),'Overlapping marks for '+phase);
      opening.set(phase,e.ts);
    } else if (opening.has(phase)) {
      spans[phase].push([opening.get(phase),e.ts]);
      opening.delete(phase);
    }
  }
  const intervals = Object.values(spans).flat().sort((a,b)=>a[0]-b[0]);
  const completeSlices = names => thread.filter(e=>e.ph==='X' && e.dur>0 && names.includes(e.name))
    .map(e=>[e.ts,e.ts+e.dur]);
  const style = completeSlices(['UpdateLayoutTree','Layout']);
  const tasks = completeSlices(['RunTask','ThreadControllerImpl::RunTask']);
  const script = {extension:[],page:[],other:[]};
  for (const e of thread) {
    if (e.ph!=='X' || e.dur<=0 || !['FunctionCall','EvaluateScript'].includes(e.name)) continue;
    const url = e.args?.data?.url ?? '';
    const type = url.startsWith('chrome-extension://') ? 'extension' :
      /^https?:\/\//.test(url) ? 'page' : 'other';
    script[type].push([e.ts,e.ts+e.dur]);
  }
  const localBatches = thread.filter(e=>e.name==='ndm-scroll-batch' && e.args?.data?.navigationId===nav)
    .map(e=>{
      const raw = e.args.data.detail;
      const {targets,dirtyTargets,dirtyRoots,scrollRoots,viewport,lookahead,preload} = typeof raw==='string' ? JSON.parse(raw) : raw;
      const range = spans.localInspection.find(([start])=>start>=e.ts);
      return range ? {range,targets,dirtyTargets,dirtyRoots,scrollRoots,viewport,lookahead,preload,ms:(range[1]-range[0])/1000} : null;
    }).filter(Boolean);
  const gesture = frames[0].update.args.event_latency.scroll_begin_arrival_us;
  const relevant = frames.filter(f=>f.update.args.event_latency.scroll_begin_arrival_us===gesture);
  const timestamps = [...new Set(relevant.map(f=>f.presentation.ts))];
  const dispatches = events.filter(e=>e.name==='SyntheticGestureTarget::DispatchInputEventToPlatform' &&
    e.args?.type==='MouseWheel' && e.ts>=arm.ts && e.ts<=timestamps.at(-1)).map(e=>e.ts).sort((a,b)=>a-b);
  const gaps = [];
  for (const [i,end] of timestamps.slice(1).entries()) {
    const start = timestamps[i];
    const gapMs = (end-start)/1000;
    if (gapMs<24) continue;
    const dispatchInside = dispatches.filter(t=>t>start && t<end);
    const next = relevant.filter(f=>f.presentation.ts===end);
    const firstNewUpdate = Math.min(...next.map(f=>f.update.ts));
    const firstSubmit = Math.min(...next.map(f=>f.submitted.ts));
    gaps.push({
      fromMs:(start-arm.ts)/1000,gapMs,dispatchCount:dispatchInside.length,
      newUpdateMs:(firstNewUpdate-start)/1000,submitToPresentationMs:(end-firstSubmit)/1000,
      mainTaskMs:overlapped(tasks,start,end), styleMs:overlapped(style,start,end),
      rendererMs:overlapped(intervals,start,end),
      paths:Object.fromEntries(phaseNames.map(p=>[p,overlapped(spans[p],start,end)])),
      scriptMs:Object.fromEntries(Object.entries(script).map(([type,ranges])=>[type,overlapped(ranges,start,end)])),
      localBatches:localBatches.filter(b=>b.range[1]>start && b.range[0]<end)
        .map(({range,...b})=>({...b,overlapMs:overlapped([range],start,end)})),
      jankFlag:next.some(f=>f.update.args.event_latency.is_janky_scrolled_frame===true)
    });
  }
  const classifications = events.filter(e=>e.name==='ScrollJankV4' && e.ph==='b' &&
    e.args?.scroll_jank_v4?.updates?.scroll_begin_arrival_us===gesture).map(e=>e.args.scroll_jank_v4);
  const reasons = {};
  for (const row of classifications) for (const entry of row.missed_vsyncs_per_jank_reason ?? []) {
    if (typeof entry.jank_reason!=='string' || !Number.isFinite(entry.missed_vsyncs)) continue;
    reasons[entry.jank_reason] = (reasons[entry.jank_reason] ?? 0)+entry.missed_vsyncs;
  }
  return {presentations:timestamps.length, dispatches:dispatches.length,
    localBatchCount:localBatches.length, maxLocalBatchTargets:Math.max(0,...localBatches.map(b=>b.targets)),
    totalLocalInspectionMs:localBatches.reduce((sum,b)=>sum+b.ms,0),
    maxLocalInspectionMs:Math.max(0,...localBatches.map(b=>b.ms)), chromeClassified:classifications.length,
    chromeFlagged:classifications.filter(row=>row.is_janky).length,missedVsyncReasons:reasons,gaps};
}
