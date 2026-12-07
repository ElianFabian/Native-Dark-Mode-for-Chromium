// Measure whether adjacent pre-paint observer deliveries actually share a checkpoint.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {closeBrowser, launchBrowser, root, until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity, expectedRendererIdentity, initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {startServer} from '../../scripts/dev/diagnostics/server.mjs';
import {connectTrace} from './browser-trace.mjs';
import {recordReveal} from './reveal-trace.mjs';
import {tagRefreshRequests} from './full-refresh-trace.mjs';

const live = process.argv.includes('--live');
const pilot = process.argv.includes('--pilot');
const pixels = process.argv.includes('--pixels');
const reverse = process.argv.includes('--reverse');
const headScriptControl = process.argv.includes('--head-script-control');
const sheetVisibility = process.argv.includes('--sheet-visibility');
assert.ok(!live || !pilot && !pixels, 'Live visits only retain aggregate trace results');
assert.ok(!headScriptControl || !live && !pixels, 'Head script controls use the fixed catalogue');
const categories = 'blink.user_timing,v8.execute';
const filmstripCategories = categories+',benchmark,cc,devtools.timeline,disabled-by-default-devtools.screenshot';
const dependentTileRule = ':root:has(> head > script[data-refresh-input]) .tile { background: #adbb92; }';
const viewport = {width:1440,height:1000,deviceScaleFactor:1,mobile:false};
const directory = path.join(root,'research-artifacts/diagnostics/refresh-coalescing-'+Date.now());
await mkdir(directory,{recursive:true});
const extensionDirectory = path.join(directory,'extension');
await cp(path.join(root,'extension'),extensionDirectory,{recursive:true});
const file = path.join(extensionDirectory,'website-theme.js');
const source = (await readFile(file,'utf8')).replaceAll('\r\n','\n');

function inspectSheetVisibility(documentRoot,shadowRoots,ownedSheets) {
  const start = performance.now();
  const facts = {readable:0,opaque:0,opaqueMatchingMedia:0,otherFailure:0,limited:false,ms:0};
  const seen = new Set(ownedSheets);
  let roots = 0;
  for (const root of [documentRoot,...shadowRoots]) {
    if (root.host && !root.host.isConnected) continue;
    if (++roots>64) { facts.limited = true; break; }
    for (const sheet of [...root.styleSheets,...root.adoptedStyleSheets]) {
      if (seen.has(sheet) || sheet.disabled) continue;
      if (seen.size>=130) { facts.limited = true; break; }
      seen.add(sheet);
      try {
        if (sheet.cssRules) facts.readable++;
        else facts.otherFailure++;
      } catch (error) {
        if (error.name==='SecurityError') {
          facts.opaque++;
          const media = sheet.media.mediaText;
          if (!media || matchMedia(media).matches) facts.opaqueMatchingMedia++;
        } else facts.otherFailure++;
      }
    }
    if (facts.limited) break;
  }
  facts.ms = performance.now()-start;
  return facts;
}

function trackRefreshCauses() {
  let immediate = {}, deferred = {}, active;
  function count(map,cause) { map[cause] = (map[cause] ?? 0)+1; }
  return {
    request(later,cause) {
      if (later) count(deferred,cause);
      else {
        // A fired timer promotes its deferred events into the same pass. An
        // immediate event can also consume them before the timer fires.
        if (cause!=='deferredTimer' || !Object.keys(deferred).length) count(immediate,cause);
        for (const [name,n] of Object.entries(deferred)) immediate[name] = (immediate[name] ?? 0)+n;
        deferred = {};
      }
    },
    reset() { immediate = {}; deferred = {}; },
    begin(skipped) {
      active = {start:performance.now(),skipped,causes:immediate,changedPaintRules:0};
      immediate = {};
    },
    changed() { if (active) active.changedPaintRules++; },
    finish(skipped) {
      const result = {...active,skipped:skipped-active.skipped};
      active = undefined;
      return result;
    }
  };
}

