// Attribute startup on a copied renderer. Keep trace marks off the hot path.
import assert from 'node:assert/strict';
import {instrumentInspectionStages} from './full-refresh-trace.mjs';

function createStartupProbe(detailed) {
  const origin = performance.mark('ndm-startup-origin').startTime;
  const limit = 5000;
  const paths = [], details = Object.create(null), repeats = Object.create(null);
  const seen = new WeakMap(), awaitingPaint = new WeakMap();
  const idleStages = {};
  let active, intervalStart;
  let inspection;

  function finishStage(now) {
    const bucket = idleStages[inspection.kind] ??= {};
    bucket[inspection.stage] = (bucket[inspection.stage] ?? 0) + now-inspection.started;
  }

  function stage(next) {
    if (!inspection) return;
    const now = Math.min(limit,performance.now());
    finishStage(now);
    inspection.stage = next;
    inspection.started = now;
  }

  function switchPath(next, now) {
    if (active && now > intervalStart) paths.push([active,intervalStart,now]);
    active = next;
    intervalStart = now;
  }

  function path(name, run) {
    const start = Math.min(limit,performance.now());
    if (start===limit || active===name) return run();
    const parent = active;
    switchPath(name,start);
    try { return run(); }
    finally { switchPath(parent,Math.min(limit,performance.now())); }
  }

  function detail(name, run, element, generation, hasSample) {
    const start = performance.now();
    if (start>=limit) return run();
    if (!active) return path('otherRenderer',()=>detail(name,run,element,generation,hasSample));
    let pending;
    if (element) {
      const prior = seen.get(element);
      name = prior===undefined ? 'firstInspection' : 'repeatInspection';
      if (prior!==undefined) {
        const reason = prior!==generation ? 'sourceAdvanced' : hasSample ? 'sampleRetained' : 'sampleForgotten';
        const group = repeats[active] ??= Object.create(null);
        const repeat = group[reason] ??= {calls:0,ms:0,applied:0,samePaint:0,samePaintMs:0};
        repeat.calls++;
        pending = {repeat,ms:0};
        awaitingPaint.set(element,pending);
      }
      seen.set(element,generation);
    }
    const entry = details[active] ??= Object.create(null);
    const row = entry[name] ??= {calls:0,ms:0};
    row.calls++;
    const profileInspection = detailed && element && active === 'idleScan';
    const previous = inspection;
    if (profileInspection) inspection = {kind:name,stage:'controlAndFrame',started:start};
    try { return run(); }
    finally {
      const end = Math.min(limit,performance.now());
      const ms = end-start;
      if (profileInspection) {
        finishStage(end);
        inspection = previous;
      }
      row.ms += ms;
      if (pending) {
        pending.ms = ms;
        pending.repeat.ms += ms;
      }
    }
  }

  function output(element, key, installed) {
    const pending = awaitingPaint.get(element);
    if (!pending) return;
    awaitingPaint.delete(element);
    if (performance.now()>=limit) return;
    pending.repeat.applied++;
    if ((key || undefined)===(installed || undefined)) {
      pending.repeat.samePaint++;
      pending.repeat.samePaintMs += pending.ms;
    }
  }

  return {path,detail,stage,output,read:()=>({origin,paths,details,repeats,idleStages})};
}

