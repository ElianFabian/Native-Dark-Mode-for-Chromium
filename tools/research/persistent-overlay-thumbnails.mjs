// Compare exact thumbnail reuse only where the renderer already reads CORS bytes.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {closeBrowser,launchBrowser,root,until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity,expectedRendererIdentity,initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {decodeScreenshotPng} from '../../scripts/dev/diagnostics/png-pixels.mjs';
import {connectTrace} from './browser-trace.mjs';
import {matchFilmstrip} from './reveal-trace.mjs';

const reverse = process.argv.includes('--reverse');
const amazon = process.argv.includes('--amazon');
const prefetch = process.argv.includes('--prefetch');
const injectedLatency = process.argv.includes('--injected-latency');
const filmstrip = process.argv.includes('--filmstrip');
assert.ok(!injectedLatency || prefetch && !amazon,'Injected latency is a local prefetch positive control');
assert.ok(!filmstrip || !amazon && !prefetch,'Filmstrip measures local thumbnail reuse');
const directory = path.join(root,'research-artifacts/diagnostics/persistent-overlay-'+Date.now());
const extensionDirectory = path.join(directory,'extension');
await mkdir(directory,{recursive:true});
await cp(path.join(root,'extension'),extensionDirectory,{recursive:true});
const file = path.join(extensionDirectory,'website-theme.js');
const source = (await readFile(file,'utf8')).replaceAll('\r\n','\n');
const start = source.indexOf('  async function overlayThumbnail(');
const end = source.indexOf('  function overlayColors(',start);
const decode = '    let bitmap;\n';
const block = source.slice(start,end);
const fetchResource = "    const resource = await readImageResource(source, 'cors');";
assert.ok(start>0 && end>start && block.split(decode).length===2);
assert.equal(block.split(fetchResource).length,2);
const init = '  requestPreset();\n})();';
assert.equal(source.split(init).length,2);
let renderer = (source.slice(0,start)+block.replace(fetchResource,[
  '    overlayCache.beforeRead();',
  fetchResource,
  filmstrip ? "    performance.mark('overlay-response');" : '',
  '    if (overlayCache.injectedLatency) await overlayCache.delay();',
  "    if (overlayCache.holdFallback) await new Promise(resolve=>setTimeout(resolve,350));"
].join('\n')).replace(decode,[
  '    return overlayCache.resolve(source,resource,width,height);',
  '  }',
  '',
  '  async function decodeOverlay(resource,width,height) {',
  '    let bitmap;',
  ''
].join('\n'))+source.slice(end)).replace(init,
  '  const overlayCache = ('+overlayProbe.toString()+')(decodeOverlay,'+injectedLatency+','+filmstrip+');\n'+init);
const labelPaint = '  function sampledImageLabelPaint(element, style, sampled, minimum, allowBacking) {';
const apply = '      applyChromiumColors(updates);';
assert.equal(renderer.split(labelPaint).length,2);
assert.equal(renderer.split(apply).length,2);
renderer = renderer.replace(labelPaint,[
  labelPaint,
  '    const rules = originalSampledImageLabelPaint(element,style,sampled,minimum,allowBacking);',
  '    overlayCache.label(element,sampled,rules);',
  '    return rules;',
  '  }',
  labelPaint.replace('sampledImageLabelPaint','originalSampledImageLabelPaint')
].join('\n')).replace(apply,apply+'\n      overlayCache.applied(updates);');
new Function(renderer);
await writeFile(file,renderer);
const expected = await expectedRendererIdentity();
expected.initialized.renderer = initializerFingerprint(renderer,'nativeDarkModeWebsiteTheme');

