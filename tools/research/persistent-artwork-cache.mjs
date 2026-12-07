// Warm-reload feasibility study using the real renderer's artwork verification.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {normalizeRule} from '../../extension/rules.js';
import {closeBrowser,launchBrowser,root,until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity,expectedRendererIdentity,initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';

const directory = path.join(root,'research-artifacts/diagnostics/persistent-artwork-'+Date.now());
const reverse = process.argv.includes('--reverse');
const copy = path.join(directory,'extension');
await mkdir(directory,{recursive:true});
await cp(path.join(root,'extension'),copy,{recursive:true});
const file = path.join(copy,'website-theme.js');
const source = (await readFile(file,'utf8')).replaceAll('\r\n','\n');
const body = '    const { data, type } = resource;\n    let decoder;';
const end = '  requestPreset();\n})();';
assert.equal(source.split(body).length,2);
assert.equal(source.split(end).length,2);
const renderer = source.replace(body,'    return verifyArtworkBytes(resource, crossOrigin);\n  }\n\n'+
  '  async function verifyArtworkBytes(resource, crossOrigin) {\n'+body)
  .replace(end,'  globalThis.runPersistentArtwork = ('+runPersistentArtwork.toString()+');\n'+end);
new Function(renderer);
await writeFile(file,renderer);
const expected = await expectedRendererIdentity();
expected.initialized.renderer = initializerFingerprint(renderer,'nativeDarkModeWebsiteTheme');

// This is injected into a copied isolated renderer. It runs sequentially on a
// fixed fixture after activation and uses real extension storage on reload.
async function runPersistentArtwork({scope,mode,assets,keys,thresholdMs}) {
  const key = id => 'research:artwork:v1:'+id;
  const policyKey = id => 'research:artwork-policy:v1:'+id;
  const storage = chrome.storage.local;
  if (mode==='bytes') {
    const perScope = Object.fromEntries(await Promise.all(keys.map(async id=>[id,await storage.getBytesInUse(key(id))])));
    return {perScope,total:await storage.getBytesInUse(keys.map(key))};
  }
  if (mode==='clear' || mode==='never') {
    if (mode==='never') await storage.set({[policyKey(scope)]:true});
    await storage.remove(key(scope));
    return;
  }
  const started = performance.now();
  const stored = mode==='automatic' ? await storage.get([key(scope),policyKey(scope)]) : {};
  const readMs = performance.now()-started;
  const never = stored[policyKey(scope)]===true;
  const state = stored[key(scope)] ?? {expensiveVisits:0};
  const useHashes = mode==='automatic' && !never && state.expensiveVisits>=1;
  const entries = {};
  const results = [];
  let hits=0, misses=0, verifyMs=0, reusableVerifyMs=0, hashMs=0, fetchMs=0;
  for (const url of assets) {
    let start = performance.now();
    const resource = await readImageResource(url,'same-origin');
    fetchMs += performance.now()-start;
    if (!resource) throw Error('Expected a readable fixture resource');
    let digest;
    if (useHashes) {
      start = performance.now();
      digest = resource.type+':'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',resource.data)),
        byte=>byte.toString(16).padStart(2,'0')).join('');
      hashMs += performance.now()-start;
    }
    if (digest && Object.hasOwn(state.entries ?? {},digest)) {
      hits++;
      entries[digest] = state.entries[digest];
      results.push(entries[digest]);
    } else {
      misses++;
      start = performance.now();
      const value = await verifyArtworkBytes(resource,false);
      const elapsed = performance.now()-start;
      verifyMs += elapsed;
      if (value) reusableVerifyMs += elapsed;
      if (digest && value) entries[digest] = value;
      results.push(value);
    }
  }
  const elapsedMs = performance.now()-started;
  let writeMs = 0;
  if (mode==='automatic' && !never && (hits || reusableVerifyMs>=thresholdMs)) {
    const next = {expensiveVisits:Math.min(2,state.expensiveVisits+1)};
    if (next.expensiveVisits===2) next.entries = entries;
    if (!state.entries || misses) {
      const start = performance.now();
      await storage.set({[key(scope)]:next});
      writeMs = performance.now()-start;
    }
  }
  return {elapsedMs,readMs,hashMs,fetchMs,verifyMs,reusableVerifyMs,writeMs,hits,misses,never,results};
}

