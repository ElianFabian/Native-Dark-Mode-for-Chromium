// Integrated warm-reload comparison on the renderer's real artwork paint path.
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
const pilot = process.argv.includes('--pilot');
const filmstrip = process.argv.includes('--filmstrip');
const liveCoverage = process.argv.includes('--live-coverage');
assert.ok(!liveCoverage || !pilot && !filmstrip,'Live coverage stores aggregate results only');
const count = 32;
const directory = path.join(root,'research-artifacts/diagnostics/persistent-artwork-paint-'+Date.now());
const copy = path.join(directory,'extension');
await mkdir(directory,{recursive:true});
await cp(path.join(root,'extension'),copy,{recursive:true});
const file = path.join(copy,'website-theme.js');
const original = (await readFile(file,'utf8')).replaceAll('\r\n','\n');
const anchor = '    const { data, type } = resource;\n    let decoder;';
const resourceStart = "    const resource = await readImageResource(source, crossOrigin ? 'cors' : 'same-origin');\n    if (!resource) return false;";
const init = '  requestPreset();\n})();';
assert.equal(original.split(anchor).length,2);
assert.equal(original.split(init).length,2);
const atVerifier = original.indexOf('  async function checkStaticArtwork(source)');
assert.ok(atVerifier>0 && original.indexOf(resourceStart,atVerifier)>atVerifier);
const verifier = original.slice(atVerifier).replace(resourceStart,[
  "    const resource = await readImageResource(source, crossOrigin ? 'cors' : 'same-origin');",
  '    artworkPaintCache.read(crossOrigin,resource);',
  '    if (!resource) return false;'
].join('\n')).replace(anchor,[
  '    return artworkPaintCache.verify(resource, crossOrigin);',
  '  }',
  '',
  '  async function verifyArtworkBytes(resource, crossOrigin) {',
  anchor
].join('\n'));
const renderer = (original.slice(0,atVerifier)+verifier)
  .replace(init,'  const artworkPaintCache = ('+createProbe.toString()+')(verifyArtworkBytes);\n'+init);
new Function(renderer);
await writeFile(file,renderer);
const expected = await expectedRendererIdentity();
expected.initialized.renderer = initializerFingerprint(renderer,'nativeDarkModeWebsiteTheme');

function createProbe(verifyArtwork) {
  const mode = new URLSearchParams(location.search).get('cache');
  const key = 'research:artwork-paint:v1:'+location.host+location.pathname;
  const entries = {};
  const facts = {hits:0,misses:0,verifyMs:0,hashMs:0};
  const coverage = {sameOriginReads:0,crossOriginReads:0,unreadable:0,reusable:0,reusableVerifyMs:0,crossOriginVerifyMs:0};
  let stored;
  const probe = {
    read(crossOrigin,resource) {
      coverage[crossOrigin ? 'crossOriginReads' : 'sameOriginReads']++;
      if (!resource) coverage.unreadable++;
    },
    async verify(resource, crossOrigin) {
      let digest, sourceEntries;
      if (!crossOrigin && (mode==='warm' || mode==='seed')) {
        const begin = performance.now();
        digest = resource.type+':'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',resource.data)),
          byte=>byte.toString(16).padStart(2,'0')).join('');
        facts.hashMs += performance.now()-begin;
        if (mode==='warm') {
          stored ??= chrome.storage.local.get(key).then(result=>result[key] ?? {});
          sourceEntries = await stored;
        }
      }
      if (sourceEntries && Object.hasOwn(sourceEntries,digest)) {
        facts.hits++;
        return sourceEntries[digest];
      }
      facts.misses++;
      const start = performance.now();
      const result = await verifyArtwork(resource,crossOrigin);
      const elapsed = performance.now()-start;
      facts.verifyMs += elapsed;
      if (crossOrigin) coverage.crossOriginVerifyMs += elapsed;
      else if (result) {
        coverage.reusable++;
        coverage.reusableVerifyMs += elapsed;
        if (mode==='seed') entries[digest] = result;
      }
      return result;
    },
    async finish() {
      if (mode==='seed') await chrome.storage.local.set({[key]:entries});
      return {...facts,...coverage,bytes:await chrome.storage.local.getBytesInUse(key)};
    }
  };
  globalThis.finishArtworkPaintCache = probe.finish;
  return probe;
}

const [solid,mixed] = await Promise.all(['solid-artwork.svg','multicolor-artwork.svg']
  .map(name=>readFile(path.join(root,'fixtures',name),'utf8')));