function overlayProbe(decode,injectedLatency,filmstrip) {
  const mode = window===top ? new URLSearchParams(location.search).get('ndmArtworkCacheStudy') : null;
  const warm = mode==='warm' || mode==='warm-early';
  const key = 'research:overlay-pixels:v1:'+location.host+location.pathname;
  const facts = {hits:0,misses:0,workMs:0};
  const entries = {};
  const inputs = [];
  const resources = new Map();
  const queuedLabels = new WeakMap();
  const labelTimes = new Map();
  let stored, output, storageComplete;
  const delay = () => new Promise(resolve=>setTimeout(resolve,65));
  const holdFallback = filmstrip && (mode==='hold' || mode==='scroll-hold');
  function readStorage() {
    return stored ??= (async()=>{
      facts.storageStarted = performance.now();
      try {
        const items = await chrome.storage.local.get(key);
        if (injectedLatency) await delay();
        return items[key];
      } catch {
        facts.storageReadFailed = true;
        return undefined;
      } finally {
        storageComplete = facts.storageComplete = performance.now();
      }
    })();
  }
  function beforeRead() {
    facts.firstRequestStart ??= performance.now();
    if (filmstrip) performance.mark('overlay-request');
    if (mode==='warm-early') readStorage();
  }
  async function resolve(source,resource,width,height) {
    const started = performance.now();
    facts.firstResourceReady ??= started;
    if (filmstrip) performance.mark('overlay-resource-ready');
    let digest, hit = false, completed = false, storageWaitMs = 0;
    try {
      if (mode==='seed' || warm || mode==='audit-bypass') {
        if (warm) readStorage();
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',resource.data));
        digest = JSON.stringify([resource.type,width,height,btoa(String.fromCharCode(...bytes))]);
        if (warm) {
          const waiting = storageComplete===undefined ? performance.now() : undefined;
          const records = await stored;
          if (waiting!==undefined) storageWaitMs = performance.now()-waiting;
          const record = records?.[digest];
          if (typeof record==='string' && record.length===Math.ceil(width*height*4/3)*4) {
            let decoded = '';
            try { decoded = atob(record); } catch { /* An invalid entry is a cache miss. */ }
            if (decoded.length===width*height*4) {
              facts.hits++;
              hit = completed = true;
              return output = Uint8ClampedArray.from(decoded,byte=>byte.charCodeAt(0));
            }
          }
        }
      }
      facts.misses++;
      const pixels = await decode(resource,width,height);
      completed = Boolean(pixels);
      if (mode==='seed' && pixels) entries[digest] = btoa(String.fromCharCode(...pixels));
      return output = pixels;
    } finally {
      const elapsedMs = performance.now()-started;
      if (completed) {
        resources.set(source,{digest,hit});
        if (digest) inputs.push({digest,hit,elapsedMs,storageWaitMs});
      }
      facts.workMs += elapsedMs;
      facts.storageWaitMs = (facts.storageWaitMs ?? 0)+storageWaitMs;
      facts.completeMs = performance.now();
      if (filmstrip) performance.mark('overlay-thumbnail-ready');
    }
  }
  function label(element,sampled,rules) {
    const source = labelImages.get(element)?.currentSrc;
    if (source && rules) queuedLabels.set(element,{source,sampled,rules});
  }
  function applied(updates) {
    const appliedAt = performance.now();
    for (const [element,paint] of updates) {
      const decision = queuedLabels.get(element);
      if (!decision) continue;
      queuedLabels.delete(element);
      if (!paint?.declarations.includes(decision.rules)) continue;
      const previous = labelTimes.get(element);
      const time = previous?.source===decision.source ? previous : {source:decision.source};
      if (time.sampleAt!==undefined) continue;
      if (filmstrip && element.dataset.auditId && (decision.sampled || time.fallbackAt===undefined)) {
        const stage = decision.sampled ? 'sampled' : decision.rules.includes('background-color:') ? 'plate' : 'fallback';
        performance.mark('overlay-label:'+element.dataset.auditId+':'+stage);
      }
      if (!decision.sampled) {
        time.fallbackAt ??= appliedAt;
        time.fallbackPlate ||= decision.rules.includes('background-color:');
      } else {
        time.sampleAt = appliedAt;
        time.resource = resources.get(decision.source);
        time.prediction = [decision.rules,decision.sampled.colors,decision.sampled.weights];
      }
      if (labelTimes.size<256 || labelTimes.has(element)) labelTimes.set(element,time);
    }
  }
  async function readLabels(live) {
    const times = [...labelTimes.values()];
    const labels = [];
    const summary = {labels:times.length,fallback:0,sampled:0,fallbackWithPlate:0,sampledWithoutFallback:0,
      ...(!live ? {sampledAtMs:[],fallbackToSampledMs:[]} : {})};
    const encoder = new TextEncoder();
    for (const item of times) {
      if (item.fallbackAt!==undefined) summary.fallback++;
      if (item.fallbackPlate) summary.fallbackWithPlate++;
      if (item.sampleAt===undefined) continue;
      summary.sampled++;
      if (item.fallbackAt===undefined) summary.sampledWithoutFallback++;
      if (!live) {
        summary.sampledAtMs.push(item.sampleAt);
        if (item.fallbackAt!==undefined) summary.fallbackToSampledMs.push(item.sampleAt-item.fallbackAt);
      }
      const resource = item.resource;
      if (!live || !resource?.digest) continue;
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(item.prediction))));
      labels.push({key:JSON.stringify([resource.digest,btoa(String.fromCharCode(...hash))]),hit:resource.hit,
        sampleAt:item.sampleAt,fallbackAt:item.fallbackAt,fallbackPlate:item.fallbackPlate===true});
    }
    return {labels,labelSummary:summary};
  }
  globalThis.readOverlayCacheProbe = async () => {
    if (location.hostname==='www.amazon.es') {
      if (mode==='seed') await chrome.storage.local.set({[key]:entries});
      return {...facts,inputs:[...inputs],...await readLabels(true),bytes:await chrome.storage.local.getBytesInUse(key)};
    }
    const settled = facts.completeMs && !elements && !pending.size && !dirtySurfaces.size &&
      idleBatch===undefined && viewportFrame===undefined && chromiumRefreshTimer===undefined &&
      document.documentElement.dataset.fixtureReady==='yes';
    if (!settled) return null;
    if (mode==='seed' && Object.keys(entries).length) await chrome.storage.local.set({[key]:entries});
    const digest = output && new Uint8Array(await crypto.subtle.digest('SHA-256',output));
    const {labelSummary} = await readLabels(false);
    return {...facts,labelSummary,bytes:await chrome.storage.local.getBytesInUse(key),outputDigest:digest && btoa(String.fromCharCode(...digest))};
  };
  return {resolve,label,applied,beforeRead,injectedLatency,delay,holdFallback};
}