export function instrumentStartup(source, {localInspection = false, detailed = false} = {}) {
  if (detailed) source = instrumentInspectionStages(source,'startup');
  const wrappers = [];
  for (const [name,phase,kind] of [
    ['paintBatch','idleScan','path'],
    ['flushViewport','viewportOther','path'],
    ['setPreset','presetChange','path'],
    ['paintVisibleSurfaces','fullViewport','full'],
    ['inspect','inspection','detail'],
    ['sampleSignature','signature','detail'],
    ['collectVisibleSurfaces','collection','detail'],
    ['applyRoles','application','detail'],
    ...(localInspection ? [['inspectLocal','localInspection','detail']] : [])
  ]) {
    const from = 'function '+name+'(';
    assert.equal(source.split(from).length,2,from);
    const original = 'startupOriginal_'+name;
    source = source.replace(from,'function '+original+'(');
    const call = '()=>'+original+'(...args)';
    const measure = kind==='full'
      ? "preset==='chromium' && !args[0] && !args[3] ? startup.path('"+phase+"',"+call+") : "+original+'(...args)'
      : "startup."+kind+"('"+phase+"',"+call+(name==='inspect' ? ',args[0],sampleGeneration,sampledElements.has(args[0])' : '')+")";
    wrappers.push('  function '+name+'(...args) { return '+measure+'; }');
  }
  const anchor = '  requestPreset();\n})();';
  assert.equal(source.split(anchor).length,2);
  const apply = 'if (elementColorRules.get(element)?.key === key) continue;';
  assert.equal(source.split(apply).length,2);
  source = source.replace(apply,()=>[
    'const installed = elementColorRules.get(element)?.key;',
    'startup.output(element,key,installed);',
    'if (installed === key) continue;'
  ].join('\n      '));
  return source.replace(anchor,()=>[
    '  const startup = ('+createStartupProbe.toString()+')('+detailed+');',
    '  globalThis.readStartupProfile = startup.read;',
    ...wrappers,anchor
  ].join('\n'));
}

// Chromium's style and layout events can nest. Merge them before attributing
// overlap to the disjoint renderer intervals, then report the remainder.
export function summarizeStartup(events, data, cutoffMs, {stopAtCutoff = false} = {}) {
  const cutoff = events.find(e=>e.name==='ndm-load-cutoff');
  assert.ok(cutoff?.args?.data?.navigationId,'No navigation checkpoint in trace');
  const thread = events.filter(e=>e.pid===cutoff.pid && e.tid===cutoff.tid);
  const origin = cutoff.ts-cutoffMs*1000;
  const limit = stopAtCutoff ? Math.min(cutoff.ts,origin+5000000) : origin+5000000;
  if (data) {
    const marker = thread.find(e=>e.name==='ndm-startup-origin' && e.args?.data?.navigationId===cutoff.args.data.navigationId);
    assert.ok(marker,'No renderer startup clock in document trace');
    assert.ok(Math.abs(marker.ts-(origin+data.origin*1000))<500,'Startup clocks differ by more than 0.5 ms');
  }
  const ranges = [];
  for (const e of thread.filter(e=>e.ph==='X' && e.dur>0 && ['UpdateLayoutTree','Layout'].includes(e.name)).sort((a,b)=>a.ts-b.ts)) {
    const left = Math.max(origin,e.ts), right = Math.min(limit,e.ts+e.dur);
    if (right<=left) continue;
    const previous = ranges.at(-1);
    if (previous && previous[1]>=left) previous[1] = Math.max(previous[1],right);
    else ranges.push([left,right]);
  }
  const blinkMs = ranges.reduce((sum,[a,b])=>sum+(b-a)/1000,0);
  const paths = {};
  let last = 0, usedStyleMs = 0;
  for (const [path,start,end] of data?.paths ?? []) {
    assert.ok(start>=last && end>=start && end<=5000,'Invalid or overlapping startup intervals');
    last = end;
    const a = origin+start*1000, b = Math.min(limit,origin+end*1000);
    if (b<=a) continue;
    const row = paths[path] ??= {ms:0,blinkMs:0};
    row.ms += (b-a)/1000;
    for (const [left,right] of ranges) {
      if (left>=b) break;
      row.blinkMs += Math.max(0,Math.min(right,b)-Math.max(left,a))/1000;
    }
  }
  for (const row of Object.values(paths)) usedStyleMs += row.blinkMs;
  assert.ok(usedStyleMs<=blinkMs+0.01,'Attributed more style work than traced');
  for (const [kind, stages] of Object.entries(data?.idleStages ?? {})) {
    const sum = Object.values(stages).reduce((total,ms)=>total+ms,0);
    assert.ok(Math.abs(sum-data.details.idleScan[kind].ms)<0.01,'Idle classification stages do not partition inspection time');
  }
  return {paths,details:data?.details ?? {}, repeats:data?.repeats ?? {}, idleStages:data?.idleStages ?? {}, blinkMs,
    blinkOutsideRendererMs:Math.max(0,blinkMs-usedStyleMs)};
}
