import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

export function instrumentReveal(source) {
  function insert(anchor, body) {
    assert.equal(source.split(anchor).length,2,anchor);
    source = source.replace(anchor,()=>body);
  }
  const init = '  requestPreset();\n})();';
  insert(init,`  let revealTarget;
  document.addEventListener('wheel-research-target', e => {
    revealTarget = e.target;
    performance.mark('ndm-tile:armed:sampled='+sampledElements.has(revealTarget));
  },true);
  `+init);
  const inspect = 'function inspect(element, backdrops, switchingRenderer = false) {';
  insert(inspect,inspect+"\n    if (element===revealTarget) performance.mark('ndm-tile:inspect');");
  const current = source.includes('function hasCurrentSample(') ? 'hasCurrentSample(element)' : 'sampledElements.has(element)';
  const skip = 'if (targets.has(element) || onlyUnpainted && '+current+') continue;';
  insert(skip,"if (element===revealTarget && onlyUnpainted && "+current+") performance.mark('ndm-tile:already-sampled');\n        "+skip);
  const check = 'if (!inViewport && !canvas) continue;';
  insert(check,"if (element===revealTarget) performance.mark('ndm-tile:collect:'+inViewport+':lookahead='+includeLookahead);\n        "+check);
  const apply = 'if (elementColorRules.get(element)?.key === key) continue;';
  insert(apply,"if (element===revealTarget) performance.mark('ndm-tile:apply:'+(elementColorRules.get(element)?.key === key ? 'same' : paint ? 'install' : elementColorRules.has(element) ? 'clear' : 'already-clear'));\n      "+apply);
  const forget = 'function forgetSample(element) {';
  insert(forget,forget+"\n    if (element===revealTarget) performance.mark('ndm-tile:forget:'+sampledElements.has(element));");
  const flush = 'const repaintViewport = viewportRequested;';
  insert(flush,flush+"\n      if (revealTarget) performance.mark('ndm-tile:flush:'+repaintViewport+':onlyUnpainted='+onlyUnpainted+':empty='+scrollCollectionEmpty);");
  return source;
}

export function matchFilmstrip(events,arm) {
  const shots = events.filter(e=>e.name==='Screenshot' && e.args?.snapshot && e.args.source_id!==undefined && e.ts>=arm.ts).sort((a,b)=>a.ts-b.ts);
  assert.ok(shots.length,'No modern Chromium filmstrip samples');
  const compositor = events.filter(e=>e.pid===arm.pid && e.cat?.includes('cc') && e.id2?.local);
  const pipelines = compositor.filter(e=>e.name==='PipelineReporter' && e.ph==='b');
  return shots.map(e=>{
    const matched = pipelines.filter(p=>p.args.frame_reporter?.frame_sequence===e.args.frame_sequence &&
      p.args.frame_reporter.frame_source===e.args.source_id && p.args.frame_reporter.state?.startsWith('STATE_PRESENTED'));
    let presentedMs = null;
    if (matched.length===1) {
      const p = matched[0];
      const track = compositor.filter(s=>s.id2.local===p.id2.local && s.tid===p.tid && s.ts>=p.ts);
      const end = Math.min(...track.filter(s=>s.name==='PipelineReporter' && s.ph==='e' && s.ts>p.ts).map(s=>s.ts));
      const feedback = track.filter(s=>s.name==='SwapEndToPresentationCompositorFrame' && s.ph==='e' && s.ts>p.ts && s.ts<=end);
      if (Number.isFinite(end) && feedback.length===1 && !track.some(s=>s.name==='PipelineReporter' && s.ph==='b' && s.ts>p.ts && s.ts<end)) {
        presentedMs = (feedback[0].ts-arm.ts)/1000;
      }
    }
    return {snapshot:e.args.snapshot,captureMs:(e.ts-arm.ts)/1000,presentedMs,source:e.args.source_id,sequence:e.args.frame_sequence};
  });
}

export async function recordReveal({events,page,row,directory,sample}) {
  const arm = events.find(e=>e.name==='wheel-arm');
  const target = sample?.target ?? await page.evaluate('wheelProbe.target');
  const marks = events.filter(e=>e.pid===arm.pid && e.tid===arm.tid && e.args?.data?.navigationId===arm.args.data.navigationId &&
    (e.name.startsWith('ndm-tile:') || /^ndm-(full|idle)-(start|end)$/.test(e.name)))
    .map(e=>({name:e.name,ms:(e.ts-arm.ts)/1000})).sort((a,b)=>a.ms-b.ms);
  await mkdir(directory,{recursive:true});
  const frames = [];
  for (const [i,{snapshot,...frame}] of matchFilmstrip(events,arm).entries()) {
    const file = String(i).padStart(3,'0')+'.jpg';
    await writeFile(path.join(directory,file),Buffer.from(snapshot,'base64'));
    frames.push({file,...frame});
  }
  const final = await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile(path.join(directory,'settled.png'),Buffer.from(final.data,'base64'));
  const input = {target,frames:[...frames,{file:'settled.png'}],
    original:sample?.original ?? row.observed.before[2][0],settled:sample?.settled ?? row.settled[2][0]};
  const script = fileURLToPath(new URL('./reveal-pixels.py',import.meta.url));
  const pixels = JSON.parse(execFileSync('python',[script,directory],{input:JSON.stringify(input),encoding:'utf8'}));
  const settled = pixels.pop();
  const settledTop = target.top - await page.evaluate('scrollY');
  assert.ok(settled.state==='settled' &&
    Math.abs(settled.locatorRows[0]-settledTop*settled.size[1]/target.viewport[1])<=2,'Locator missing at final tile position');
  return {target,marks,frames:pixels,settled};
}
