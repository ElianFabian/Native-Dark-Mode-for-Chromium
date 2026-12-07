import assert from 'node:assert/strict';

const instrumented = {
  collectVisibleSurfaces: 'collection',
  paintVisibleSurfaces: 'viewport',
  flushViewport: 'viewport',
  inspectLocal: 'inspection',
  paintBatch: 'idle',
  applyRoles: 'apply',
  refreshChromium: 'refresh',
  paintForegroundBeforeFrame: 'foreground',
  refreshForegroundPaint: 'foreground',
  refreshHoverPaint: 'hover'
};

export function installDrainProbe(source, init, {targets}) {
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length,2,anchor);
    source = source.replace(anchor,()=>replacement);
  }
  replace('    observer = new MutationObserver(records => {',`    observer = new MutationObserver(records => {
      if (!drainData) return processDrainRecords(records);
      ${targets?`for (const record of records) {
        const attribute = record.attributeName;
        const key = attribute === marker || attribute === transitionMarker || attribute === sampleMarker ?
          'extension attributes' : attribute ?? record.type;
        drainData.mutations[key] = (drainData.mutations[key] ?? 0) + 1;
      }`:''}
      return measureDrainCall('MutationObserver','observer',processDrainRecords,undefined,[records]);
    });
    function processDrainRecords(records) {`);
  replace('    });\n    observer.observe(document, next', '    }\n    observer.observe(document, next');
  for (const name of Object.keys(instrumented)) {
    replace('function '+name+'(', 'function unmeasured_'+name+'(');
  }
  if (targets) {
    replace('  function inspect(element,', '  function unmeasured_inspect(element,');
    const root = '            documentScan = root === document.documentElement;';
    replace(root,root+`
            if (drainData) {
              const label = root === document.documentElement ? 'document' :
                root === drainData.track ? 'track' : root.nodeName.toLowerCase();
              drainData.roots[label] = (drainData.roots[label] ?? 0) + 1;
            }`);
  }

  const wrappers = Object.entries(instrumented).map(([name,group])=>`
  function ${name}(...args) {
    if (!drainData) return unmeasured_${name}.apply(this,args);
    return measureDrainCall('${name}', '${group}', unmeasured_${name}, this, args);
  }`);

  replace(init,`  let drainData, drainFrames;
  globalThis.settledStartDrainProbe = () => {
    drainFrames = [];
    drainData = { next:0, passes:[], roots:{}, mutations:{}, changedRepeats:[]
      ${targets?', track:document.querySelector(".probe-track"), seen:new WeakMap(), pendingChecks:new Map()':''} };
  };
  globalThis.settledFinishDrainProbe = () => {
    const { passes, roots, mutations, changedRepeats } = drainData;
    drainData = drainFrames = undefined;
    return { passes, roots, mutations, changedRepeats };
  };

  function measureDrainCall(name, group, callback, context, args) {
    if (group === 'inspection')
      group = drainFrames.some(frame=>frame.group==='idle') ? 'idle inspection' : 'viewport inspection';
    const id = ++drainData.next;
    const parent = drainFrames.at(-1)?.name;
    const pass = { id, name, group, parent, targets:name==='inspectLocal'?args[0].length:undefined,
      inspections:0, repeated:0, repeatedInGeneration:0, fromViewport:0,
      sameRepeatOutput:0, sameInstalledOutput:0, repeatChangedInstalled:0, skippedBySignature:0 };
    drainData.passes.push(pass);
    const label = id + ':' + name + ':' + group;
    const signatureSkips = fullSkipped + precheckSkipped;
    drainFrames.push(pass);
    performance.mark('drain-begin:' + label);
    ${targets?`
    const checks = group==='apply' && drainData.pendingChecks.size ?
      args[0].filter(([element])=>drainData.pendingChecks.has(element)).map(([element])=>{
        const detail = drainData.pendingChecks.get(element);
        drainData.pendingChecks.delete(element);
        detail.beforeApply = drainPaintFacts(element);
        return [element,detail];
      }) : [];
    `:''}
    try { return callback.apply(context,args); }
    finally {
      ${targets?'for (const [element,detail] of checks) detail.afterApply = drainPaintFacts(element);':''}
      performance.mark('drain-end:' + label);
      pass.skippedBySignature = fullSkipped + precheckSkipped - signatureSkips;
      drainFrames.pop();
    }
  }
  ${wrappers.join('\n')}
  ${targets?`
  function drainPaintFacts(element) {
    const style = getComputedStyle(element), rect = element.getBoundingClientRect();
    const clip = element.closest('.probe-window')?.getBoundingClientRect();
    return { color:style.color, textFill:style.webkitTextFillColor, background:style.backgroundColor,
      inMotionViewport: Boolean(rect.width && rect.height && rect.right>Math.max(0,clip?.left ?? 0) &&
        rect.bottom>Math.max(0,clip?.top ?? 0) && rect.left<Math.min(innerWidth,clip?.right ?? innerWidth) &&
        rect.top<Math.min(innerHeight,clip?.bottom ?? innerHeight)) };
  }

  function inspect(element, backdrops, switchingRenderer) {
    if (!drainData) return unmeasured_inspect(element, backdrops, switchingRenderer);
    const pass = drainFrames.at(-1);
    const group = pass?.group ?? 'other';
    const generation = sampleGeneration;
    const result = unmeasured_inspect(element, backdrops, switchingRenderer);
    const output = result ? result.declarations + '\\n' + (result.transition?.guard ?? '') +
      '\\n' + JSON.stringify(result.pseudoStyles) : undefined;
    const installed = elementColorRules.get(element)?.key;
    const prior = drainData.seen.get(element);
    if (pass) {
      pass.inspections++;
      if (output === installed) pass.sameInstalledOutput++;
      if (prior) {
        pass.repeated++;
        if (prior.generation === generation) pass.repeatedInGeneration++;
        if (prior.group === 'viewport inspection' || prior.group === 'viewport') pass.fromViewport++;
        if (prior.output === output) pass.sameRepeatOutput++;
        if (output !== installed) pass.repeatChangedInstalled++;
        if (prior.output !== output && drainData.changedRepeats.length < 24) {
          const detail = {
            pass:pass.id, previousPass:prior.pass, tag:element.localName, id:element.id,
            classes:element.getAttribute('class'), parentId:element.parentElement?.id,
            parentClasses:element.parentElement?.getAttribute('class'),
            previous:prior.output?.slice(0,600), current:output?.slice(0,600)
          };
          drainData.changedRepeats.push(detail);
          drainData.pendingChecks.set(element,detail);
        }
      }
    }
    drainData.seen.set(element, { group, generation, output, pass:pass?.id });
    return result;
  }
  `:''}
${init}`);
  return source;
}