const [fixture,image,changedImage] = await Promise.all([
  readFile(path.join(root,'fixtures/diagnostics/large-image-label.html'),'utf8'),
  readFile(path.join(root,'fixtures/diagnostics/site-assets/amazon-window-display.jpg')),
  readFile(path.join(root,'fixtures/diagnostics/assets/bright-picture.png'))
]);
let changed=false,requests=0;
const assets = createServer((request,response)=>{
  requests++;
  response.writeHead(200,{'Content-Type':changed ? 'image/png' : 'image/jpeg',
    'Access-Control-Allow-Origin':'*','Cache-Control':'public,max-age=3600'}).end(changed ? changedImage : image);
});
const server = createServer((request,response)=>{
  const url = 'http://127.0.0.1:'+assets.address().port+'/art.jpg';
  const mode = new URL(request.url,'http://127.0.0.1').searchParams.get('ndmArtworkCacheStudy');
  const scroll = filmstrip && mode?.startsWith('scroll-');
  response.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}).end(
    (filmstrip ? fixture.replace('</title>',"</title><script>performance.mark('overlay-navigation')</script>"+
      (scroll ? '<style>html{scrollbar-width:none}.cards{margin-top:950px;margin-bottom:900px}</style>' : '')) : fixture)
      .replaceAll('site-assets/amazon-window-display.jpg',url)
      .replace('type="image/jpeg"',''));
});
for (const listener of amazon ? [] : [assets,server]) {
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
}
const url = amazon ? 'https://www.amazon.es/?language=es_ES' : 'http://127.0.0.1:'+server.address().port+'/artwork';
const report = {status:'running',source:await sourceHashes(),trials:[],reverse,amazon,prefetch,injectedLatency,filmstrip};
let browser;
let trace;
try {
  browser = await launchBrowser(undefined,{extensionDirectory});
  report.browser = browser.version.product;
  await browser.rule(url,'chromium');
  const page = await browser.open('about:blank');
  await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await page.send('Page.bringToFront');
  if (amazon) await measureAmazon(page);
  else await measureFixture(page);
  report.status = 'complete';
} catch (error) {
  report.status = 'incomplete';
  report.error = error.message;
  throw error;
} finally {
  try { trace?.close(); report.cleanup = await closeBrowser(browser); }
  catch (error) { report.status = 'incomplete'; report.cleanup = error.cleanup; throw error; }
  finally {
    for (const listener of [server,assets]) if (listener.listening) await new Promise(resolve=>listener.close(resolve));
    report.end = await sourceHashes();
    await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
    console.log(directory);
    assert.deepEqual(report.end,report.source);
  }
}

