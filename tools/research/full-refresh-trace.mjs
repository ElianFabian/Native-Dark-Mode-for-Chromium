import assert from 'node:assert/strict';

function createRefreshProbe(active, detailed) {
  let pending = {}, deferred = {}, row, inspection;
  function count(bucket,cause) { bucket[cause] = (bucket[cause] ?? 0)+1; }
  function closeStage(end) {
    if (end > inspection.since) {
      inspection.spans.push([inspection.name, inspection.since - row.started, end - row.started]);
    }
  }
  return {
    request(later,cause) {
      count(later ? deferred : pending,cause);
      if (!later) {
        for (const [name,n] of Object.entries(deferred)) pending[name] = (pending[name] ?? 0)+n;
        deferred = {};
      }
    },
    start(meta) {
      if (active()) row = {...meta,causes:pending,phases:{},started:performance.now(),
        ...(detailed ? {inspections:[]} : {})};
      pending = {};
    },
    measure(name,run) {
      if (!row) return run();
      const start = performance.now();
      const profileInspection = detailed && name === 'classification';
      if (profileInspection) inspection = {name:'controlAndFrame', since:start, spans:[]};
      try { return run(); }
      finally {
        const end = performance.now();
        if (profileInspection) {
          closeStage(end);
          row.inspections.push(inspection.spans);
          inspection = undefined;
        }
        const phase = row.phases[name] ??= {calls:0,ms:0};
        phase.calls++;
        phase.ms += end-start;
      }
    },
    stage(name) {
      if (!inspection) return;
      const now = performance.now();
      closeStage(now);
      inspection.name = name;
      inspection.since = now;
    },
    compareSignature(before, after, savedMs) {
      if (!row || before === undefined) return;
      const reuse = row.signatureReuse ??= {repeated:0,equal:0,changed:0,equalSaveMs:0};
      reuse.repeated++;
      if (before === after) {
        reuse.equal++;
        reuse.equalSaveMs += savedMs;
      } else reuse.changed++;
    },
    finish(targets,skipped) {
      if (!row) return;
      const ended = performance.now();
      const {started,...detail} = row;
      performance.mark('ndm-full-study',{startTime:ended,detail:{...detail,targets,skipped,ms:ended-started}});
      row = undefined;
    }
  };
}

function replaceOnce(text,from,to) {
  assert.equal(text.split(from).length,2,from);
  return text.replace(from,()=>to);
}

export function tagRefreshRequests(source, probe) {
  function change(from,to) { source = replaceOnce(source,from,to); }
  change('function refreshChromium(deferred = false) {',
    'function refreshChromium(deferred = false, cause = "resize") {\n    '+probe+'.request(deferred === true,cause);');
  change("if (pending && preset === 'chromium') refreshChromium();",
    "if (pending && preset === 'chromium') refreshChromium(false,'deferredTimer');");
  change("if (preset === 'chromium') refreshChromium();\n    else {",
    "if (preset === 'chromium') refreshChromium(false,'stylesheetLoad');\n    else {");
  change('refreshChromium(true);\n                continue;', "refreshChromium(true,'rootInlineStyle');\n                continue;");
  change('refreshChromium();\n              paintStateBeforeFrame();',
    "refreshChromium(false,target===document.documentElement || target===document.body ? 'rootState' : 'stylesheetAttribute');\n              paintStateBeforeFrame();");
  change('refreshChromium(scriptOnly);',
    "refreshChromium(scriptOnly,scriptOnly ? 'headScript' : target?.closest('style') ? 'stylesheetText' : 'headStructure');");
  change("node.matches?.('link[rel~=\"stylesheet\"]')) refreshChromium();",
    "node.matches?.('link[rel~=\"stylesheet\"]')) refreshChromium(false,'addedStylesheet');");
  change('scheduleViewport(false, true);\n        refreshChromium();', "scheduleViewport(false, true);\n        refreshChromium(false,'activation');");
  return source;
}

