import assert from 'node:assert/strict';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {launchBrowser, closeBrowser, root, until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity, expectedRendererIdentity, initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {startServer} from '../../scripts/dev/diagnostics/server.mjs';
import {connectTrace} from './browser-trace.mjs';
import {instrumentSvgResources} from './svg-resource-phases.mjs';

const fixtures = [
  ['dynamic-catalogue.html?cards=300&css=heavy', '.card:first-child, .card:nth-child(150), .card:last-child, .card:nth-child(150) .tile'],
  ['mail-navigation-icons.html', '[data-audit-id], [id]'],
  ['document-toolbar-controls.html', '[data-audit-id], [id]'],
  ['booth-repeating-banner.html', '[data-audit-id], [id]'],
  ['kotlin-blog-header.html', '[id]']
];
const helpers = [
  'wordmarkSpritePaint','directWordmarkPaint','paleRepeatingPageBackdrop','intenseRepeatingBackdrop',
  'compactBackgroundFilter','contentSpriteFilter','navigationLabelGlyphInk','toolbarControlText',
  'embeddedControlWordmarkPaint','fixedArtworkBackdropPaint','linkedSvgWordmarkPaint',
  'backgroundArtworkPaint','compactButtonBackgroundPaint','calloutFontGlyphPaint','decorativeSolidPaint'
];
const probe = process.argv.includes('--pilot');
const referenceMode = process.argv.includes('--reference');
const resourceTrace = process.argv.includes('--resource-trace');
const resourcePhases = process.argv.includes('--resource-phases');
const literalBlack = process.argv.includes('--literal-black');
const sharedSprite = process.argv.includes('--shared-sprite');
const verifyCrops = process.argv.includes('--verify-crops');
const reverseSprite = process.argv.includes('--reverse-sprite');
assert.ok(!resourceTrace || referenceMode && probe,'Use --resource-trace with --reference --pilot');
assert.ok(!resourcePhases || !referenceMode,'Measure resource phases separately from the clean reference');
assert.ok(!literalBlack || resourcePhases,'Use --literal-black with --resource-phases');
assert.ok(!sharedSprite || resourcePhases && !literalBlack,'Use --shared-sprite with --resource-phases');
assert.ok(!verifyCrops || sharedSprite && probe,'Use --verify-crops only with the shared-sprite pilot');
assert.ok(!reverseSprite || sharedSprite && !probe,'Use --reverse-sprite for a full shared-sprite series');
const directory = path.join(root,'research-artifacts','diagnostics',
  (sharedSprite ? 'repair-svg-shared-' : literalBlack ? 'repair-svg-literal-' : resourcePhases ? 'repair-svg-phases-' : resourceTrace ? 'repair-resources-' :
    referenceMode ? 'repair-reference-' : 'repair-rejection-')+Date.now());
const start = await sourceHashes();
const expected = await expectedRendererIdentity();
const report = {start, helpers, referenceMode, resourceTrace, resourcePhases, literalBlack, sharedSprite, verifyCrops, reverseSprite, sameOriginStart:true, visits:[]};

function installRejectionProbe() {
  const rows = {};
  let parent;
  function measure(name, read) {
    const previous = parent, frame = {nested:0};
    parent = frame;
    const begin = performance.now();
    let output;
    try { return output = read(); }
    finally {
      const duration = performance.now()-begin;
      parent = previous;
      if (previous) previous.nested += duration;
      const state = Array.isArray(output) ? output.length > 0 : Boolean(output);
      const key = state ? 'output' : 'empty';
      const row = rows[name] ??= {empty:{calls:0,ms:0},output:{calls:0,ms:0}};
      row[key].calls++;
      row[key].ms += Math.max(0,duration-frame.nested);
    }
  }
  return {measure, read:()=>rows};
}

const copies = sharedSprite ? ['phases','shared'] : literalBlack ? ['phases','literal'] :
  referenceMode ? ['stock'] : ['stock',resourcePhases?'phases':'audit'];
for (const mode of copies) {
  const copy = path.join(directory,mode);
  await mkdir(directory,{recursive:true});
  await cp(path.join(root,'extension'),copy,{recursive:true});
  const renderer = path.join(copy,'website-theme.js');
  let source = (await readFile(renderer,'utf8')).replace(/\r\n/g,'\n');
  const timedResources = ['phases','literal','shared'].includes(mode);
  if (timedResources) source = instrumentSvgResources(source,{literalBlack:mode==='literal',
    spriteSerialization:mode==='shared' ? verifyCrops ? 'verify' : 'shared' : 'stock'});
  const init = '  requestPreset();\n})();';
  assert.equal(source.split(init).length,2);
  const query = `globalThis.readRepairAudit = () => ({
    busy:Boolean(elements || pending.size || dirtySurfaces.size || compactBackgroundPending ||
      [...spriteCohorts.values()].some(group=>group.pending || group.timer!==undefined || group.frame!==undefined) ||
      [...labeledSvgArtwork.values()].some(entry=>!entry.done) ||
      idleBatch !== undefined || viewportFrame !== undefined || chromiumRefreshTimer !== undefined ||
      deferredRefreshTimer !== undefined || hoverFrame !== undefined),
    ${mode==='audit'?'rows:repairAudit.read(),':''}
    ${timedResources?'resources:svgProbe.read(),':''}
  });`;
  const hooks = [query];
  if (mode==='audit') {
    hooks.unshift('const repairAudit = ('+installRejectionProbe.toString()+')();');
    for (const name of helpers) {
      const anchor = 'function '+name+'(';
      assert.equal(source.split(anchor).length,2,name);
      const original = 'auditOriginal_'+name;
      source = source.replace(anchor,'function '+original+'(');
      hooks.push(`function ${name}(...args) {return repairAudit.measure('${name}',()=>${original}(...args));}`);
    }
  }
  source = source.replace(init,()=>hooks.join('\n  ')+'\n'+init);
  new Function(source);
  await writeFile(renderer,source);
}

const server = await startServer();
const references = new Map();
function summarizeResourceTrace(events) {
  const begin = events.find(event=>event.name==='ndm-resource-start');
  const end = events.find(event=>event.name==='ndm-resource-checkpoint');
  assert.ok(begin && end,'Missing resource trace checkpoints');
  assert.equal(begin.pid,end.pid,'Renderer process changed across timing checkpoints');
  assert.equal(begin.tid,end.tid,'Renderer thread changed across timing checkpoints');
  const thread = events.filter(event=>event.pid===end.pid && event.tid===end.tid);
  const navigation = thread.find(event=>event.name==='navigationStart' && event.ts>=begin.ts && event.ts<end.ts);
  assert.ok(navigation,'No resource navigation between checkpoints');
  const names = new Map();
  for (const event of thread) {
    if (event.ph!=='X' || !(event.dur>0)) continue;
    const time = Math.min(end.ts,event.ts+event.dur)-Math.max(navigation.ts,event.ts);
    if (time<=0) continue;
    const entry = names.get(event.name) ?? {name:event.name,calls:0,ms:0};
    entry.calls++;
    entry.ms += time/1000;
    names.set(event.name,entry);
  }
  // Event names are inclusive and can nest. Keep each name separate.
  return [...names.values()].sort((a,b)=>b.ms-a.ms);
}

async function visit(browser, mode, fixture, selector, block) {
  const row = {mode,fixture,block,status:'running'};
  report.visits.push(row);
  const url = server.base+'/fixtures/diagnostics/'+fixture;
  if (mode!=='clean') await browser.rule(url,mode==='excluded'?'source':'chromium');
  const page = await browser.open('about:blank');
  let trace;
  try {
    await page.send('Emulation.setDeviceMetricsOverride',{width:1920,height:1000,deviceScaleFactor:1,mobile:false});
    await page.send('Page.bringToFront');
    // Prime the measurement target with a tiny same-origin response, without
    // loading any fixture assets. About:blank can use a different renderer.
    const precursor = server.base+'/api/job';
    await page.send('Page.navigate',{url:precursor});
    await until(()=>page.evaluate(`location.href===${JSON.stringify(precursor)} && document.readyState==='complete'`).catch(()=>false),
      'same-origin measurement start document');
    await page.send('Performance.enable');
    if (resourceTrace) {
      trace = await connectTrace(browser,'devtools.timeline,blink.user_timing,toplevel,v8,disabled-by-default-v8.compile');
      await trace.start();
      await page.evaluate("performance.mark('ndm-resource-start').startTime");
    }
    const fields = ['TaskDuration','ScriptDuration','RecalcStyleDuration','LayoutDuration'];
    const metrics = async()=>Object.fromEntries((await page.send('Performance.getMetrics')).metrics
      .filter(metric=>fields.includes(metric.name)).map(metric=>[metric.name,metric.value]));
    const before = await metrics();
    await page.send('Page.navigate',{url});
    await until(()=>page.evaluate('document.readyState==="complete"').catch(()=>false),'fixture loaded');
    await page.evaluate('(async()=>{await document.fonts.ready; await Promise.all([...document.images].map(image=>image.decode()))})()');
    if (mode!=='clean') {
      const current = {...expected,initialized:{...expected.initialized,renderer:report.renderers[mode==='excluded'?'stock':mode]}};
      const identity = await until(async()=>{
        const observed = compareRendererIdentity(current,await browser.rendererIdentity(page));
        return observed.status==='match' && observed.observed.preset===(mode==='excluded'?null:'chromium') && observed;
      },'verified renderer condition');
      row.renderer = identity.status;
    }
    const state = async()=> (await browser.inRendererWorld(page,function () {return readRepairAudit();}))[0].result;
    if (mode!=='clean') await until(async()=> !(await state()).busy,'renderer queues empty');
    await page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
    if (mode!=='clean') {
      const done = await until(async()=>{const result=await state();return !result.busy && result;},'queues still empty');
      row.repairs = done.rows;
      row.resources = done.resources;
      if (['phases','literal','shared'].includes(mode)) {
        const family = fixture==='document-toolbar-controls.html'?'sprite':'wordmark';
        assert.ok(row.resources.some(job=>job.kind===family+' source' && job.times.bytes!==undefined),'no measured SVG source');
        assert.ok(row.resources.some(job=>job.kind===family+' paint' && job.times.applied!==undefined),'no measured SVG paint application');
        if (sharedSprite) {
          const crops = row.resources.filter(job=>job.kind==='sprite crop');
          assert.equal(crops.length,3,'expected the three distinct fixture crops');
          assert.ok(crops.every(job=>job.eligible && Number.isFinite(job.times.published)),'all three fixture crops must be verified and published');
          if (mode==='shared') assert.ok(crops.every(job=>job.shared && (!verifyCrops || job.byteIdentical)),
            'shared crop serialization missing or different');
        }
      }
    }
    const after = await metrics();
    row.browserMs = Object.fromEntries(fields.map(field=>[field,1000*(after[field]-before[field])]));
    assert.ok(Object.values(row.browserMs).every(ms=>Number.isFinite(ms)&&ms>=0),'browser timing counter did not advance');
    row.taskMs = row.browserMs.TaskDuration;
    if (trace) {
      await page.evaluate("performance.mark('ndm-resource-checkpoint').startTime");
      row.trace = summarizeResourceTrace(await trace.stop());
    }
    row.paint = await page.evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(selector)})].map(node=>{
      const rect=node.getBoundingClientRect();
      const paint=pseudo=>{const style=getComputedStyle(node,pseudo);return [style.color,style.webkitTextFillColor,
        style.backgroundColor,style.backgroundImage,style.content,style.filter,style.opacity];};
      return [[rect.x,rect.y,rect.width,rect.height],paint(),paint('::before'),paint('::after')];
    }))()`);
    assert.ok(row.paint.length,'fixture paint probes are missing');
    const key = (mode==='clean'||mode==='excluded'?'authored:':'themed:')+fixture;
    if (!references.has(key)) references.set(key,row.paint);
    assert.deepEqual(row.paint,references.get(key),'paint or geometry changed across comparable visits for '+fixture);
    row.status = 'complete';
    const sum = Object.values(row.repairs ?? {}).reduce((acc,r)=>acc+r.empty.ms,0);
    console.log(JSON.stringify({block,mode,fixture,taskMs:row.taskMs,emptyRepairMs:sum,paintProbes:row.paint.length}));
  } catch (error) {
    row.status = 'failed';
    row.error = error.message;
    throw error;
  } finally { trace?.close(); await page.close(); }
}

try {
  report.renderers = Object.fromEntries(await Promise.all(copies.map(async mode=>[mode,
    initializerFingerprint(await readFile(path.join(directory,mode,'website-theme.js'),'utf8'),'nativeDarkModeWebsiteTheme')])));
  report.browsers = [];
  const instrumented = resourcePhases ? 'phases' : 'audit';
  const orders = sharedSprite ? [
    ['phases','shared'],['shared','phases'],['phases','phases'],['phases','shared'],
    ['shared','phases'],['phases','phases'],['phases','shared'],['shared','phases']
  ] : literalBlack ? Array.from({length:6},(_,index)=>
    index%2 ? ['literal','phases'] : ['phases','literal']) : referenceMode ? [
    ['clean','excluded','stock'],['stock','clean','excluded'],['excluded','stock','clean']
  ] : [['stock',instrumented],[instrumented,'stock'],['stock',instrumented]];
  const series = reverseSprite ? orders.map(order=>[...order].reverse()) : orders;
  for (const [block,order] of (probe ? series.slice(0,1) : series).entries()) {
    for (const mode of order) {
      const browser = await launchBrowser(undefined,{extensionDirectory:mode==='clean' ? null :
        path.join(directory,mode==='excluded'?'stock':mode)});
      const run = {block,mode,version:browser.version.product,isolation:browser.isolation};
      report.browsers.push(run);
      try {
        const selected = sharedSprite ? fixtures.filter(([fixture])=>fixture==='document-toolbar-controls.html') :
          literalBlack ? fixtures.filter(([fixture])=>fixture==='kotlin-blog-header.html') :
          resourceTrace || resourcePhases ? fixtures.filter(([fixture])=>
            fixture==='document-toolbar-controls.html' || fixture==='kotlin-blog-header.html') : fixtures;
        for (const [fixture,selector] of selected) await visit(browser,mode,fixture,selector,block);
      } finally { run.cleanup = await closeBrowser(browser); }
    }
  }
  report.status = 'complete';
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  throw error;
} finally {
  await server.close();
  report.end = await sourceHashes();
  await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
  console.log(directory);
  assert.deepEqual(report.start,report.end);
}