function instrument(source, compare) {
  source = tagRefreshRequests(source,'refreshCauseProbe');
  if (headScriptControl) {
    const script = "refreshChromium(scriptOnly,scriptOnly ? 'headScript' : target?.closest('style') ? 'stylesheetText' : 'headStructure');";
    assert.equal(source.split(script).length,2);
    source = source.replace(script,"if (!scriptOnly || !omitHeadScriptRefresh) "+script);
  }
  const initial = '  requestPreset();\n})();';
  assert.equal(source.split(initial).length,2);
  source = source.replace(initial,'  const refreshCauseProbe = ('+trackRefreshCauses.toString()+')();\n'+initial);
  if (sheetVisibility) source = source.replace(initial,'  const auditSheetVisibility = '+inspectSheetVisibility.toString()+';\n'+initial);
  const reset = "window.removeEventListener('resize', refreshChromium);";
  assert.equal(source.split(reset).length,2);
  source = source.replace(reset,reset+'\n      refreshCauseProbe.reset();');
  const key = 'if (elementColorRules.get(element)?.key === key) continue;';
  assert.equal(source.split(key).length,2);
  source = source.replace(key,key+'\n      if (paint || elementColorRules.has(element)) refreshCauseProbe.changed();');
  const full = 'const visible = paintVisibleSurfaces(false, false);';
  assert.equal(source.split(full).length,2);
  let result = source.replace(full,[
    'refreshCauseProbe.begin(fullSkipped);',
    full,
    'const passFinished = performance.now();',
    'const causeFacts = refreshCauseProbe.finish(fullSkipped);',
    ...(sheetVisibility ? [
      "if (Object.keys(causeFacts.causes).length===1 && causeFacts.causes.headScript) {",
      '  causeFacts.sheetVisibility = auditSheetVisibility(document,shadowRoots,[sheet,transitionSheet]);',
      '}'
    ] : []),
    "performance.mark('ndm-coalesce-full',{startTime:passFinished,detail:{...causeFacts,frame:frameTime!==undefined,targets:visible?.size ?? 0}});"
  ].join('\n          '));
  if (!compare) return result;
  const start = result.indexOf('  function paintStateBeforeFrame()');
  const end = result.indexOf('  let deferredRefresh = false;',start);
  assert.ok(start>0 && end>start);
  const current = result.slice(start,end);
  assert.equal(current.split('queueMicrotask(() => {').length,2);
  assert.equal(current.split('      flushViewport();\n    });').length,2);
  const candidate = current.replace('queueMicrotask(() => {','const flushState = () => {')
    .replace('      flushViewport();\n    });',[
      '      flushViewport();',
      '    };',
      '    if (viewportNeedsResample && refreshCoalescingTrailing) {',
      '      queueMicrotask(() => queueMicrotask(flushState));',
      '    } else queueMicrotask(flushState);'
    ].join('\n'));
  result = result.slice(0,start)+candidate+result.slice(end);
  const init = '  requestPreset();\n})();';
  assert.equal(result.split(init).length,2);
  return result.replace(init,[
    "  const refreshCoalescingTrailing = new URLSearchParams(location.search).has('trailing');",
    ...(headScriptControl ? ["  const omitHeadScriptRefresh = new URLSearchParams(location.search).has('omit-head-script');"] : []),
    '  globalThis.refreshCoalescingDrained = () => !elements && !pending.size && idleBatch===undefined &&',
    '    viewportFrame===undefined && chromiumRefreshTimer===undefined && deferredRefreshTimer===undefined;',
    init
  ].join('\n'));
}

