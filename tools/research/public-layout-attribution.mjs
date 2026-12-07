import assert from 'node:assert/strict';

const layoutEvents = new Set(['UpdateLayoutTree','Layout']);

function stackSummary(event) {
  const args = event.args ?? {};
  const trace = args.beginData?.stackTrace ?? args.data?.stackTrace ?? args.stackTrace;
  const frames = Array.isArray(trace) ? trace : trace?.callFrames;
  if (!Array.isArray(frames) || !frames.length) return {origin:'unavailable'};
  const extension = frames.find(frame=>/^chrome-extension:\/\//.test(frame?.url ?? '') &&
    /\/website-theme\.js(?:$|[?#])/.test(frame.url));
  if (!extension) return {origin:frames.some(frame=>/^https?:/.test(frame?.url ?? ''))?'web':'other'};
  const fn = extension.functionName;
  const line = Number(extension.lineNumber);
  return {
    origin:'extension',
    fn:typeof fn==='string' && /^[\w .<>-]{1,100}$/.test(fn) ? fn : undefined,
    line:Number.isInteger(line) && line>0?line:undefined
  };
}

function invalidationCounts(events,start,finish) {
  const counts = {};
  const seen = new Set(['ScheduleStyleInvalidationTracking','StyleRecalcInvalidationTracking',
    'StyleInvalidatorInvalidationTracking','LayoutInvalidationTracking']);
  const attributes = ['data-native-dark-mode-sampling','data-native-dark-mode-paint','data-native-dark-mode-transition'];
  for (const event of events) {
    if (!seen.has(event.name) || event.ts<start || event.ts>finish) continue;
    const data = event.args?.data ?? event.args?.beginData ?? {};
    const facts = [data.changedAttribute,data.attributeName,data.reason,data.extraData,data.selectorPart]
      .filter(value=>typeof value==='string');
    const attribute = attributes.find(name=>facts.some(value=>value.includes(name)));
    const stack = stackSummary(event);
    const label = [event.name,attribute,stack.fn].filter(Boolean).join(' / ');
    counts[label] = (counts[label] ?? 0)+1;
  }
  return counts;
}

export function attributePublicLayout(events, dispatch, moved, end, capture) {
  assert.ok(dispatch && moved && end,'Missing layout attribution checkpoints');
  const thread = events.filter(event=>event.pid===moved.pid && event.tid===moved.tid);
  const byId = new Map((capture?.passes ?? []).map(pass=>[pass.id,pass]));
  const passStack = new Map();
  const scopes = [];
  const probeStack = new Map();
  const stackCosts = {}, types = {};
  const start = dispatch.ts;
  const finish = end.ts;

  for (const event of thread.sort((a,b)=>a.ts-b.ts)) {
    const pass = /^drain-(begin|end):(\d+):/.exec(event.name);
    if (pass) {
      const id = Number(pass[2]);
      if (pass[1]==='begin') passStack.set(id,event.ts);
      else if (passStack.has(id) && byId.has(id)) {
        const from = passStack.get(id), to = event.ts;
        const {name,group} = byId.get(id);
        if (to>from && to>start && from<finish) scopes.push({
          from,to,path:group==='inspection'?name:group,operation:name
        });
        passStack.delete(id);
      }
    }
    const probe = /^public-probe-(begin|end):([a-z-]+)$/.exec(event.name);
    if (probe) {
      const [,edge,name] = probe;
      if (edge==='begin') probeStack.set(name,event.ts);
      else if (probeStack.has(name)) {
        const from = probeStack.get(name), to = event.ts;
        if (to>from && to>start && from<finish) scopes.push({from,to,path:'measurement probe',operation:name});
        probeStack.delete(name);
      }
    }
  }
  const layouts = thread.filter(event=>layoutEvents.has(event.name) && event.ph==='X' && event.dur>0 &&
    event.ts+event.dur>start && event.ts<finish);
  const stacks = new Map(layouts.map(event=>[event,stackSummary(event)]));
  const edges = new Set([start,moved.ts,finish]);
  function addBounds(from,to) {
    if (to<=start || from>=finish) return;
    edges.add(Math.max(start,from));
    edges.add(Math.min(finish,to));
  }
  for (const {from,to} of scopes) addBounds(from,to);
  for (const event of layouts) addBounds(event.ts,event.ts+event.dur);
  const bounds = [...edges].filter(value=>value>=start && value<=finish).sort((a,b)=>a-b);
  const buckets = {};
  let total = 0, beforeScrollEventMs = 0;
  function owner(from,to) {
    let best;
    for (const scope of scopes) {
      if (scope.from>from || scope.to<to) continue;
      if (!best || scope.to-scope.from<best.to-best.from) best = scope;
    }
    return best ?? {path:'outside marked scopes',operation:'unattributed'};
  }
  for (let i=1;i<bounds.length;i++) {
    const from = bounds[i-1], to = bounds[i];
    // Attribute nested events to the innermost layout slice. The resulting
    // operation and stack totals count every interval only once.
    let active;
    for (const event of layouts) {
      if (event.ts>from) break;
      if (event.ts+event.dur>=to && (!active || event.dur<active.dur)) active = event;
    }
    if (!active) continue;
    const elapsed = (to-from)/1000;
    total += elapsed;
    if (to<=moved.ts) beforeScrollEventMs += elapsed;
    const {path,operation} = owner(from,to);
    const name = path+' / '+operation;
    const bucket = buckets[name] ??= {ms:0,beforeScrollEventMs:0};
    bucket.ms += elapsed;
    if (to<=moved.ts) bucket.beforeScrollEventMs += elapsed;
    const stack = stacks.get(active);
    const source = [stack.origin,stack.fn,stack.line].filter(value=>value!==undefined).join(' / ');
    stackCosts[source] = (stackCosts[source] ?? 0)+elapsed;
    types[active.name] = (types[active.name] ?? 0)+elapsed;
  }
  const biggest = layouts.map(event=>{
    const from = Math.max(start,event.ts), to = Math.min(finish,event.ts+event.dur);
    return {startMs:(from-start)/1000,ms:(to-from)/1000,type:event.name,...owner(from,to),
      stack:stacks.get(event)};
  }).sort((a,b)=>b.ms-a.ms).slice(0,12)
    .map(({from,to,...row})=>row);
  return {totalMs:total,beforeScrollEventMs,eventCount:layouts.length,buckets,stackCosts,types,biggest,
    invalidations:invalidationCounts(thread,start,finish)};
}
