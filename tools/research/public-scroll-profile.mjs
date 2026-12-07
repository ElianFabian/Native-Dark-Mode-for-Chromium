import assert from 'node:assert/strict';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {launchBrowser,closeBrowser,root,until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity,expectedRendererIdentity,initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {connectTrace,scrollPresentation} from './browser-trace.mjs';
import {rendererPhaseTimes} from './first-wheel-calibration.mjs';
import {installDrainProbe} from './carousel-drain-profile.mjs';
import {attributePublicLayout} from './public-layout-attribution.mjs';
import {installCatalogueSchemeCost} from './catalogue-scheme-cost.mjs';

const sites = {
  booth: {url:'https://booth.pm/ja', landmark:'a[href*="/items/"]', minLandmarks:10},
  amazon: {url:'https://www.amazon.es/?language=es_ES', landmark:'#nav-belt', minLandmarks:1},
  mdn: {url:'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/background-color',
    landmark:'main h2,main h1', minLandmarks:3},
  github: {url:'https://github.com/microsoft/TypeScript',landmark:'main a[href]',minLandmarks:20},
  stackoverflow: {url:'https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster-than-processing-an-unsorted-array',
    landmark:'#mainbar .answer',minLandmarks:3},
  webdev: {url:'https://web.dev/learn/css',landmark:'main a[href]',minLandmarks:10},
  whatwg: {url:'https://html.spec.whatwg.org/multipage/',landmark:'.toc a[href]',minLandmarks:10}
};
const pilot = process.argv.includes('--pilot');
const synchronized = process.argv.includes('--synchronized');
const layoutInvalidations = process.argv.includes('--layout-invalidations');
const layoutStacks = process.argv.includes('--layout-stacks') || layoutInvalidations;
const layoutAttribution = layoutStacks || process.argv.includes('--layout-attribution');
const timingOnly = process.argv.includes('--timing-only');
const idleBatchCandidate = process.argv.includes('--idle-batch-candidate');
const schemeSelector = process.argv.includes('--scheme-selector');
const schemeDiscovery = process.argv.includes('--scheme-discovery');
const stockRepeat = process.argv.includes('--stock-repeat');
const reverse = process.argv.includes('--reverse');
const schemeStudy = schemeSelector || schemeDiscovery;
const compareTail = idleBatchCandidate || schemeSelector;
assert.ok(!schemeStudy || !idleBatchCandidate,'Compare one candidate at a time');
assert.ok(!schemeSelector || synchronized,'Synchronize the first gesture for the root selector comparison');
assert.ok(!stockRepeat || schemeSelector,'Use stock repeats with the selector comparison');
assert.ok(!layoutAttribution || synchronized,'Use synchronized input for public layout attribution');
assert.ok(!timingOnly || layoutAttribution,'Omit paint probes only for an attribution control');
assert.ok(!idleBatchCandidate || layoutAttribution,'Compare idle batches with layout attribution enabled');
const pairLimit = Number(process.argv.find(arg=>arg.startsWith('--pairs='))?.split('=')[1] ?? 4);
assert.ok(Number.isInteger(pairLimit) && pairLimit>=1 && pairLimit<=4);
const restrict = process.argv.find(arg=>arg.startsWith('--sites='))?.split('=')[1];
const chosen = (restrict ?? 'booth,amazon').split(',');
assert.ok(chosen.every(key=>Object.hasOwn(sites,key)) && new Set(chosen).size===chosen.length);
const wheelDistance = 560;
const expected = await expectedRendererIdentity();
const report = {start:await sourceHashes(),pilot,synchronized,layoutAttribution,layoutStacks,layoutInvalidations,
  timingOnly,idleBatchCandidate,schemeSelector,schemeDiscovery,stockRepeat,reverse,pairLimit,sites:chosen,visits:[]};
const directory = path.join(root,'research-artifacts','diagnostics','public-scroll-'+Date.now());
await mkdir(directory,{recursive:true});
const extensions = new Map([['themed',{directory:path.join(root,'extension'),expected}]]);
async function prepareExtension(mode) {
  const extensionDirectory = path.join(directory,mode === 'themed' ? 'extension' : 'candidate');
  await cp(path.join(root,'extension'),extensionDirectory,{recursive:true});
  const file = path.join(extensionDirectory,'website-theme.js');
  const init = '  requestPreset();\n})();';
  let source = (await readFile(file,'utf8')).replace(/\r\n/g,'\n');
  if (mode === 'candidate' && idleBatchCandidate) {
    const stockBatch = "const batchLimit = preset === 'chromium' ? 16 : 4;";
    assert.equal(source.split(stockBatch).length,2,'Expected one stock idle batch limit');
    source = source.replace(stockBatch,"const batchLimit = preset === 'chromium' ? 32 : 4;");
  }
  if (schemeStudy) source = installCatalogueSchemeCost(source,mode==='candidate'?'selector':'stock');
  if (compareTail) {
    assert.equal(source.split(init).length,2);
    source = source.replace(init,`  globalThis.publicRendererBusy = () => Boolean(elements || pending.size ||
    idleBatch !== undefined || chromiumRefreshTimer !== undefined || deferredRefreshTimer !== undefined ||
    horizontalScrollTimer !== undefined || dirtySurfaces.size || scrollingSurfaces.size || statePaintQueued ||
    viewportFrame !== undefined || hoverFrame !== undefined || foregroundPaintFrame !== undefined);
  ${init.trimStart()}`);
  }
  const instrumented = layoutAttribution ? installDrainProbe(source,init,{targets:false}) : source;
  await writeFile(file,instrumented);
  const identity = structuredClone(expected);
  identity.initialized.renderer = initializerFingerprint(instrumented,'nativeDarkModeWebsiteTheme');
  extensions.set(mode,{directory:extensionDirectory,expected:identity});
}
if (layoutAttribution || schemeStudy) await prepareExtension('themed');
if (compareTail && !stockRepeat) await prepareExtension('candidate');

async function browserWork(page) {
  const {metrics} = await page.send('Performance.getMetrics');
  const names = ['TaskDuration','RecalcStyleDuration','LayoutDuration','RecalcStyleCount','LayoutCount'];
  return Object.fromEntries(names.map(name=>{
    const metric = metrics.find(entry=>entry.name===name);
    assert.ok(metric,'Missing browser metric '+name);
    return [name,metric.value*(name.endsWith('Duration')?1000:1)];
  }));
}

function installScrollProbe(landmark,distance,synchronized,profileLayout,timingOnly,schemeStudy) {
  function pageFacts() {
    const navigation = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    return {
      fcp,ageSinceFcp:fcp===null?null:performance.now()-fcp,
      ttfb:navigation?.responseStart ?? null,
      responseStatus:navigation?.responseStatus ?? null,
      nodes:document.getElementsByTagName('*').length,
      height:document.documentElement.scrollHeight,
      landmarks:document.querySelectorAll(landmark).length,
      viewport:[innerWidth,innerHeight],
      readyState:document.readyState,scroll:scrollY,
      themed:getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes',
      ...(schemeStudy ? {scheme:getComputedStyle(document.documentElement).colorScheme} : {})
    };
  }
  function paint(element) {
    if (profileLayout) performance.mark('public-probe-begin:paint');
    const own = getComputedStyle(element);
    let node = element, background = own.backgroundColor;
    for (let depth=0;depth<8 && node.parentElement && background==='rgba(0, 0, 0, 0)';depth++) {
      node = node.parentElement;
      background = getComputedStyle(node).backgroundColor;
    }
    const result = [own.color,own.webkitTextFillColor,own.backgroundColor,background];
    if (profileLayout) performance.mark('public-probe-end:paint');
    return result;
  }
  let samples, firstScroll, start, entryStrip;
  const locationOf = (box)=>[Math.round(box.left),Math.round(box.top+scrollY),Math.round(box.width),Math.round(box.height)];
  return {
    facts:pageFacts,
    arm() {
      const state = pageFacts();
      start = scrollY;
      samples = [];
      entryStrip = null;
      for (const selector of timingOnly ? [] :
        ['h2,h3,h4,p,li,pre,td,dt,dd,figcaption,a,span','main section,main figure,main div']) {
        for (const element of document.querySelectorAll(selector)) {
          if (element.firstChild?.nodeType!==Node.TEXT_NODE && !element.childElementCount) continue;
          const box = element.getBoundingClientRect();
          if (box.top<innerHeight+8 || box.top>innerHeight+distance-30 || box.width<24 || box.height<10 ||
              box.right<innerWidth*.15 || box.left>innerWidth*.85) continue;
          if (samples.some(sample=>sample.element.contains(element) || element.contains(sample.element))) continue;
          samples.push({element,tag:element.localName,top:Math.round(box.top),width:Math.round(box.width),first:null,
            location:schemeStudy ? locationOf(box) : undefined});
          if (samples.length===4) break;
        }
        if (samples.length) break;
      }
      addEventListener('scroll',()=>{firstScroll=performance.mark('public-wheel-observed').startTime;},
        {once:true,passive:true});
      const mark = performance.mark('public-wheel-arm');
      function observeReveal() {
        if (!samples) return;
        if (profileLayout) performance.mark('public-probe-begin:frame');
        for (const sample of samples) {
          if (sample.first || !sample.element.isConnected) continue;
          const box = sample.element.getBoundingClientRect();
          if (box.top>=innerHeight-2 || box.bottom<=0) continue;
          const x = Math.max(0,Math.min(innerWidth-1,(box.left+box.right)/2));
          const y = Math.max(0,Math.min(innerHeight-1,(box.top+box.bottom)/2));
          if (!sample.element.contains(document.elementFromPoint(x,y))) continue;
          sample.first = paint(sample.element);
        }
        if (synchronized && !entryStrip && scrollY-start>=48) {
          for (const x of [.5,.62,.38]) {
            const element = document.elementFromPoint(innerWidth*x,innerHeight-8);
            if (!element?.closest('main') || element.closest('nav,footer,aside')) continue;
            const style = getComputedStyle(element);
            if (style.position==='fixed' || style.position==='sticky') continue;
            entryStrip = {element,tag:element.localName,first:paint(element),
              location:schemeStudy ? locationOf(element.getBoundingClientRect()) : undefined};
            break;
          }
        }
        if (profileLayout) performance.mark('public-probe-end:frame');
        requestAnimationFrame(observeReveal);
      }
      if (!timingOnly) requestAnimationFrame(observeReveal);
      return {...state,armSinceFcpMs:mark.startTime-state.fcp,
        band:samples.map(({tag,top,width})=>({tag,top,width}))};
    },
    done() {
      return firstScroll!==undefined && Math.abs(scrollY-start-distance)<=(synchronized?48:2);
    },
    finish() {
      const paintSamples = samples.map(({element,tag,first,location})=>({
        tag,kind:'entering-element',first,location,settled:element.isConnected?paint(element):null
      }));
      if (entryStrip) paintSamples.push({tag:entryStrip.tag,kind:'entering-strip',first:entryStrip.first,
        location:entryStrip.location,settled:entryStrip.element.isConnected?paint(entryStrip.element):null});
      samples = null;
      return {time:performance.mark('public-wheel-end').startTime,paintSamples,
        finalScroll:scrollY,observer:firstScroll};
    }
  };
}

async function visit(site,mode,pair) {
  const {url,landmark,minLandmarks} = sites[site];
  const row = {site,mode,pair,status:'running'};
  report.visits.push(row);
  let browser,page,trace;
  const themed = mode !== 'clean';
  const extension = extensions.get(mode==='stock-repeat'?'themed':mode);
  async function schemeFacts() {
    const [{result}] = await browser.inRendererWorld(page,function () {return catalogueSchemeFacts();});
    assert.ok(typeof result?.authoredRootScheme==='string','Missing authored root scheme');
    return result;
  }
  async function verifyRenderer() {
    const identity = compareRendererIdentity(extension.expected,await browser.rendererIdentity(page));
    assert.equal(identity.status,'match');
    assert.equal(identity.observed.preset,'chromium');
    row.identity = identity.status;
  }
  try {
    browser = await launchBrowser(undefined,{extensionDirectory:extension?.directory ?? null});
    row.browser = browser.version.product;
    if (themed) await browser.rule(url,'chromium');
    page = await browser.open('about:blank');
    await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
    await page.send('Page.bringToFront');
    await page.send('Page.enable');
    await page.send('Page.addScriptToEvaluateOnNewDocument',{
      source:'if(window===top)window.publicScroll=('+installScrollProbe.toString()+')('+
        JSON.stringify(landmark)+','+wheelDistance+','+synchronized+','+layoutAttribution+','+timingOnly+','+schemeStudy+')'
    });
    const navigation = await page.send('Page.navigate',{url});
    assert.ok(!navigation.errorText,navigation.errorText);
    await until(async()=>{
      const snapshot = await page.evaluate('window.publicScroll?.facts()').catch(()=>undefined);
      if (!snapshot) return false;
      row.readiness = snapshot;
      if (snapshot.responseStatus>=400) throw Error('Public navigation returned HTTP '+snapshot.responseStatus);
      return snapshot.fcp && snapshot.height>=1000+wheelDistance+24 && snapshot.landmarks>=minLandmarks &&
        snapshot.scroll===0 && snapshot.themed===themed && (!synchronized || snapshot.ageSinceFcp>=800);
    },'normal public page with expected theme and scrollable viewport',10000);
    const verifiedUrl = await page.evaluate('location.origin+location.pathname');
    const expectedUrl = new URL(url);
    assert.equal(verifiedUrl,expectedUrl.origin+expectedUrl.pathname,'Public route redirected');
    if (schemeStudy && themed) row.schemeBefore = await schemeFacts();
    if (schemeDiscovery) {
      if (themed) await verifyRenderer();
      row.status = 'complete';
      console.log(JSON.stringify({site,mode,scheme:row.readiness.scheme,authored:row.schemeBefore}));
      return row.status;
    }
    trace = await connectTrace(browser,'benchmark,input,latencyInfo,cc,blink.user_timing,devtools.timeline,toplevel'+
      (layoutStacks?',disabled-by-default-devtools.timeline.stack':'')+
      (layoutInvalidations?',disabled-by-default-devtools.timeline.invalidationTracking':''));
    await trace.start();
    if (layoutAttribution && themed)
      await browser.inRendererWorld(page,function () {settledStartDrainProbe();});
    if (compareTail) await page.send('Performance.enable');
    row.atArm = await page.evaluate('publicScroll.arm()');
    const workAtArm = compareTail ? await browserWork(page) : undefined;
    await page.send('Input.synthesizeScrollGesture',{x:720,y:510,yDistance:-wheelDistance,speed:1450,gestureSourceType:'mouse',preventFling:true});
    await until(()=>page.evaluate('publicScroll.done()'),'fixed wheel route',2500);
    const end = await page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(publicScroll.finish()))))');
    row.paint = end.paintSamples;
    row.finalScroll = end.finalScroll;
    const tailDeadline = compareTail ? performance.now()+3000 : undefined;
    const capture = layoutAttribution && themed ?
      (await browser.inRendererWorld(page,function () {return settledFinishDrainProbe();}))[0].result : undefined;
    const events = await trace.stop();
    if (compareTail) {
      // Keep high-volume input tracing within the gesture. Use cumulative
      // counters for a common tail on live pages that may never stay quiet.
      const readBusy = async()=>{
        const [{result:busy}] = await browser.inRendererWorld(page,function () {return publicRendererBusy();});
        assert.equal(typeof busy,'boolean','Renderer queue probe did not return its state');
        return busy;
      };
      await until(()=>performance.now()>=tailDeadline,'bounded post-gesture measurement');
      const tail = await browserWork(page);
      row.tailWork = Object.fromEntries(Object.keys(tail).map(name=>[name,tail[name]-workAtArm[name]]));
      row.tailLateMs = performance.now()-tailDeadline;
      if (themed) row.busyAtTail = await readBusy();
    }
    const arm = events.find(event=>event.name==='public-wheel-arm');
    const moved = events.find(event=>event.name==='public-wheel-observed');
    assert.ok(arm && moved && moved.ts>=arm.ts);
    const dispatch = events.find(event=>event.ts>=arm.ts &&
      event.name==='SyntheticGestureTarget::DispatchInputEventToPlatform' && event.args?.type==='MouseWheel');
    row.scroll = {...scrollPresentation(events,arm),observerMs:(moved.ts-arm.ts)/1000,
      dispatchToObserverMs:(moved.ts-dispatch.ts)/1000};
    row.work = rendererPhaseTimes(events,end.time,[
      ['throughArm','public-wheel-arm'],['interaction','public-wheel-end']
    ]).interaction;
    if (layoutAttribution) {
      const last = events.find(event=>event.name==='public-wheel-end');
      row.layout = attributePublicLayout(events, dispatch, moved, last, capture);
      if (themed) assert.ok(capture.passes.length,'No extension passages were measured');
    }
    if (schemeStudy && themed) row.schemeAfter = await schemeFacts();
    if (themed) await verifyRenderer();
    row.status = 'complete';
    console.log(JSON.stringify({site,mode,pair,scroll:row.scroll,reveals:row.paint.filter(sample=>sample.first).length}));
  } catch (error) {
    row.status = 'incomplete';
    row.error = error.message.slice(0,200);
    if (page) row.failedScroll = await page.evaluate('scrollY').catch(()=>undefined);
    console.log(JSON.stringify({site,mode,pair,error:row.error,readiness:row.readiness}));
  } finally {
    trace?.close();
    try { await page?.close(); }
    finally { if (browser) row.cleanup = await closeBrowser(browser); }
  }
  return row.status;
}

