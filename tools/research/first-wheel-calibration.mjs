import assert from 'node:assert/strict';

const taskNames = new Set(['RunTask','ThreadControllerImpl::RunTask']);
const layoutNames = new Set(['UpdateLayoutTree','Layout']);
const idleNames = new Set(['FireIdleCallback']);

export function firstWheelPhases(events, drainTime) {
  return rendererPhaseTimes(events,drainTime,[
    ['beforeWheel','wheel-arm'],
    ['gesture','wheel-calibration-gesture-done'],
    ['afterGesture','wheel-calibration-drained']
  ]);
}

export function rendererPhaseTimes(events, endTime, phases) {
  const marks = phases.map(([,name])=>events.find(event=>event.name===name));
  assert.ok(marks.every(Boolean),'Missing calibration checkpoints');
  const first = marks[0], end = marks.at(-1);
  assert.ok(marks.every(event=>event.pid===first.pid && event.tid===first.tid &&
    event.args?.data?.navigationId===first.args?.data?.navigationId),'Checkpoints must share a document and renderer thread');
  const origin = end.ts-endTime*1000;
  assert.ok(origin<first.ts && marks.slice(1).every((mark,i)=>marks[i].ts<mark.ts),
    'Unexpected calibration checkpoint order');
  const intervals = events.filter(event=>event.pid===first.pid && event.tid===first.tid &&
    event.ph==='X' && event.dur>0 && event.ts+event.dur>origin && event.ts<end.ts)
    .sort((a,b)=>a.ts-b.ts);
  assert.ok(intervals.some(event=>taskNames.has(event.name)),'No renderer main-thread task events');

  function duration(names, left, right) {
    let ms = 0, end = left;
    for (const event of intervals) {
      if (!names.has(event.name)) continue;
      const start = Math.max(end,event.ts);
      const stop = Math.min(right,event.ts+event.dur);
      if (stop>start) {
        ms += (stop-start)/1000;
        end = stop;
      }
    }
    return ms;
  }
  return Object.fromEntries(phases.map(([label],i)=>{
    const left = i===0 ? origin : marks[i-1].ts;
    const right = marks[i].ts;
    return [label,{
      elapsedMs:(right-left)/1000,
      taskMs:duration(taskNames,left,right),
      layoutMs:duration(layoutNames,left,right),
      idleCallbackMs:duration(idleNames,left,right)
    }];
  }));
}

function median(values) {
  const sorted = [...values].sort((a,b)=>a-b);
  assert.ok(sorted.length>0);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
}

export function summarizeCalibration(trials) {
  const pairs = [];
  for (const a of trials.filter(row=>row.policy==='chromium' && row.status==='complete')) {
    const b = trials.find(row=>row.block===a.block && row.policy==='stock-repeat' && row.status==='complete');
    if (!b) continue;
    const delta = {};
    for (const phase of Object.keys(a.calibration)) {
      delta[phase] = b.calibration[phase].taskMs-a.calibration[phase].taskMs;
    }
    delta.armThroughDrain = b.taskThroughDrainMs-a.taskThroughDrainMs;
    delta.navigationThroughDrain = Object.keys(a.calibration).reduce((sum,phase)=>sum+delta[phase],0);
    pairs.push({block:a.block,order:trials.indexOf(a)<trials.indexOf(b)?'AB':'BA',delta});
  }
  if (!pairs.length) return {pairs,phaseMedians:{},variation:{}};
  const phaseMedians = Object.fromEntries(Object.keys(trials.find(row=>row.calibration).calibration).map(phase=>[
    phase,Object.fromEntries(['taskMs','elapsedMs','layoutMs','idleCallbackMs'].map(field=>[
      field,median(trials.filter(row=>row.status==='complete').map(row=>row.calibration[phase][field]))
    ]))
  ]));
  const variation = Object.fromEntries(Object.keys(pairs[0].delta).map(name=>{
    const absolute = pairs.map(pair=>Math.abs(pair.delta[name]));
    return [name,{medianAbsoluteMs:median(absolute),maxAbsoluteMs:Math.max(...absolute),
      atMost35Ms:absolute.filter(value=>value<=35).length}];
  }));
  return {pairs,phaseMedians,variation};
}