export function instrumentInspectionStages(source, probe) {
  function insertStages(start, end, stages) {
    const left = source.indexOf('  function '+start+'(');
    const right = source.indexOf('  function '+end+'(',left);
    assert.ok(left > 0 && right > left);
    let body = source.slice(left,right);
    for (const [name,anchor] of stages) {
      const indentation = /^ +/.exec(anchor)[0];
      body = replaceOnce(body,anchor,indentation+probe+".stage('"+name+"');\n"+anchor);
    }
    source = source.slice(0,left)+body+source.slice(right);
  }
  // Boundaries keep the original evaluation order, including reads that can
  // resolve style on demand. Each inspection is partitioned once.
  insertStages('inspect','chromiumColor',[
    ['sourceStyle','      const style = getComputedStyle(element);'],
    ['artworkSnapshot','      rememberArtworkLayers(element, style);'],
    ['transitionRead','      const destination = originalTransitionColors(element, style);'],
    ['authoredSnapshot','      authoredPaint.set(element, {'],
    ['shadowAndBookkeeping','    const root = element.shadowRoot'],
    ['colorAndPaintSetup',"      return preset === 'chromium' ? chromiumColors("]
  ]);
  insertStages('chromiumColors','svgControlContext',[
    ['baseStyleAndTransition','    const style = getComputedStyle(element);'],
    ['imageAndGlyph','    const blend = '],
    ['artworkAndBacking','    const cardPaint = '],
    ['foregroundContrast','    let textFill;'],
    ['separatorsAndControlGlyphs','    const separators = '],
    ['panelEdges','    const linkEdge = '],
    ['artworkAndControlDetails','    const embeddedWordmark='],
    ['authoredFrame','    const boxBorder = '],
    ['labelAndFieldFrames','    const labelFrame = '],
    ['navigationAndDecorativePseudos','    const navigationEdge = '],
    ['declarationsAndTransition','    const fallbackControlIcon = ']
  ]);
  return source;
}

export function instrumentFullRefresh(source, detailed = false, auditReuse = false) {
  source = tagRefreshRequests(source,'fullStudy');
  function change(from,to) { source = replaceOnce(source,from,to); }
  const start = 'const visible = paintVisibleSurfaces(false, false);';
  change(start,[
    'fullStudy.start({lookaheadRequested:includeLookahead,dirty:dirty.size,nested:scrolling.size,preload});',
    'const skippedBefore = fullSkipped;',
    start
  ].join('\n          '));
  const lookahead = 'for (const element of collectVisibleSurfaces(false, true)) if (!visible?.has(element)) forgetSample(element);';
  change(lookahead,"fullStudy.measure('lookaheadCollectionAndInvalidation',()=>{ "+lookahead+" });");
  change('scheduleViewport(true);\n          }\n        } else {',
    'scheduleViewport(true);\n          }\n          fullStudy.finish(visible?.size ?? 0,fullSkipped-skippedBefore);\n        } else {');
  const first = source.indexOf('  function scrollOriginal_paintVisibleSurfaces(');
  const last = source.indexOf('  function collectVisibleSurfaces(',first);
  assert.ok(first>0 && last>first);
  let block = source.slice(first,last);
  for (const [name,expression] of [
    ['visibleCollection','collectVisibleSurfaces(onlyUnpainted, includeLookahead, changedRoots)'],
    ['rootScheme','getComputedStyle(document.documentElement).colorScheme'],
    ['classification','inspect(element, backdrops, switchingRenderer)'],
    ['application','applyRoles(updates)']
  ]) block = replaceOnce(block,expression,"fullStudy.measure('"+name+"',()=>"+expression+")");
  const signature = 'sampleSignature(element, getComputedStyle(element), signatureBackdrops)';
  assert.equal(block.split(signature).length,3);
  block = block.replaceAll(signature,"fullStudy.measure('signatures',()=>"+signature+")");
  if (auditReuse) {
    const timed = "fullStudy.measure('signatures',()=>"+signature+")";
    block = replaceOnce(block,'        for (const element of targets) {',
      '        for (const element of targets) {\n          let beforeSignature;');
    block = replaceOnce(block,'recorded !== undefined && '+timed+' === recorded',
      'recorded !== undefined && (beforeSignature = '+timed+') === recorded');
    block = replaceOnce(block,'fullSignatures.set(element, '+timed+');',`const saveStart = performance.now();
            const savedSignature = ${timed};
            fullStudy.compareSignature(beforeSignature, savedSignature, performance.now()-saveStart);
            fullSignatures.set(element, savedSignature);`);
  }
  source = source.slice(0,first)+block+source.slice(last);
  if (detailed) source = instrumentInspectionStages(source,'fullStudy');
  const init = '  requestPreset();\n})();';
  change(init,'  const fullStudy = ('+createRefreshProbe.toString()+')(()=>performance.now()<scrollProbeUntil,'+detailed+');\n'+init);
  return source;
}