let requests=0;
const server = createServer((request,response)=>{
  if (request.url.startsWith('/artwork?')) {
    const images = Array.from({length:count},(_,i)=>
      `<a href="#logo-${i}"><img class="positive" width="160" height="56" src="/logo/${i}.svg" alt="Logo ${i}"></a>`).join('');
    response.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end(`<!doctype html>
      <meta charset="utf-8"><style>body{margin:24px;background:white;color:#111}
      main{display:grid;grid-template-columns:repeat(8,160px);gap:8px}img{display:block}</style>
      <main>${images}<a href="#mixed"><img id="mixed" width="160" height="56" src="/mixed.svg" alt="Mixed"></a></main>`);
    return;
  }
  const logo = /^\/logo\/(\d+)\.svg$/.exec(request.url);
  if (!logo && request.url!=='/mixed.svg') { response.writeHead(404).end(); return; }
  const paths = logo && Array.from({length:300},(_,i)=>`<path d="M${161+i} ${logo[1]}h1v1z" fill="#02303a"/>`).join('');
  requests++;
  response.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'public,max-age=3600'})
    .end(logo ? solid.replace('</svg>',paths+'</svg>') : mixed);
});
if (!liveCoverage) await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
const origin = server.listening ? 'http://127.0.0.1:'+server.address().port : undefined;
const report = {status:'running',source:await sourceHashes(),trials:[],reverse,filmstrip,liveCoverage};
let browser,page,trace;
try {
  browser = await launchBrowser(undefined,{extensionDirectory:copy});
  report.browser = browser.version.product;
  page = await browser.open('about:blank');
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await page.send('Page.bringToFront');
  if (liveCoverage) await measureLiveCoverage();
  else await measureFixedPaint();
  report.status = report.trials.some(row=>row.error) ? 'partial' : 'complete';
} catch (error) {
  report.status = 'incomplete';
  report.error = error.message;
  throw error;
} finally {
  trace?.close();
  try { report.cleanup = await closeBrowser(browser); }
  catch (error) { report.status = 'incomplete'; report.cleanup = error.cleanup; throw error; }
  finally {
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    report.end = await sourceHashes();
    await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
    console.log(directory);
    assert.deepEqual(report.end,report.source);
  }
}