const renderer = instrument(source,!live);
new Function(renderer);
await writeFile(file,renderer);
const expected = await expectedRendererIdentity();
expected.initialized.renderer = initializerFingerprint(renderer,'nativeDarkModeWebsiteTheme');
const probeHash = async () => {
  const hash = createHash('sha256');
  for (const file of ['./refresh-coalescing.mjs','./browser-trace.mjs','./reveal-trace.mjs','./reveal-pixels.py','./full-refresh-trace.mjs']) {
    hash.update(await readFile(new URL(file,import.meta.url)));
  }
  return hash.digest('hex');
};

const report = {live,pilot,pixels,reverse,headScriptControl,sheetVisibility,status:'running',source:await sourceHashes(),probe:await probeHash(),trials:[]};
let server, opaqueServer;
try {
  if (live) await measureLive();
  else {
    server = await startServer();
    if (sheetVisibility && headScriptControl) {
      opaqueServer = createServer((request,response)=>{
        response.writeHead(200,{'Content-Type':'text/css'}).end('#refresh-control{border-radius:7px}'+dependentTileRule);
      });
      await new Promise((resolve,reject)=>opaqueServer.once('error',reject).listen(0,'127.0.0.1',resolve));
    }
    await measureLocal();
  }
  report.status = report.trials.some(row=>row.error) ? 'partial' : 'complete';
} catch (error) {
  report.status = 'incomplete';
  report.error = error.message;
  throw error;
} finally {
  try {
    if (opaqueServer?.listening) await new Promise(resolve=>opaqueServer.close(resolve));
    await server?.close();
  }
  finally {
    report.end = await sourceHashes();
    await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
    console.log(directory);
    assert.deepEqual(report.end,report.source);
    assert.equal(await probeHash(),report.probe);
  }
}

async function prepare(browser,url,traceCategories) {
  report.browser = browser.version.product;
  await browser.rule(url,'chromium');
  const page = await browser.open('about:blank');
  await page.send('Emulation.setDeviceMetricsOverride',viewport);
  await page.send('Page.bringToFront');
  await page.send('Page.enable');
  await page.send('Performance.enable');
  return {page,recorder:await connectTrace(browser,traceCategories,pixels ? page : undefined)};
}

async function verifyIdentity(browser,page) {
  const identity = compareRendererIdentity(expected,await browser.rendererIdentity(page));
  assert.equal(identity.status,'match');
  assert.equal(identity.observed.preset,'chromium');
  return identity.status;
}

function summarize(events,anchorName,windowMs) {
  const anchor = events.find(e=>e.name===anchorName && e.args?.data?.navigationId);
  assert.ok(anchor,'Missing top-document trace anchor');
  const top = events.filter(e=>e.pid===anchor.pid && e.tid===anchor.tid).sort((a,b)=>a.ts-b.ts);
  const origin = anchor.ts-windowMs*1000;
  const cutoff = windowMs ? anchor.ts : Infinity;
  // The trace checkpoint is stricter than sharing a task, animation frame or
  // display interval. Only pre-paint callbacks in that same microtask drain
  // could be combined by the candidate without crossing a checkpoint.
  const checkpoints = [];
  const open = [];
  for (const event of top) {
    if (event.name!=='RunMicrotasks') continue;
    if (event.ph==='X' && event.dur>0) checkpoints.push([event.ts,event.ts+event.dur]);
    if (event.ph==='B') open.push(event.ts);
    if (event.ph==='E' && open.length) checkpoints.push([open.pop(),event.ts]);
  }
  const eligible = checkpoints.filter(([start,end])=>end>=origin && start<=cutoff);
  const passes = top.filter(e=>e.name==='ndm-coalesce-full' && e.ts>=origin && e.ts<=cutoff &&
    e.args?.data?.navigationId===anchor.args.data.navigationId).sort((a,b)=>a.ts-b.ts).map(e=>{
    const data = e.args.data;
    const detail = typeof data.detail==='string' ? JSON.parse(data.detail) : data.detail;
    const finish = (e.ts-origin)/1000;
    const ms = data.startTime-detail.start;
    const checkpoint = eligible.findIndex(([start,end])=>start<=e.ts && end>=e.ts);
    return {beginMs:finish-ms,endMs:finish,ms,route:detail.frame?'animationFrame':'microtask',
      targets:detail.targets,skipped:detail.skipped,changedPaintRules:detail.changedPaintRules,causes:detail.causes,
      ...(detail.sheetVisibility ? {sheetVisibility:detail.sheetVisibility} : {}),
      checkpoint:checkpoint<0 ? null : checkpoint};
  });
  const groups = new Map();
  for (const pass of passes) {
    if (pass.route!=='microtask' || pass.checkpoint===null) continue;
    const group = groups.get(pass.checkpoint) ?? [];
    group.push(pass);
    groups.set(pass.checkpoint,group);
  }
  const repeats = [...groups.values()].filter(group=>group.length>1).flatMap(group=>group.slice(0,-1));
  return {checkpointCount:eligible.length,passes,repeatedMicrotaskPasses:repeats.length,
    repeatedMicrotaskMs:repeats.reduce((total,pass)=>total+pass.ms,0)};
}