function mergedIntervals(events, names) {
  const merged = [];
  for (const {name,ph,ts,dur} of events) {
    if (ph !== 'X' || !(dur > 0) || !names.has(name)) continue;
    const previous = merged.at(-1);
    if (previous && ts <= previous[1]) previous[1] = Math.max(previous[1], ts+dur);
    else merged.push([ts,ts+dur]);
  }
  return merged;
}

function overlapMs(ranges, left, right) {
  let overlap = 0;
  for (const [start,end] of ranges) {
    if (start >= right) break;
    overlap += Math.max(0,Math.min(right,end)-Math.max(left,start));
  }
  return overlap/1000;
}

function summarizeClassification(inspections, origin, style, gc, traced) {
  const stages = {};
  const emptyTiming = () => ({ms:0,styleLayoutMs:0,gcMs:0,otherMs:0});
  const totals = emptyTiming();
  let slowest;
  function add(timing, sample) {
    timing.ms += sample.ms;
    timing.styleLayoutMs += sample.styleLayoutMs;
    timing.gcMs += sample.gcMs;
    timing.otherMs += sample.otherMs;
  }
  for (const spans of inspections) {
    const one = emptyTiming();
    const parts = [];
    for (const [name,start,end] of spans) {
      const left = origin+start*1000, right = origin+end*1000;
      const sample = {ms:end-start,styleLayoutMs:overlapMs(style,left,right),gcMs:overlapMs(gc,left,right),
        otherMs:Math.max(0,end-start-overlapMs(traced,left,right))};
      add(one,sample);
      add(stages[name] ??= emptyTiming(),sample);
      parts.push({name,...sample});
    }
    if (!slowest || one.ms > slowest.ms) slowest = {...one,parts};
    add(totals,one);
  }
  return {calls:inspections.length,...totals,stages,slowest};
}

export function summarizeFullRefresh(events,arm,scrollGaps) {
  const thread = events.filter(e=>e.pid===arm.pid && e.tid===arm.tid).sort((a,b)=>a.ts-b.ts);
  const styleNames = ['UpdateLayoutTree','Layout'], gcNames = ['MinorGC','MajorGC'];
  const style = mergedIntervals(thread,new Set(styleNames));
  const gc = mergedIntervals(thread,new Set(gcNames));
  const traced = mergedIntervals(thread,new Set([...styleNames,...gcNames]));
  return thread.filter(e=>e.name==='ndm-full-study' && e.ts>=arm.ts &&
    e.args?.data?.navigationId===arm.args.data.navigationId).map(e=>{
      const raw = e.args.data.detail;
      const {inspections,...detail} = typeof raw==='string' ? JSON.parse(raw) : raw;
      const endedMs = (e.ts-arm.ts)/1000, beganMs = endedMs-detail.ms;
      const overlaps = scrollGaps.map(({fromMs,gapMs})=>Math.max(0,Math.min(endedMs,fromMs+gapMs)-Math.max(beganMs,fromMs)));
      const classification = inspections && summarizeClassification(inspections,e.ts-detail.ms*1000,style,gc,traced);
      if (classification) {
        assert.equal(classification.calls,detail.phases.classification?.calls ?? 0);
        assert.ok(Math.abs(classification.ms-(detail.phases.classification?.ms ?? 0)) < .01);
      }
      return {...detail,beganMs,endedMs,overlapWithScrollGapsMs:overlaps.reduce((sum,ms)=>sum+ms,0),
        ...(classification ? {classification} : {})};
    });
}