function address(mode) {
  const target = new URL(url);
  target.searchParams.set('ndmArtworkCacheStudy',mode);
  return target.href;
}

async function measureAmazon(page) {
  let previousInstance;
  async function visit(mode) {
    await page.send('Page.navigate',{url:address(mode)});
    await until(()=>page.evaluate(`location.hostname==='www.amazon.es' && document.querySelector('#nav-belt')!==null &&
      new URLSearchParams(location.search).get('ndmArtworkCacheStudy')===${JSON.stringify(mode)} &&
      performance.now()>=5000 && getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes'`
    ).catch(()=>false),'normal storefront and active theme',15000);
    const identity = compareRendererIdentity(expected,await browser.rendererIdentity(page));
    assert.equal(identity.status,'match');
    assert.equal(identity.observed.preset,'chromium');
    assert.notEqual(identity.observed.instanceId,previousInstance);
    previousInstance = identity.observed.instanceId;
    const {inputs,labels,...facts} = (await browser.inRendererWorld(page,function() {return readOverlayCacheProbe();}))[0].result;
    const row = {mode,inputs:inputs.length,...facts};
    report.trials.push(row);
    return {inputs,labels,row};
  }
  const seed = await visit('seed');
  assert.ok(seed.row.bytes>0,'No storefront images reached the seed cache');
  const baselineMode = prefetch ? 'warm' : 'audit-bypass';
  const candidateMode = prefetch ? 'warm-early' : 'warm';
  for (let pair=0;pair<4;pair++) {
    const compared = {};
    for (const mode of pair%2===Number(reverse) ? [baselineMode,candidateMode] : [candidateMode,baselineMode]) {
      compared[mode] = await visit(mode);
    }
    const stock = compared[baselineMode], warm = compared[candidateMode];
    const comparable = JSON.stringify(warm.inputs.map(input=>input.digest).sort())===
      JSON.stringify(stock.inputs.map(input=>input.digest).sort()) && warm.row.hits>0;
    const available = new Map(stock.inputs.map(input=>[input.digest,input]));
    const matched = [];
    for (const input of warm.inputs) {
      if (!input.hit || !available.has(input.digest)) continue;
      const baseline = available.get(input.digest);
      available.delete(input.digest);
      if (prefetch && !baseline.hit) continue;
      matched.push({freshMs:baseline.elapsedMs,warmMs:input.elapsedMs,
        freshStorageMs:baseline.storageWaitMs,warmStorageMs:input.storageWaitMs});
    }
    stock.row.pair=warm.row.pair=pair+1;
    stock.row.comparable=warm.row.comparable=comparable;
    warm.row.matchedImages=matched;
    warm.row.matchedLabels=pairedLabels(stock.labels,warm.labels);
    console.log(JSON.stringify({pair:pair+1,comparable,stock:stock.row,warm:warm.row}));
  }
}

function pairedLabels(fresh,warm) {
  const groups = labels => {
    const byInput = new Map();
    for (const label of labels) {
      const rows = byInput.get(label.key) ?? [];
      rows.push(label);
      byInput.set(label.key,rows);
    }
    return byInput;
  };
  const baseline = groups(fresh);
  const paired = [];
  for (const [key,rows] of groups(warm)) {
    const left = baseline.get(key);
    if (rows.length!==1 || left?.length!==1 || !rows[0].hit || prefetch && !left[0].hit) continue;
    const [stock] = left, [cached] = rows;
    const timing = item => ({
      sampledAtMs:item.sampleAt,fallbackWithPlate:item.fallbackPlate,
      fallbackToSampledMs:item.fallbackAt===undefined ? null : item.sampleAt-item.fallbackAt
    });
    paired.push({fresh:timing(stock),warm:timing(cached)});
  }
  return paired;
}