async function measureFixedPaint() {
  await browser.rule(origin+'/artwork','chromium');
  if (filmstrip) trace = await connectTrace(browser,
    'benchmark,cc,blink.user_timing,devtools.timeline,disabled-by-default-devtools.screenshot',page);
  // The same page script observes both arms. The two times report the rAF
  // samples that first see a themed canvas and the artwork's settled tint.
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    if (window===top) {
      performance.mark('artwork-navigation');
      requestAnimationFrame(function sample() {
      if (!document.body) { requestAnimationFrame(sample); return; }
      const images=Array.from(document.querySelectorAll('img.positive'));
      const tinted=images.filter(img=>img.complete && img.naturalWidth && getComputedStyle(img).filter!=='none').length;
      const now=performance.now();
      const timing=window.artworkTiming ??= {};
      if (getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes') timing.theme ??= now;
      if (tinted) timing.first ??= now;
      if (tinted===${count}) timing.all ??= now;
      else requestAnimationFrame(sample);
      });
    }
  `});
  let previousInstance, reference;
  async function visit(mode) {
    const before = requests;
    if (trace && mode!=='seed') await trace.start();
    await page.send('Page.navigate',{url:origin+'/artwork?cache='+mode});
    const timing = await until(()=>page.evaluate('window.artworkTiming?.all && window.artworkTiming').catch(()=>false),
      'all positive logos visibly tinted in a frame callback');
    const identity = compareRendererIdentity(expected,await browser.rendererIdentity(page));
    assert.equal(identity.status,'match');
    assert.equal(identity.observed.preset,'chromium');
    assert.notEqual(identity.observed.instanceId,previousInstance);
    previousInstance = identity.observed.instanceId;
    const stats = (await browser.inRendererWorld(page,function() { return finishArtworkPaintCache(); }))[0].result;
    const paint = await page.evaluate(`[...document.images].map(i=>{
      const style=getComputedStyle(i),box=i.getBoundingClientRect();
      return [style.filter,style.backgroundColor,box.x,box.y,box.width,box.height];
    })`);
    assert.equal(paint.at(-1)[0],'none','Multicolor control must preserve authored inks');
    const shot = Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64');
    const screenshot = decodeScreenshotPng(shot).pixels;
    if (!reference) reference = {paint,screenshot};
    assert.deepEqual(paint,reference.paint,'Settled computed paint or geometry changed');
    assert.ok(screenshot.equals(reference.screenshot),'Settled screenshot pixels changed');
    const row = {mode,requests:requests-before,timing,...stats};
    if (trace && mode!=='seed') {
      await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      row.presented = readPresentedArtwork(await trace.stop(),paint,shot);
    }
    report.trials.push(row);
    console.log(JSON.stringify(row));
    return row;
  }
  const seed = await visit('seed');
  assert.ok(seed.misses>=count && seed.bytes>0);
  for (let pair=0;pair<(pilot ? 1 : filmstrip ? 3 : 6);pair++) {
    for (const mode of pair%2===Number(reverse) ? ['bypass','warm'] : ['warm','bypass']) {
      const row = await visit(mode);
      assert.equal(row.requests,0,'HTTP cache must be warm in both arms');
      if (mode==='warm') assert.ok(row.hits>=count && row.misses===0);
      else assert.equal(row.hits,0);
    }
  }
}

async function measureLiveCoverage() {
  const targets = [
    {name:'Amazon.es',url:'https://www.amazon.es/?language=es_ES',selector:'#nav-belt',footer:false},
    {name:'Gradle Plugin Portal',url:'https://plugins.gradle.org/',selector:'footer',footer:true},
    {name:'JitPack',url:'https://jitpack.io/',selector:'input,footer',footer:true}
  ];
  const sample = async () => (await browser.inRendererWorld(page,function() {
    return finishArtworkPaintCache();
  }))[0].result;
  for (const {name,url,selector,footer} of targets) {
    await browser.rule(url,'chromium');
    for (let visit=1;visit<=2;visit++) {
      const row = {site:name,visit};
      report.trials.push(row);
      try {
        await page.send('Page.navigate',{url});
        await until(()=>page.evaluate(`location.hostname===${JSON.stringify(new URL(url).hostname)} &&
          document.querySelector(${JSON.stringify(selector)}) !== null && document.images.length>0 &&
          performance.now()>=5000 &&
          getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes'`
        ).catch(()=>false),'public document and active theme',14000);
        const identity = compareRendererIdentity(expected,await browser.rendererIdentity(page));
        assert.equal(identity.status,'match');
        assert.equal(identity.observed.preset,'chromium');
        row.startup = await sample();
        row.startupAtMs = await page.evaluate('performance.now()');
        if (footer) {
          await page.evaluate('new Promise(resolve=>{scrollTo(0,document.documentElement.scrollHeight);setTimeout(resolve,1000)})');
          row.afterFooter = await sample();
        }
        assert.equal(row.startup.bytes,0);
        if (footer) assert.equal(row.afterFooter.bytes,0);
      } catch (error) {
        row.error=error.message.slice(0,160);
      }
      console.log(JSON.stringify(row));
    }
  }
  assert.ok(report.trials.some(row=>row.startup && !row.error),'No valid public artwork observation');
}

function readPresentedArtwork(events,paint,settled) {
  const anchor = events.find(e=>e.name==='artwork-navigation' && e.args?.data?.navigationId);
  assert.ok(anchor,'Missing artwork navigation marker');
  const frames = matchFilmstrip(events,anchor).filter(frame=>frame.presentedMs!==null);
  const points = paint.slice(0,count).map(([, ,x,y])=>[x+28,y+28]);
  const python = `
import base64, io, json, sys
from PIL import Image
d=json.load(sys.stdin)
def load(raw): return Image.open(io.BytesIO(base64.b64decode(raw))).convert('RGB')
def near(a,b): return max(abs(x-y) for x,y in zip(a,b)) <= 12
reference=load(d['settled'])
body=reference.getpixel((8,8))
points=d['points']
inks=[reference.getpixel(tuple(p)) for p in points]
assert all(not near(ink,body) for ink in inks)
result=[]
for frame in d['frames']:
 image=load(frame['snapshot'])
 if not near(image.getpixel((round(8*image.width/reference.width),round(8*image.height/reference.height))),body): continue
 colors=[image.getpixel((round(x*image.width/reference.width),round(y*image.height/reference.height))) for x,y in points]
 result.append([frame['presentedMs'],sum(near(a,b) for a,b in zip(colors,inks))])
print(json.dumps(result))
`;
  const seen = JSON.parse(execFileSync('python',['-c',python],{
    input:JSON.stringify({frames,points,settled:settled.toString('base64')}),encoding:'utf8'
  }));
  assert.ok(seen.some(([,ready])=>ready===count),'No presented frame with all correct artwork pixels');
  return {frames:seen.length,firstMs:Math.min(...seen.filter(([,ready])=>ready>0).map(([time])=>time)),
    allMs:Math.min(...seen.filter(([,ready])=>ready===count).map(([time])=>time))};
}