const expensiveAssets = Array.from({length:32},(_,i)=>'/asset/'+i+'.svg');
const simpleAsset = '/asset/simple.svg';
let modified = false;
let requests = 0;
const server = createServer((request,response)=>{
  if (request.url === '/catalogue' || request.url === '/simple' || request.url === '/unsupported') {
    response.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'})
      .end('<!doctype html><meta charset="utf-8"><title>Persistent artwork cache control</title><p>Artwork cache workload</p>');
    return;
  }
  const url = new URL(request.url,'http://127.0.0.1');
  const position = request.url === simpleAsset ? -1 : expensiveAssets.indexOf(url.pathname);
  if (position===-1 && request.url!==simpleAsset) { response.writeHead(404).end(); return; }
  requests++;
  const paths = Array.from({length:position<0 ? 1 : 320},(_,i)=>
    `<path d="M${i%256} ${(position+i)%256}h4v4h-4z" fill="#222222"/>`).join('');
  const body = url.searchParams.has('unsupported') ? paths+'<text x="12" y="12">Unsupported</text>' :
    position===0 && modified ? '<text x="12" y="12">Replacement</text>' : paths;
  response.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'public, max-age=3600'})
    .end('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">'+body+'</svg>');
});
await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:'+server.address().port;
const scope = (route,kind) => normalizeRule({url:origin+route,scope:kind}).id;
const siteScope = scope('','website'), pathScope = scope('/catalogue','section'), simpleScope = scope('/simple','section');
const unsupportedScope = scope('/unsupported','section');
const keys = [siteScope,pathScope,simpleScope,unsupportedScope];
const report = {status:'running',reverse,thresholdMs:8,source:await sourceHashes(),trials:[]};
let browser,page;
try {
  browser = await launchBrowser(undefined,{extensionDirectory:copy});
  report.browser = browser.version.product;
  await browser.rule(origin+'/catalogue','chromium');
  await browser.rule(origin+'/simple','chromium');
  await browser.rule(origin+'/unsupported','chromium');
  page = await browser.open('about:blank');
  const expensive = expensiveAssets.map(asset=>origin+asset);
  const simple = [origin+simpleAsset];
  const instances = new Set();
  async function command(options) {
    return (await browser.inRendererWorld(page,function(args) {
      return runPersistentArtwork(args);
    },[{keys,thresholdMs:report.thresholdMs,...options}]))[0].result;
  }
  async function visit(label,mode,scope,route='/catalogue',assets=expensive) {
    const countBefore = requests;
    await page.send('Page.navigate',{url:origin+route});
    const identity = await until(async()=>{
      const match = compareRendererIdentity(expected,await browser.rendererIdentity(page));
      return match.status==='match' && match.observed.preset==='chromium' &&
        !instances.has(match.observed.instanceId) &&
        await page.evaluate(`location.pathname===${JSON.stringify(route)} && document.readyState==='complete'`) && match;
    },'fixture navigation and renderer identity');
    instances.add(identity.observed.instanceId);
    const data = await command({mode,scope,assets});
    const row = {label,mode,scope,requests:requests-countBefore,...data};
    assert.equal(row.hits+row.misses,assets.length);
    report.trials.push(row);
    console.log(JSON.stringify({label,hits:row.hits,verifyMs:row.verifyMs,elapsedMs:row.elapsedMs,requests:row.requests}));
    return row;
  }
  const prime = await visit('prime-http','bypass',pathScope);
  assert.ok(prime.results.every(value=>value?.kind==='svg'));
  await visit('simple-first','automatic',simpleScope,'/simple',simple);
  await visit('simple-repeat','automatic',simpleScope,'/simple',simple);
  assert.equal((await command({mode:'bytes'})).total,0,'Cheap fixture must stay uncached');
  for (const label of ['unsupported-first','unsupported-repeat']) {
    const row = await visit(label,'automatic',unsupportedScope,'/unsupported',expensive.map(url=>url+'?unsupported'));
    assert.ok(row.results.every(value=>value===null));
    assert.equal(row.reusableVerifyMs,0);
    assert.equal((await command({mode:'bytes'})).perScope[unsupportedScope],0,'Unsupported work must not admit a scope');
  }
  const first = await visit('automatic-first','automatic',pathScope);
  assert.equal(first.hits,0);
  const second = await visit('automatic-repeat','automatic',pathScope);
  assert.equal(second.hits,0);
  report.initialBytes = await command({mode:'bytes'});
  for (let pair=0;pair<6;pair++) {
    for (const mode of pair%2===Number(reverse) ? ['bypass','automatic'] : ['automatic','bypass']) {
      const row = await visit('pair-'+(pair+1),mode,pathScope);
      assert.equal(row.requests,0,'HTTP cache must be equally warm in both arms');
      assert.equal(row.hits,mode==='automatic' ? expensive.length : 0);
      assert.deepEqual(row.results,prime.results);
    }
  }
  assert.deepEqual(await command({mode:'bytes'}),report.initialBytes,'Warm visits must replace or reuse, never grow');
  await visit('website-first','automatic',siteScope);
  await visit('website-repeat','automatic',siteScope);
  report.bytesWithWebsite = await command({mode:'bytes'});
  await command({mode:'clear',scope:siteScope});
  assert.deepEqual(await command({mode:'bytes'}),report.initialBytes,'Clear website entry must leave the separate path entry intact');
  // The test changes the response at the same URL. Reset only HTTP caching
  // here so force-cache fetches the replacement bytes on the next visit.
  modified = true;
  await page.send('Network.clearBrowserCache');
  const changed = await visit('same-url-replacement','automatic',pathScope);
  assert.equal(changed.hits,expensive.length-1);
  assert.equal(changed.results[0],null);
  assert.deepEqual(changed.results.slice(1),prime.results.slice(1));
  const fresh = await visit('replacement-reference','bypass',pathScope);
  assert.deepEqual(changed.results,fresh.results);
  await command({mode:'never',scope:pathScope});
  for (const label of ['never-first','never-repeat']) {
    const row = await visit(label,'automatic',pathScope);
    assert.equal(row.never,true);
    assert.equal(row.hits,0);
    assert.deepEqual(row.results,fresh.results);
    assert.equal((await command({mode:'bytes'})).total,0);
  }
  report.bytesAfterNever = await command({mode:'bytes'});
  report.status = 'complete';
} catch (error) {
  report.status = 'incomplete';
  report.error = error.message;
  throw error;
} finally {
  try { report.cleanup = await closeBrowser(browser); }
  catch (error) { report.status = 'incomplete'; report.cleanup = error.cleanup; throw error; }
  finally {
    await new Promise((resolve,reject)=>server.close(error=>error ? reject(error) : resolve()));
    report.end = await sourceHashes();
    await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
    console.log(directory);
    assert.deepEqual(report.end,report.source);
  }
}