async function measureFixture(page) {
  let previousInstance;
  if (filmstrip) {
    trace = await connectTrace(browser,
      'benchmark,cc,blink.user_timing,devtools.timeline,disabled-by-default-devtools.screenshot',page);
  }
  async function visit(mode,comparePixels) {
    const before = requests;
    if (trace) await trace.start();
    await page.send('Page.navigate',{url:address(mode)});
    if (mode.startsWith('scroll-')) {
      await until(()=>page.evaluate(`location.href===${JSON.stringify(address(mode))} &&
        document.querySelector('.cards') && scrollY===0`).catch(()=>false),'offscreen cards');
      await page.evaluate(`performance.mark('overlay-wheel')`);
      await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:800,y:550,deltaX:0,deltaY:830});
      await until(()=>page.evaluate('scrollY===830').catch(()=>false),'wheel reached target');
    }
    const identity = await until(async()=>{
      const match = compareRendererIdentity(expected,await browser.rendererIdentity(page));
      return match.status==='match' && match.observed.preset==='chromium' && match.observed.instanceId!==previousInstance && match;
    },'new themed artwork fixture');
    previousInstance = identity.observed.instanceId;
    const facts = await until(async()=>{
      const result = (await browser.inRendererWorld(page,function() {return readOverlayCacheProbe();}))[0].result;
      return result?.completeMs && result;
    },'decoded CORS thumbnail');
    await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    const colors = await page.evaluate(`[...document.querySelectorAll('[data-audit-id]')].map(element=>{
      const style=getComputedStyle(element);
      return [style.color,style.backgroundColor,element.offsetWidth,element.offsetHeight];
    })`);
    const shot = Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64');
    const {pixels,width} = decodeScreenshotPng(shot);
    const cards = await page.evaluate(`[...document.querySelectorAll('.card')].map(i=>{
      const {left,right,top,bottom}=i.getBoundingClientRect();
      return [left,right,top,bottom];
    })`);
    const row = {mode,requests:requests-before,...facts,colors,cardBounds:cards};
    report.trials.push(row);
    if (trace) row.filmstrip = await captureLabelFilmstrip(page,shot,await trace.stop(),report.trials.length);
    if (comparePixels) {
      assert.deepEqual(colors,comparePixels.colors);
      assert.deepEqual(cards,comparePixels.cards);
      assert.equal(facts.outputDigest,comparePixels.row.outputDigest,'Thumbnail bytes differ');
      let withinCards = 0, outsideCards = 0;
      const outsideExamples = [];
      for (let i=0;i<pixels.length;i+=4) {
        if (pixels.readUInt32LE(i)===comparePixels.pixels.readUInt32LE(i)) continue;
        const x = (i/4)%width, y = Math.floor(i/4/width);
        // A screenshot pixel covers an area, so a fractional card edge can
        // paint part of the pixel in the preceding row or column.
        if (cards.some(([left,right,top,bottom])=>x+1>left && x<right && y+1>top && y<bottom)) withinCards++;
        else {
          outsideCards++;
          if (outsideExamples.length<20) outsideExamples.push([x,y]);
        }
      }
      row.screenshotDiff = {withinCards,outsideCards,outsideExamples};
      if (outsideCards) {
        await writeFile(path.join(directory,'observed.png'),shot);
        await writeFile(path.join(directory,'expected.png'),comparePixels.shot);
        throw Error('Paint differs from the original thumbnail pipeline');
      }
    }
    console.log(JSON.stringify(row));
    return {pixels,colors,cards,row,shot};
  }
  const seed = await visit('seed');
  assert.equal(seed.row.misses,1);
  assert.ok(seed.row.bytes>0);
  assert.ok(seed.row.labelSummary.sampled>0,'Fixture must apply paint based on a measured image');
  const reference = await visit('bypass');
  assert.equal(seed.row.outputDigest,reference.row.outputDigest);
  if (filmstrip) {
    await visit('hold',reference);
    await visit('bypass',reference);
  }
  const baselineMode = prefetch ? 'warm' : 'bypass';
  const candidateMode = prefetch ? 'warm-early' : 'warm';
  for (let pair=0;pair<6;pair++) {
    for (const mode of pair%2===Number(reverse) ? [baselineMode,candidateMode] : [candidateMode,baselineMode]) {
      const {row} = await visit(mode,reference);
      assert.equal(row.requests,0,'HTTP cache must be warm in both arms');
      const expectHit = mode.startsWith('warm');
      assert.equal(row.hits,expectHit ? 1 : 0);
      assert.equal(row.misses,expectHit ? 0 : 1);
      assert.equal(row.bytes,seed.row.bytes);
      if (prefetch) {
        assert.ok(mode==='warm-early' ? row.storageStarted<=row.firstResourceReady :
          row.storageStarted>=row.firstResourceReady,'Storage must start in the intended phase');
        assert.equal(row.storageReadFailed,undefined);
      }
    }
  }
  if (trace) {
    await visit('scroll-bypass');
    await visit('scroll-hold');
  }
  if (injectedLatency) {
    assert.ok(report.trials.filter(row=>row.mode==='warm-early').every(row=>row.storageWaitMs<35),
      'The early read must overlap most of the injected wait');
    assert.ok(report.trials.filter(row=>row.mode==='warm').every(row=>row.storageWaitMs>=35),
      'The late read must expose the injected wait');
  }
  changed = true;
  await page.send('Network.clearBrowserCache');
  const replacement = await visit(candidateMode);
  assert.equal(replacement.row.hits,0,'Changed response must miss');
  assert.equal(replacement.row.misses,1,'Changed response must decode normally');
  assert.ok(!replacement.pixels.equals(seed.pixels),'Replacement must change rendered pixels');
  await visit('bypass',replacement);
  if (trace) {
    changed = false;
    await page.send('Network.clearBrowserCache');
    await browser.rule(url,'source');
    await trace.start();
    await page.send('Page.navigate',{url:address('plain')});
    await until(()=>page.evaluate(`location.search==='?ndmArtworkCacheStudy=plain' &&
      document.documentElement.dataset.fixtureReady==='yes'`).catch(()=>false),'plain artwork fixture');
    await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    assert.equal(await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()"),'');
    const shot = Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64');
    const events = await trace.stop();
    report.trials.push({mode:'plain',filmstrip:await captureLabelFilmstrip(page,shot,events,report.trials.length+1)});
  }
}

