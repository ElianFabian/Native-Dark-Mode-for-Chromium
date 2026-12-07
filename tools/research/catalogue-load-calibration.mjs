import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {closeBrowser,launchBrowser,root,until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity,expectedRendererIdentity,initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {connectTrace} from './browser-trace.mjs';
import {rendererPhaseTimes} from './first-wheel-calibration.mjs';
import {installCatalogueIdleInspection} from './catalogue-idle-inspection.mjs';
import {installCatalogueSchemeCost} from './catalogue-scheme-cost.mjs';

const pilot = process.argv.includes('--pilot');
const reverse = process.argv.includes('--reverse');
const compareIdleMarkers = process.argv.includes('--idle-markers');
const audit = process.argv.includes('--inspection-audit');
const schemeCost = process.argv.find(arg=>arg.startsWith('--scheme-cost='))?.split('=')[1];
const localScheme = process.argv.includes('--local-scheme');
const schemeSelector = process.argv.includes('--scheme-selector');
const schemeStockRepeat = process.argv.includes('--scheme-stock-repeat');
const schemeInheritance = process.argv.includes('--scheme-inheritance');
assert.ok(schemeCost===undefined || ['normal','explicit'].includes(schemeCost),'Use --scheme-cost=normal or --scheme-cost=explicit');
assert.ok(!schemeCost || !compareIdleMarkers,'Measure one candidate at a time');
assert.ok(!localScheme || schemeCost==='explicit','Compare local exposure with an explicit light root');
assert.ok(!schemeSelector || schemeCost==='explicit','Compare root selector exposure with an explicit light root');
assert.ok(!schemeStockRepeat || schemeCost==='explicit','Calibrate with an explicit light root');
assert.ok([localScheme,schemeSelector,schemeStockRepeat].filter(Boolean).length<=1,'Choose one source scheme comparison');
assert.ok(!schemeInheritance || localScheme || schemeSelector || schemeStockRepeat,'Use the inheritance control with a scheme comparison');
assert.ok(!audit || compareIdleMarkers,'Use the inspection audit with the idle marker comparison');
const compare = Boolean(compareIdleMarkers || schemeCost);
const directory = path.join(root,'research-artifacts','diagnostics','catalogue-load-calibration-'+Date.now());
const extension = path.join(directory,'extension');
const candidateExtension = path.join(directory,'candidate');
const report = {start:await sourceHashes(),pilot,reverse,compareIdleMarkers,audit,schemeCost,localScheme,
  schemeSelector,schemeStockRepeat,schemeInheritance,visits:[]};
await mkdir(directory,{recursive:true});
await cp(path.join(root,'extension'),extension,{recursive:true});
const rendererFile = path.join(extension,'website-theme.js');
const init = '  requestPreset();\n})();';
let renderer = (await readFile(rendererFile,'utf8')).replace(/\r\n/g,'\n');
assert.equal(renderer.split(init).length,2);
renderer = renderer.replace(init,`  globalThis.catalogueLoadBusy = () => Boolean(elements || pending.size ||
    dirtySurfaces.size || scrollingSurfaces.size || statePaintQueued || idleBatch !== undefined ||
    viewportFrame !== undefined || hoverFrame !== undefined || foregroundPaintFrame !== undefined ||
    chromiumRefreshTimer !== undefined || deferredRefreshTimer !== undefined || horizontalScrollTimer !== undefined);
`+init);
const unmodified = renderer;
if (audit) renderer = installCatalogueIdleInspection(renderer,{candidate:false,audit});
if (schemeCost) renderer = installCatalogueSchemeCost(renderer,'stock');
await writeFile(rendererFile,renderer);
const expected = await expectedRendererIdentity();
expected.initialized.renderer = initializerFingerprint(renderer,'nativeDarkModeWebsiteTheme');
const candidateExpected = structuredClone(expected);
if (compare && !schemeStockRepeat) {
  const candidate = schemeCost ? installCatalogueSchemeCost(unmodified,localScheme?'local':schemeSelector?'selector':'omit') :
    installCatalogueIdleInspection(unmodified,{candidate:true,audit});
  await cp(extension,candidateExtension,{recursive:true});
  await writeFile(path.join(candidateExtension,'website-theme.js'),candidate);
  candidateExpected.initialized.renderer = initializerFingerprint(candidate,'nativeDarkModeWebsiteTheme');
}

function installVisibleProbe(themed) {
  const controlSource = 'rgb(255, 255, 255)';
  const tileSource = 'rgb(219, 226, 231)';
  const state = window.catalogueLoad = {visible:null};
  function read(selector) {
    const element = document.querySelector(selector);
    const style = getComputedStyle(element), box = element.getBoundingClientRect();
    return {fill:style.backgroundColor,ink:style.color,width:box.width,height:box.height};
  }
  state.facts = () => [read('#control'),read('.tile')];
  state.finish = () => ({
    checkpoint:performance.mark('catalogue-drained').startTime,
    visible:state.visible,
    final:state.facts(),
    tail:[read('.card:last-child .tile'),read('.card:last-child h2'),read('.card:last-child a')],
    firstContentful:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
    domComplete:performance.getEntriesByType('navigation')[0]?.domComplete,
    readyState:document.readyState, scroll:[scrollX,scrollY],
    cards:document.querySelectorAll('.card').length
  });
  function frame() {
    if (window.wheelProbe && performance.getEntriesByName('first-contentful-paint').length) {
      const facts = state.facts();
      const ready = themed ? facts[0].fill!==controlSource && facts[1].fill!==tileSource :
        facts[0].fill===controlSource && facts[1].fill===tileSource;
      if (ready) {
        state.visible = facts;
        performance.mark('catalogue-visible');
        return;
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function auditCataloguePaint() {
  const paint = style => [style.color,style.webkitTextFillColor,style.backgroundColor,style.backgroundImage,
    style.borderTopColor,style.borderRightColor,style.borderBottomColor,style.borderLeftColor,
    style.boxShadow,style.outlineColor,style.filter,style.opacity,style.visibility,style.content];
  return [...document.querySelectorAll('body *')].map(element=>{
    const box = element.getBoundingClientRect();
    return [element.localName,box.x,box.y,box.width,box.height,paint(getComputedStyle(element)),
      paint(getComputedStyle(element,'::before')),paint(getComputedStyle(element,'::after'))];
  });
}

// Serve the same fixture in one completed response. Install the visible
// checkpoint before the fixture scripts, including across renderer swaps.
const fixtures = path.join(root,'fixtures','diagnostics');
const [catalogue,workload] = await Promise.all(['dynamic-catalogue.html','first-wheel-workload.mjs']
  .map(name=>readFile(path.join(fixtures,name),'utf8')));
const server = http.createServer((request,response)=>{
  const url = new URL(request.url,'http://127.0.0.1');
  if (url.pathname==='/first-wheel-workload.mjs') {
    response.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'}).end(workload);
    return;
  }
  if (url.pathname!=='/catalogue') {
    response.writeHead(404).end();
    return;
  }
  const probe = '<script>('+installVisibleProbe.toString()+')('+ (url.searchParams.get('loadMode')==='themed') +')</script>';
  assert.equal(catalogue.split('<title>').length,2);
  const authorScheme = schemeCost==='explicit' ? '<style>:root {color-scheme: light}</style>' : '';
  const nativeInheritance = schemeInheritance ?
    '<style>body, #batch { color-scheme: inherit !important; }</style>' : '';
  const html = catalogue.replace('<title>',()=>authorScheme+nativeInheritance+probe+'<title>');
  response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(html);
});
await new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',resolve);
});

const controls = new Map();
let stockPaintDigest;
let schemePaintReference;
function median(values) {
  const sorted = [...values].sort((a,b)=>a-b);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
}

function summarize() {
  const pairs = [];
  function metrics(row) {
    return {
      firstContentful:row.page.firstContentful,
      visibleMs:row.phases.throughVisible.elapsedMs,
      drainMs:row.page.checkpoint,
      throughVisibleTaskMs:row.phases.throughVisible.taskMs,
      visibleThroughDrainTaskMs:row.phases.visibleThroughDrain.taskMs,
      layoutMs:row.phases.throughVisible.layoutMs+row.phases.visibleThroughDrain.layoutMs,
      taskMs:row.taskMs,
      taskCounterAtDrainMs:row.taskCounterAtDrainMs
    };
  }
  for (const stock of report.visits.filter(row=>row.mode==='stock')) {
    const b = report.visits.find(row=>row.mode===(compare && !schemeStockRepeat ? 'candidate' : 'stock-repeat') && row.block===stock.block);
    const clean = report.visits.find(row=>row.mode==='clean' && row.block===stock.block);
    const aMetric = metrics(stock), bMetric = metrics(b), cleanMetric = metrics(clean);
    const order = report.visits.indexOf(stock)<report.visits.indexOf(b)?'AB':'BA';
    const delta = {}, gap = {};
    for (const name of Object.keys(aMetric)) {
      delta[name] = bMetric[name]-aMetric[name];
      gap[name] = (aMetric[name]+bMetric[name])/2-cleanMetric[name];
    }
    pairs.push({block:stock.block,order,delta,gap,...(schemeCost ?
      {paintMatches:stock.paintAudit.digest===b.paintAudit.digest} : {})});
  }
  const metricsSummary = Object.fromEntries(Object.keys(pairs[0].delta).map(name=>{
    const differences = pairs.map(pair=>Math.abs(pair.delta[name]));
    return [name,{
      medianAbsoluteMs:median(differences),
      maxAbsoluteMs:Math.max(...differences),
      pairsWithin35Ms:differences.filter(value=>value<=35).length,
      medianStockToCleanMs:median(pairs.map(pair=>pair.gap[name]))
    }];
  }));
  return {pairs,metrics:metricsSummary};
}

async function visit(mode,block) {
  const themed = mode!=='clean';
  const row = {mode,block,status:'running'};
  report.visits.push(row);
  let browser,page,recorder;
  try {
    browser = await launchBrowser(undefined,{extensionDirectory:mode==='candidate'?candidateExtension:themed?extension:null});
    row.browser = browser.version.product;
    row.isolation = browser.isolation;
    const url = 'http://127.0.0.1:'+server.address().port+'/catalogue?cards=300&css=heavy&firstwheel&loadMode='+ (themed?'themed':'clean');
    if (themed) await browser.rule(url,'chromium');
    page = await browser.open('about:blank');
    await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    if (schemeCost) {
      await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
    }
    await page.send('Page.bringToFront');
    await page.send('Performance.enable');
    recorder = await connectTrace(browser,'toplevel,devtools.timeline,blink.user_timing');
    await recorder.start();
    await page.send('Page.navigate',{url});
    await until(()=>page.evaluate('Boolean(window.catalogueLoad?.visible && document.readyState==="complete")')
      .catch(()=>false),'visible catalogue paint and document complete');
    if (themed) await until(async()=>{
      const results = await browser.inRendererWorld(page,function () {return !catalogueLoadBusy();}).catch(()=>[]);
      return results[0]?.result===true;
    },'catalogue renderer queues drained');
    row.page = await page.evaluate('catalogueLoad.finish()');
    row.taskCounterAtDrainMs = 1000*(await page.send('Performance.getMetrics')).metrics
      .find(metric=>metric.name==='TaskDuration').value;
    const events = await recorder.stop();
    row.phases = rendererPhaseTimes(events,row.page.checkpoint,[
      ['throughVisible','catalogue-visible'],
      ['visibleThroughDrain','catalogue-drained']
    ]);
    row.taskMs = row.phases.throughVisible.taskMs+row.phases.visibleThroughDrain.taskMs;
    if (pilot && !compare) await writeFile(path.join(directory,mode+'-trace.json'),JSON.stringify(events));
    if (themed) {
      const identity = compareRendererIdentity(mode==='candidate'?candidateExpected:expected,await browser.rendererIdentity(page));
      assert.equal(identity.status,'match');
      assert.equal(identity.observed.preset,'chromium');
      row.identity = identity.status;
      if (audit) {
        const [{result}] = await browser.inRendererWorld(page,function () {return catalogueReadInspectionAudit();});
        assert.ok(result?.idleInspections>0,'Missing idle inspection counts');
        row.inspection = result;
      }
      if (schemeCost) {
        const [{result}] = await browser.inRendererWorld(page,function () {return catalogueSchemeFacts();});
        assert.equal(result?.authoredRootScheme,schemeCost==='normal'?'normal':'light');
        assert.ok(result.schemeReadCount>0,'Missing authored-scheme reads');
        row.scheme = result;
        if (localScheme && mode==='candidate') {
          assert.equal(result.knownLightRootExposures,0,'Unexpected global exposure after identifying a light root');
          assert.ok(result.localSchemeTargets>0,'Missing local scheme targets');
        } else if (schemeCost==='normal') assert.ok(result.localSchemeTargets>0,'Missing local scheme targets');
        else assert.ok(result.knownLightRootExposures>0,'Missing root exposure with a known light scheme');
      }
      if (audit || schemeCost) {
        const paint = await page.evaluate('('+auditCataloguePaint.toString()+')()');
        row.paintAudit = {elements:paint.length,digest:createHash('sha256').update(JSON.stringify(paint)).digest('hex')};
        if (schemeCost) {
          // A diagnostic ablation can intentionally change UA paint. Keep the
          // timing and the raw mismatch together, without treating it as a pass.
          schemePaintReference ??= {mode,paint};
          const differences = paint.flatMap((entry,index)=>{
            const reference = schemePaintReference.paint[index];
            return JSON.stringify(reference)===JSON.stringify(entry) ? [] :
              [{index,tag:entry[0],reference,observed:entry}];
          });
          row.paintAudit.referenceMode = schemePaintReference.mode;
          row.paintAudit.differentElements = differences.length;
          row.paintAudit.examples = differences.slice(0,3);
        } else {
          stockPaintDigest ??= row.paintAudit.digest;
          assert.equal(row.paintAudit.digest,stockPaintDigest,'Whole-catalogue settled paint differs');
        }
      }
    }
    assert.deepEqual(row.page.scroll,[0,0],'Unexpected scroll during navigation');
    assert.equal(row.page.cards,300);
    assert.equal(row.page.readyState,'complete');
    assert.ok(row.page.firstContentful>0 && row.page.domComplete>0);
    assert.deepEqual(row.page.visible,row.page.final,'First sampled visible paint differs from settled paint');
    assert.equal(row.page.tail[0].fill,row.page.final[1].fill,'Idle scan did not paint the far tile');
    const facts = [row.page.final,row.page.tail];
    const key = themed?'themed':'clean';
    if (!controls.has(key)) controls.set(key,facts);
    if (!schemeCost) assert.deepEqual(facts,controls.get(key),'Repeat catalogue paint differs');
    if (controls.has('themed') && controls.has('clean')) {
      const geometry = key=>controls.get(key).flat().map(({width,height})=>[width,height]);
      assert.deepEqual(geometry('themed'),geometry('clean'),'Catalogue geometry differs from the clean profile');
    }
    row.status = 'complete';
    console.log(JSON.stringify({block,mode,taskMs:row.taskMs,phases:row.phases,paint:row.page.final}));
  } catch (error) {
    row.status = 'failed';
    row.error = error.message;
    if (page) row.diagnostics = await page.evaluate(`(() => ({
      url:location.href, ready:document.readyState, paint:performance.getEntriesByType('paint').map(entry=>entry.name),
      wheelProbe:Boolean(window.wheelProbe), visibleProbe:Boolean(window.catalogueLoad),
      paints:['#control','.tile'].map(selector=> {
        const element = document.querySelector(selector);
        return element && getComputedStyle(element).backgroundColor;
      })
    }))()`).catch(()=>null);
    throw error;
  } finally {
    recorder?.close();
    try { await page?.close(); }
    finally { if (browser) row.cleanup = await closeBrowser(browser); }
  }
}

try {
  for (let block=0;block<(pilot?1:compare?4:6);block++) {
    const other = compare && !schemeStockRepeat ? 'candidate' : 'stock-repeat';
    const pair = (block%2===1)!==reverse ? [other,'stock'] : ['stock',other];
    const modes = block%2===0 ? [...pair,'clean'] : ['clean',...pair];
    for (const mode of modes) await visit(mode,block);
  }
  report.calibration = summarize();
  report.status = 'complete';
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  throw error;
} finally {
  report.end = await sourceHashes();
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
  console.log(directory);
  assert.deepEqual(report.start,report.end);
}