async function measureLive() {
  const url = 'https://www.amazon.es/?language=es_ES';
  for (let i=0;i<6;i++) {
    let browser, recorder;
    const row = {visit:i+1};
    report.trials.push(row);
    try {
      browser = await launchBrowser(undefined,{extensionDirectory});
      const prepared = await prepare(browser,url,categories);
      const {page} = prepared;
      recorder = prepared.recorder;
      await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
        if (window===top) setTimeout(() => {
          if (location.hostname==='www.amazon.es' && document.querySelector('#nav-belt') &&
              getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes') {
            performance.mark('ndm-coalesce-cutoff',{startTime:5000});
            window.ndmCoalescingReady = document.documentElement.scrollHeight>=1480;
          }
        },Math.max(0,5000-performance.now()));
      `});
      await recorder.start();
      await page.send('Page.navigate',{url});
      await until(()=>page.evaluate('window.ndmCoalescingReady === true').catch(()=>false),'themed storefront at cutoff',12000);
      row.identity = await verifyIdentity(browser,page);
      Object.assign(row,summarize(await recorder.stop(),'ndm-coalesce-cutoff',5000));
      assert.ok(row.checkpointCount>0 && row.passes.length>0,'No startup refresh/checkpoint evidence');
    } catch (error) {
      row.error = error.message.slice(0,180);
    } finally {
      recorder?.close();
      row.cleanup = await closeBrowser(browser);
    }
    console.log(JSON.stringify({visit:row.visit,passes:row.passes?.length,repeats:row.repeatedMicrotaskPasses,error:row.error}));
  }
  assert.ok(report.trials.some(row=>!row.error),'No usable anonymous storefront trace');
}

function installFixture(dependencyRule) {
  const style = document.createElement('style');
  style.textContent = `
    #refresh-notice, #refresh-locator { position:fixed; top:44px; height:48px; z-index:100; visibility:hidden; }
    #refresh-notice { left:32px; width:180px; background:rgb(238, 220, 170); color:#352b22; }
    #refresh-locator { left:4px; width:20px; }
    #refresh-control { position:fixed; right:20px; top:44px; width:120px; height:48px; background:white; color:#252f3d; }
    :root.refresh-first .tile { background:#97b8ce; }
    :root.refresh-final .tile { background:#adbb92; }
    :root.refresh-final :is(#refresh-notice,#refresh-locator) { visibility:visible; }
    :root.refresh-final #refresh-notice { background:rgb(246, 216, 172); }
    ${dependencyRule}
  `;
  document.head.append(style);
  document.body.insertAdjacentHTML('beforeend',`
    <aside id="refresh-notice" aria-label="New notice"></aside><canvas id="refresh-locator" width="20" height="48"></canvas>
    <aside id="refresh-control">Independent</aside>
  `);
  const canvas = document.querySelector('#refresh-locator');
  const ctx = canvas.getContext('2d');
  ctx.fillStyle='#ff00ff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  const notice = document.querySelector('#refresh-notice');
  const control = document.querySelector('#refresh-control');
  const tile = document.querySelector('.tile');
  const paint = element => {
    const style = getComputedStyle(element), box = element.getBoundingClientRect();
    return [style.backgroundColor,style.color,style.visibility,box.x,box.y,box.width,box.height];
  };
  const facts = () => ({notice:paint(notice),control:paint(control),tile:paint(tile)});
  window.refreshExperiment = {facts, async run() {
    return new Promise(resolve=>requestAnimationFrame(()=>{
      document.documentElement.classList.add('refresh-first');
      queueMicrotask(()=>{
        document.documentElement.classList.replace('refresh-first','refresh-final');
        performance.mark('fixture-final-state');
      });
      requestAnimationFrame(()=>resolve(facts()));
    }));
  }};
  return facts();
}

async function exerciseHeadScript(page,recorder,drained,mode,dependent,before) {
  await recorder.start();
  await page.evaluate(`(() => {
    performance.mark('wheel-arm');
    const script = document.createElement('script');
    script.type = 'application/json';
    script.textContent = '{}';
    if (${dependent}) script.dataset.refreshInput = '';
    document.head.append(script);
  })()`);
  // Observer delivery must finish before a zero-work result can be accepted.
  await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  await until(drained,'script refresh queues drained');
  const after = await page.evaluate('refreshExperiment.facts()');
  const evidence = summarize(await recorder.stop(),'wheel-arm',0);
  const row = {mode,dependent,before,after,...evidence};
  report.trials.push(row);
  const stock = mode==='stock';
  assert.equal(row.passes.length,stock ? 1 : 0);
  if (stock) {
    assert.deepEqual(row.passes[0].causes,{headScript:1});
    assert.equal(row.passes[0].changedPaintRules>0,dependent);
  }
  assert.equal(before.tile[0]!==after.tile[0],stock && dependent);
  assert.deepEqual(after.tile.slice(2),before.tile.slice(2));
  assert.deepEqual(after.control,before.control);
  console.log(JSON.stringify({mode,dependent,before:before.tile[0],after:after.tile[0],passes:evidence.passes.length}));
  return row;
}

async function measureLocal() {
  const scriptPair = ['stock','omit-head-script'];
  const phases = headScriptControl ? [...scriptPair,...scriptPair,...(sheetVisibility ? scriptPair : [])] :
    pilot ? ['stock','trailing'] : Array.from({length:4},(_,i)=>
    (i%2===Number(reverse)?['stock','trailing']:['trailing','stock'])).flat();
  let browser;
  try {
    browser = await launchBrowser(undefined,{extensionDirectory});
    let expectedPaint;
    for (const [index,mode] of phases.entries()) {
      const url = server.base+'/fixtures/diagnostics/dynamic-catalogue.html?cards=300&css=heavy&'+mode;
      const {page,recorder} = await prepare(browser,url,pixels ? filmstripCategories : categories);
      try {
        await page.send('Page.navigate',{url});
        await until(()=>page.evaluate(`document.readyState==='complete' && document.querySelectorAll('.card').length===300 &&
          getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes'`).catch(()=>false),
        'fixed catalogue and theme ready');
        const identity = await verifyIdentity(browser,page);
        const opaque = sheetVisibility && headScriptControl && index>=2;
        const readableRule = headScriptControl && !opaque ? dependentTileRule : '';
        await page.evaluate('('+installFixture.toString()+')('+JSON.stringify(readableRule)+')');
        if (opaque) {
          await page.evaluate(`new Promise((resolve,reject)=>{
            const link=document.createElement('link');
            link.rel='stylesheet';
            link.href='http://127.0.0.1:${opaqueServer.address().port}/control.css';
            link.onload=()=>resolve(true);
            link.onerror=()=>reject(Error('Opaque control stylesheet failed to load'));
            document.head.append(link);
          })`);
          assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#refresh-control')).borderTopLeftRadius"),'7px');
        }
        await until(()=>page.evaluate("refreshExperiment.facts().control[0]!=='rgb(255, 255, 255)'"),'independent control themed');
        const drained = async () => (await browser.inRendererWorld(page,function() {
          return refreshCoalescingDrained();
        }))[0].result;
        // Begin from a fully sampled document, including any startup timer.
        await until(drained,'renderer queues drained');
        const before = await page.evaluate('refreshExperiment.facts()');
        if (headScriptControl) {
          const row = await exerciseHeadScript(page,recorder,drained,mode,index<(sheetVisibility ? 4 : 2),before);
          row.identity = identity;
          row.opaqueFixtureSheet = opaque;
          if (sheetVisibility && mode==='stock') {
            assert.ok(row.passes[0].sheetVisibility.readable>0);
            assert.equal(row.passes[0].sheetVisibility.opaqueMatchingMedia,opaque ? 1 : 0);
          }
          continue;
        }
        await recorder.start();
        const task = async () => (await page.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value;
        const start = await task();
        await page.evaluate("performance.mark('wheel-arm').startTime");
        const first = await page.evaluate('refreshExperiment.run()');
        const firstTaskMs = (await task()-start)*1000;
        await until(drained,'refresh queues drained');
        const settled = await page.evaluate('refreshExperiment.facts()');
        const drainedTaskMs = (await task()-start)*1000;
        const events = await recorder.stop();
        if (pilot) await writeFile(path.join(directory,mode+'-trace.json'),JSON.stringify(events));
        const row = {mode,identity,firstTaskMs,drainedTaskMs,...summarize(events,'wheel-arm',0)};
        report.trials.push(row);
        assert.notEqual(settled.tile[0],before.tile[0],'Expected an actual tile recolor');
        assert.equal(settled.notice[2],'visible');
        assert.notEqual(settled.notice[0],'rgb(246, 216, 172)','Authored notice color leaked through');
        assert.deepEqual(first,settled);
        assert.deepEqual(settled.control,before.control);
        expectedPaint ??= settled;
        assert.deepEqual(settled,expectedPaint);
        if (pixels) {
          const [x,top,width,height] = settled.notice.slice(3);
          const sample = {target:{x,top,width,height,viewport:[viewport.width,viewport.height]},
            original:'rgb(246, 216, 172)',settled:settled.notice[0]};
          const reveal = await recordReveal({events,page,sample,directory:path.join(directory,'trial-'+report.trials.length)});
          row.presentedNotice = reveal.frames.filter(frame=>frame.presentedMs!==null && frame.state!=='unlocated');
          assert.ok(row.presentedNotice.length,'No located notice frames with presentation feedback');
          assert.ok(row.presentedNotice.every(frame=>frame.state==='settled'),'Wrong notice paint in a presented frame');
        }
        console.log(JSON.stringify({mode,passes:row.passes.length,repeats:row.repeatedMicrotaskPasses,firstTaskMs,drainedTaskMs}));
      } finally {
        recorder.close();
        await page.close();
      }
    }
    for (const row of headScriptControl ? [] : report.trials) {
      const expected = row.mode==='stock' ? 2 : 1;
      assert.equal(row.passes.filter(pass=>pass.route==='microtask').length,expected,'Fixture exercised a different number of pre-paint passes');
      assert.equal(row.repeatedMicrotaskPasses,expected-1,'Repeat must be in one Chromium microtask checkpoint');
      assert.equal(row.passes.reduce((total,pass)=>total+(pass.causes.rootState ?? 0),0),2,'Both root state requests must be attributed');
      assert.ok(row.passes.some(pass=>pass.changedPaintRules>0),'Edited fixture must change a paint rule');
    }
  } finally {
    report.cleanup = await closeBrowser(browser);
  }
}