async function captureLabelFilmstrip(page,shot,events,trial) {
  const arm = events.find(event=>event.name==='overlay-navigation');
  assert.ok(arm,'Missing navigation mark');
  const marks = events.filter(event=>event.pid===arm.pid && event.tid===arm.tid &&
    event.ts>=arm.ts && event.name.startsWith('overlay-'))
    .map(event=>({name:event.name,ms:(event.ts-arm.ts)/1000}));
  const boxes = await page.evaluate(`Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(element=>{
    const {x,y,width,height}=element.getBoundingClientRect();
    return [element.dataset.auditId,[x,y,width,height]];
  }))`);
  const output = path.join(directory,'filmstrip-'+trial);
  await mkdir(output);
  await writeFile(path.join(output,'settled.png'),shot);
  const frames = [];
  for (const {snapshot,...frame} of matchFilmstrip(events,arm)) {
    const fileName = frames.length+'.jpg';
    await writeFile(path.join(output,fileName),Buffer.from(snapshot,'base64'));
    frames.push({...frame,fileName});
  }
  const input = {frames,boxes,viewport:[1440,900]};
  const pixels = JSON.parse(execFileSync('python',[path.join(root,'tools/research/label-filmstrip.py'),output],
    {input:JSON.stringify(input),encoding:'utf8'}));
  return {marks,frames:frames.map((frame,index)=>({...frame,labels:pixels[index]}))};
}