function unionMicroseconds(intervals, left, right) {
  let total = 0, end = left;
  for (const [start,finish] of intervals) {
    const from = Math.max(end,start);
    const to = Math.min(right,finish);
    if (to>from) {
      total += to-from;
      end = to;
    }
  }
  return total;
}

export function summarizeDrainTrace(events, capture) {
  const click = events.find(event=>event.name==='settled-input-click');
  const motion = events.find(event=>event.name==='settled-first-motion');
  const end = events.find(event=>event.name==='settled-input-end');
  assert.ok(click && motion && end && click.ts<=motion.ts && motion.ts<=end.ts);
  assert.ok([motion,end].every(event=>event.pid===click.pid && event.tid===click.tid));
  const thread = events.filter(event=>event.pid===click.pid && event.tid===click.tid).sort((a,b)=>a.ts-b.ts);
  const tasks = [], layout = [], start = new Map(), measured = new Map(), edges = [];
  for (const event of thread) {
    if (event.ph==='X' && ['RunTask','ThreadControllerImpl::RunTask'].includes(event.name)) {
      tasks.push([event.ts,event.ts+event.dur]);
    }
    if (event.ph==='X' && ['UpdateLayoutTree','Layout'].includes(event.name)) layout.push([event.ts,event.ts+event.dur]);
    const match = /^drain-(begin|end):(\d+):/.exec(event.name);
    if (!match) continue;
    const id = Number(match[2]);
    if (match[1]==='begin') start.set(id,event.ts);
    else {
      assert.ok(start.has(id),'Missing renderer pass start');
      const from = start.get(id);
      const to = event.ts;
      measured.set(id,{from,to});
      if (to>from) edges.push({ts:from,id,enter:true},{ts:to,id,enter:false});
    }
  }
  const byId = new Map(capture?.passes.map(pass=>[pass.id,pass]));
  assert.equal(measured.size,byId.size,'Incomplete renderer pass trace');
  edges.sort((a,b)=>a.ts-b.ts || Number(a.enter)-Number(b.enter) || a.id-b.id);
  const segments = [], active = new Set();
  let previous = click.ts;
  for (const {ts,id,enter} of edges) {
    const pass = byId.get([...active].at(-1));
    if (pass && ts>previous) segments.push([previous,ts,pass.group]);
    if (enter) active.add(id);
    else active.delete(id);
    previous = ts;
  }
  function summarize(left,right) {
    const exclusiveMs = {};
    for (const [from,to,group] of segments) {
      const duration = Math.max(0, Math.min(right,to)-Math.max(left,from))/1000;
      if (duration) exclusiveMs[group] = (exclusiveMs[group] ?? 0) + duration;
    }
    return {
      elapsedMs:(right-left)/1000,
      tracedTaskMs:tasks.length ? unionMicroseconds(tasks,left,right)/1000 : null,
      styleLayoutMs:unionMicroseconds(layout,left,right)/1000,
      exclusiveMs
    };
  }
  const passes = (capture?.passes ?? []).map(pass=>{
    const { from,to }=measured.get(pass.id);
    return {...pass,startMs:(from-click.ts)/1000,durationMs:(to-from)/1000,
      window:to<=motion.ts?'before':from>=motion.ts?'after':'spanning'};
  });
  return { before:summarize(click.ts,motion.ts), after:summarize(motion.ts,end.ts),
    passes, roots:capture?.roots, mutations:capture?.mutations, changedRepeats:capture?.changedRepeats };
}