function summarize() {
  const pairs = [];
  const baseMode = compareTail ? 'themed' : 'clean';
  const comparisonMode = stockRepeat ? 'stock-repeat' : compareTail ? 'candidate' : 'themed';
  for (const base of report.visits.filter(row=>row.mode===baseMode && row.status==='complete')) {
    const comparison = report.visits.find(row=>row.site===base.site && row.pair===base.pair &&
      row.mode===comparisonMode && row.status==='complete');
    if (!comparison) continue;
    const shapeChange = key=>Math.abs(comparison.atArm[key]-base.atArm[key])/Math.max(comparison.atArm[key],base.atArm[key]);
    const armGap = Math.abs(comparison.atArm.armSinceFcpMs-base.atArm.armSinceFcpMs);
    const scrollGap = Math.abs(comparison.finalScroll-base.finalScroll);
    const matched = shapeChange('nodes')<=.18 && shapeChange('height')<=.20 && shapeChange('landmarks')<=.25 &&
      armGap<=150 && scrollGap<=24;
    const summary = {site:base.site,pair:base.pair,matched,armGap,scrollGap,shape:{
      nodes:shapeChange('nodes'),height:shapeChange('height'),landmarks:shapeChange('landmarks')
    },delta:Object.fromEntries(['dispatchToPresentationMs','dispatchToObserverMs','maxGapMs','p95GapMs','gapsOver24ms']
      .map(key=>[key,comparison.scroll[key]-base.scroll[key]]))};
    if (schemeSelector) {
      const before = base.schemeBefore.authoredRootScheme;
      summary.scheme = before;
      summary.matched &&= [base.schemeAfter,comparison.schemeBefore,comparison.schemeAfter]
        .every(facts=>facts.authoredRootScheme===before);
      summary.rootExposuresDuringRoute = [base,comparison].map(row=>
        row.schemeAfter.idleRootExposures+row.schemeAfter.localRootExposures-
        row.schemeBefore.idleRootExposures-row.schemeBefore.localRootExposures);
      summary.delta.gestureTaskMs = comparison.work.taskMs-base.work.taskMs;
      summary.delta.throughTailTaskMs = comparison.tailWork.TaskDuration-base.tailWork.TaskDuration;
      const remainingSamples = comparison.paint.filter(sample=>sample.first && sample.settled);
      summary.paint = {compared:0,changed:0,unmatched:0};
      for (const sample of base.paint.filter(sample=>sample.first && sample.settled)) {
        const index = remainingSamples.findIndex(other=>other.tag===sample.tag && other.kind===sample.kind &&
          other.location.every((value,i)=>Math.abs(sample.location[i]-value)<=16));
        if (index<0) {
          summary.paint.unmatched++;
          continue;
        }
        const [other] = remainingSamples.splice(index,1);
        summary.paint.compared++;
        if (JSON.stringify([sample.first,sample.settled])!==JSON.stringify([other.first,other.settled])) summary.paint.changed++;
      }
      summary.paint.unmatched += remainingSamples.length;
    }
    pairs.push(summary);
  }
  return pairs;
}

try {
  for (const site of chosen) {
    if (schemeDiscovery) {
      await visit(site,'clean',0);
      await visit(site,'themed',0);
      continue;
    }
    for (let pair=0;pair<(pilot?1:pairLimit);pair++) {
      const modes = compareTail ? ['themed',stockRepeat?'stock-repeat':'candidate'] : ['clean','themed'];
      const order = (pair%2===0)!==reverse ? modes : modes.toReversed();
      if (idleBatchCandidate && pair===0) await visit(site,'clean',pair);
      const statuses = [];
      for (const mode of order) statuses.push(await visit(site,mode,pair));
      if (statuses.every(status=>status==='incomplete')) break;
    }
  }
  report.pairs = schemeDiscovery ? [] : summarize();
  report.status = report.visits.every(row=>row.status==='complete')?'complete':'partial';
} finally {
  report.end = await sourceHashes();
  await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
  console.log(directory);
  assert.deepEqual(report.start,report.end);
}
