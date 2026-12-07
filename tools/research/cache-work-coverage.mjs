// Measure real image work that could be a candidate for a broader persistent cache.
import assert from 'node:assert/strict';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {closeBrowser,launchBrowser,root,until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity,expectedRendererIdentity,initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {startServer} from '../../scripts/dev/diagnostics/server.mjs';
import {compareStyleVisits,instrumentStyleRevisit} from './style-revisit-audit.mjs';
import {instrumentSignaturePhases} from './signature-phase-audit.mjs';
import {instrumentSignatureUse} from './signature-use-audit.mjs';
import {instrumentComputedStyleReuse,instrumentIdleGroupSize,instrumentSignaturePacking} from './signature-packing.mjs';
import {instrumentSampleInvalidation} from './sample-invalidation-audit.mjs';

const live = process.argv.includes('--live');
const sampleInvalidation = process.argv.includes('--sample-invalidation');
const styleRevisit = process.argv.includes('--style-revisit');
const signaturePhases = process.argv.includes('--signature-phases');
const signaturePacking = process.argv.includes('--signature-packing');
const styleReuse = process.argv.includes('--style-object-reuse');
const idleGroups = process.argv.includes('--idle-groups');
const idleBoundaries = process.argv.includes('--idle-boundaries');
assert.ok(!idleBoundaries || live && idleGroups,'--idle-boundaries requires live idle group diagnostics');
const groupAncestry = process.argv.includes('--group-ancestry');
const groupParentControl = process.argv.includes('--group-parent-control');
assert.ok(!groupParentControl || groupAncestry,'--group-parent-control requires --group-ancestry');
assert.ok(!groupAncestry || idleGroups && !live,'--group-ancestry requires a local --idle-groups run');
assert.ok([idleGroups,signaturePacking,styleReuse].filter(Boolean).length<=1,'Compare one signature-work candidate at a time');
const signatureComparison = signaturePacking || styleReuse;
const fixedScan = idleGroups && !groupAncestry || signatureComparison;
const signatureUse = idleGroups || signatureComparison || process.argv.includes('--signature-use');
assert.ok(!signatureUse || !signaturePhases && !styleRevisit && !process.argv.includes('--signature-replay'),
  'Measure signature use in a separate run from other signature probes');
const compareGeometryOrder = process.argv.includes('--geometry-order');
const checkBackdropReuse = process.argv.includes('--signature-backdrop');
assert.ok(!compareGeometryOrder || signaturePhases,'--geometry-order requires --signature-phases');
assert.ok(!checkBackdropReuse || signaturePhases && !compareGeometryOrder,
  '--signature-backdrop requires --signature-phases and a separate run from --geometry-order');
assert.ok(!signaturePhases || !styleRevisit && !process.argv.includes('--signature-replay'),
  'Measure signature phases in a separate run from signature replay and style revisit');
const repeatHome = process.argv.includes('--repeat-home');
assert.ok(!repeatHome || live && styleRevisit,'--repeat-home requires --live and --style-revisit');
assert.ok(!styleRevisit || !process.argv.some(flag=>['--signature-replay','--denial-reuse'].includes(flag)),
  'Style revisit measures the ordinary renderer in a separate run');
const thumbnailBytes = process.argv.includes('--thumbnail-bytes');
const signatureReplay = process.argv.includes('--signature-replay');
const denialReuse = process.argv.includes('--denial-reuse');
const pixelReuse = process.argv.includes('--pixel-reuse') || denialReuse;
const reverse = process.argv.includes('--reverse');
const inkSnapshot = process.argv.includes('--ink-snapshot');
const labelReuse = process.argv.includes('--label-reuse') || inkSnapshot;
const directory = path.join(root,'research-artifacts/diagnostics/cache-work-coverage-'+Date.now());
const extensionDirectory = path.join(directory,'extension');
await mkdir(directory,{recursive:true});
await cp(path.join(root,'extension'),extensionDirectory,{recursive:true});
const file = path.join(extensionDirectory,'website-theme.js');
const source = (await readFile(file,'utf8')).replaceAll('\r\n','\n');
const observed = styleRevisit ? instrumentStyleRevisit(source) :
  signaturePhases ? instrumentSignaturePhases(source,{checkBackdropReuse}) :
  signaturePacking ? instrumentSignaturePacking(instrumentSignatureUse(source)) :
  styleReuse ? instrumentComputedStyleReuse(instrumentSignatureUse(source)) :
  idleGroups ? instrumentIdleGroupSize(instrumentSignatureUse(source),
    {traceAncestry:groupParentControl,auditBoundaries:idleBoundaries}) :
  signatureUse ? instrumentSignatureUse(source) : source;
const renderer = instrument(sampleInvalidation ? instrumentSampleInvalidation(observed) : observed);
new Function(renderer);
await writeFile(file,renderer);
const expected = await expectedRendererIdentity();
expected.initialized.renderer = initializerFingerprint(renderer,'nativeDarkModeWebsiteTheme');

function createProbe(auditReuse, auditThumbnails, auditSignatures, auditPixels) {
  const paths = {};
  const resourceReads = {completed:0,readable:0,bytes:0};
  const contrastReuse = {sampled:0,repeated:0,workMs:0,repeatedWorkMs:0,keyMs:0,mismatches:0,limited:0};
  const inkSnapshots = {eligible:0,matches:0,mismatches:0,originalMs:0,candidateMs:0};
  const seenContrast = new Map();
  const thumbnails = [];
  const signatureReads = {};
  const readbacks = {images:0,first:0,exactRepeats:0,changedRepeats:0,repeatedDenials:0,repeatedMs:0,
    exactRepeatMs:0,denialMs:0,sharedSources:0,sharedExact:0,sharedMs:0,boundedOut:0};
  const seenPixels = new WeakMap();
  const seenSources = new Map();
  let tainted = new WeakMap();
  const denials = {securityErrors:0,skipped:0,loadClears:0};
  const reuseDenials = new URLSearchParams(location.search).has('ndmDenialCacheStudy');
  const eligible = image => image instanceof HTMLImageElement && image.crossOrigin===null &&
    image.complete && image.currentSrc && /^https?:/.test(image.currentSrc) && new URL(image.currentSrc).origin!==location.origin;
  function timing(name) { return paths[name] ??= {calls:0,completed:0,results:0,ms:0}; }
  function finish(row,start,result) {
    row.completed++;
    row.ms += performance.now()-start;
    if (result) row.results++;
  }
  return {
    sync(name,run) {
      const row = timing(name), start = performance.now();
      row.calls++;
      const result = run();
      finish(row,start,result);
      return result;
    },
    async async(name,run) {
      const row = timing(name), start = performance.now();
      row.calls++;
      const result = await run();
      finish(row,start,result);
      if (name==='readImageResource') {
        resourceReads.completed++;
        if (result) {
          resourceReads.readable++;
          resourceReads.bytes += result.data.byteLength;
        }
      }
      return result;
    },
    contrast(sample,options) {
      const verify = globalThis.nativeDarkModeImageTextContrast;
      if (!verify) return null;
      if (!auditReuse || !sample?.colors?.length) return verify(sample,options);
      contrastReuse.sampled++;
      let start = performance.now();
      // This is the pure color decision. Word geometry, inherited ink reads,
      // image decoding and fallback paint still run exactly as in production.
      const key = JSON.stringify([sample.colors,sample.weights,sample.method,options]);
      contrastReuse.keyMs += performance.now()-start;
      const hit = seenContrast.has(key);
      start = performance.now();
      const result = verify(sample,options);
      const ms = performance.now()-start;
      contrastReuse.workMs += ms;
      if (hit) {
        contrastReuse.repeated++;
        contrastReuse.repeatedWorkMs += ms;
        if (seenContrast.get(key)!==JSON.stringify(result)) contrastReuse.mismatches++;
      } else if (seenContrast.size<256 && key.length<=128*1024) {
        seenContrast.set(key,JSON.stringify(result));
      } else contrastReuse.limited++;
      return result;
    },
    compareInk(snapshot,parse,run) {
      const start = performance.now();
      const actual = run();
      if (snapshot===undefined) return actual;
      inkSnapshots.eligible++;
      inkSnapshots.originalMs += performance.now()-start;
      const begin = performance.now();
      const predicted = parse(snapshot);
      const same = actual===predicted || Boolean(actual && predicted && actual.every((value,i)=>value===predicted[i]));
      inkSnapshots.candidateMs += performance.now()-begin;
      if (same) inkSnapshots.matches++;
      else inkSnapshots.mismatches++;
      return actual;
    },
    async thumbnail(resource,width,height,decode) {
      const started = performance.now();
      const pixels = await decode();
      const decodeMs = performance.now()-started;
      if (pixels) {
        const begin = performance.now();
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',resource.data));
        thumbnails.push({key:JSON.stringify([resource.type,width,height,btoa(String.fromCharCode(...hash))]),
          decodeMs,hashMs:performance.now()-begin,pixels:pixels.byteLength});
      }
      return pixels;
    },
    compareSignature(kind,before,eligibility,read) {
      const start = performance.now();
      const after = read();
      const ms = performance.now()-start;
      const row = signatureReads[kind] ??= {
        postReads:0,postMs:0,repeated:0,repeatedMs:0,changed:0,ordinary:0,ordinaryMs:0,ordinaryChanged:0,changedLabels:0
      };
      row.postReads++;
      row.postMs += ms;
      if (before!==undefined) {
        row.repeated++;
        row.repeatedMs += ms;
        if (after!==before) {
          row.changed++;
          if (eligibility.labelChanged) row.changedLabels++;
        }
        if (eligibility.ordinary && !eligibility.labelChanged) {
          row.ordinary++;
          row.ordinaryMs += ms;
          if (after!==before) row.ordinaryChanged++;
        }
      }
      return after;
    },
    pixels(image,width,height,draw) {
      const start = performance.now();
      const pixels = draw();
      const ms = performance.now()-start;
      if (!(image instanceof HTMLImageElement) || !image.complete || !image.currentSrc) return pixels;
      readbacks.images++;
      const key = JSON.stringify([image.currentSrc,image.crossOrigin,width,height,image.naturalWidth,image.naturalHeight]);
      const existing = seenPixels.get(image);
      const same = other => pixels===other ||
        Boolean(pixels && other && pixels.length===other.length && pixels.every((value,i)=>value===other[i]));
      const shared = seenSources.get(key);
      if (existing?.key===key) {
        readbacks.repeatedMs += ms;
        if (!existing.pixels && !pixels) {
          readbacks.repeatedDenials++;
          readbacks.denialMs += ms;
        } else if (same(existing.pixels)) {
          readbacks.exactRepeats++;
          readbacks.exactRepeatMs += ms;
        } else readbacks.changedRepeats++;
      } else {
        readbacks.first++;
        if (pixels && shared) {
          readbacks.sharedSources++;
          if (same(shared)) {
            readbacks.sharedExact++;
            readbacks.sharedMs += ms;
          }
        }
      }
      if (seenSources.size<128 || seenSources.has(key)) {
        seenPixels.set(image,{key,pixels});
        seenSources.set(key,pixels);
      } else readbacks.boundedOut++;
      return pixels;
    },
    forgetDenial(image) { if (tainted.delete(image)) denials.loadClears++; },
    resetDenials() { tainted = new WeakMap(); },
    recordDenial(image,error) {
      if (error.name!=='SecurityError') return;
      denials.securityErrors++;
      if (reuseDenials && eligible(image)) tainted.set(image,image.currentSrc);
    },
    knownDenial(image) {
      if (!reuseDenials || !tainted.has(image) || !eligible(image) || tainted.get(image)!==image.currentSrc) return false;
      denials.skipped++;
      return true;
    },
    read() { return {paths,resourceReads,...(auditReuse ? {contrastReuse} : {}),
      ...(inkSnapshots.eligible ? {inkSnapshots} : {}),...(auditThumbnails ? {thumbnails} : {}),
      ...(auditSignatures ? {signatureReads} : {}),...(auditPixels ? {readbacks,denials} : {})}; }
  };
}

function instrument(source) {
  const wrappers = [];
  for (const [kind,names] of [
    ['sync',['artworkPixels','artworkLosesContrast','sampledImageLabelPaint','overlayColors','sampleSignature','originalImageLabelInk','readSourceImageInk']],
    ['async',['readImageResource','checkStaticArtwork','overlayThumbnail','sampleStaticBackground','contentSpriteDocument']]
  ]) {
    for (const name of names) {
      const token = 'function '+name+'(';
      assert.equal(source.split(token).length,2,token);
      source = source.replace(token,'function coverageOriginal_'+name+'(');
      const call = `coverageProbe.${kind}('${name}',()=>coverageOriginal_${name}(...args))`;
      if (inkSnapshot && name==='originalImageLabelInk') {
        wrappers.push(`  function originalImageLabelInk(...args) {
    const snapshot = sheet.disabled && inspectingElement===args[0] ? authoredPaint.get(args[0])?.webkitTextFillColor : undefined;
    return coverageProbe.compareInk(snapshot,chromiumSrgb,()=>${call});
  }`);
      } else if (pixelReuse && name==='artworkPixels') {
        wrappers.push(`  function artworkPixels(...args) { return coverageProbe.pixels(...args,()=>${call}); }`);
      } else wrappers.push(`  function ${name}(...args) { return ${call}; }`);
    }
  }
  const init = '  requestPreset();\n})();';
  assert.equal(source.split(init).length,2);
  if (labelReuse) {
    const contrastCall = 'globalThis.nativeDarkModeImageTextContrast?.(';
    assert.ok(source.includes(contrastCall));
    source = source.replaceAll(contrastCall,'coverageProbe.contrast(');
  }
  if (thumbnailBytes) {
    const start = source.indexOf('  async function coverageOriginal_overlayThumbnail(');
    const end = source.indexOf('  function coverageOriginal_overlayColors(',start);
    const decode = '    let bitmap;\n';
    const block = source.slice(start,end);
    assert.ok(start>0 && end>start && block.split(decode).length===2);
    source = source.slice(0,start)+block.replace(decode,[
      '    return coverageProbe.thumbnail(resource,width,height,()=>decodeCoverageThumbnail(resource,width,height));',
      '  }',
      '',
      '  async function decodeCoverageThumbnail(resource,width,height) {',
      '    let bitmap;',
      ''
    ].join('\n'))+source.slice(end);
  }
  if (signatureReplay) source = measureSignatureReplay(source);
  if (denialReuse) {
    const begin = '  function coverageOriginal_artworkPixels(image, width, height) {';
    const failure = "    } catch {\n      // The browser can display an image even when its pixels are inaccessible.";
    const loaded = 'if (event.target instanceof HTMLImageElement) {';
    const disabled = '    if (!next) {\n      observer.disconnect();';
    for (const anchor of [begin,failure,loaded,disabled]) assert.equal(source.split(anchor).length,2);
    source = source.replace(begin,begin+'\n    if (coverageProbe.knownDenial(image)) return null;')
      .replace(failure,failure.replace('catch {','catch (error) {\n      coverageProbe.recordDenial(image,error);'))
      .replace(loaded,loaded+'\n      coverageProbe.forgetDenial(event.target);')
      .replace(disabled,disabled+'\n      coverageProbe.resetDenials();');
  }
  return source.replace(init, [
    '  const coverageProbe = ('+createProbe.toString()+')('+labelReuse+','+thumbnailBytes+','+signatureReplay+','+pixelReuse+');',
    '  globalThis.readCacheWorkCoverage = coverageProbe.read;',
    ...(denialReuse ? ['  globalThis.readCacheWorkPixels = artworkPixels;'] : []),
    ...wrappers,init
  ].join('\n'));
}

function measureSignatureReplay(source) {
  for (const [kind,start,end,loop,store] of [
    ['full','  function paintVisibleSurfaces(','  function collectVisibleSurfaces(','for (const element of targets) {','fullSignatures'],
    ['idle','  function inspectLocal(','  function paintVisibleSurfaces(','for (const element of elements) {','inspectSignatures']
  ]) {
    // inspectLocal has several loops. Its signature comparison identifies
    // the final loop without depending on the earlier sampling setup.
    const left = source.indexOf(start), right = source.indexOf(end,left);
    assert.ok(left>0 && right>left);
    let block = source.slice(left,right);
    const recorded = 'const recorded = '+store+'.get(element);';
    const loopStart = block.lastIndexOf(loop,block.indexOf(recorded));
    assert.ok(loopStart>0 && block.includes(recorded));
    block = block.slice(0,loopStart)+block.slice(loopStart).replace(loop,loop+
      '\n          let signatureBefore, labelBefore;');
    const signature = 'sampleSignature(element, getComputedStyle(element), signatureBackdrops)';
    const precheck = 'recorded !== undefined && '+signature+' === recorded';
    assert.equal(block.split(precheck).length,2);
    block = block.replace(precheck,'recorded !== undefined && (labelBefore = labelImages.get(element), '+
      'signatureBefore = '+signature+') === recorded');
    const save = store+'.set(element, '+signature+')';
    assert.equal(block.split(save).length,2);
    block = block.replace(save,store+'.set(element,coverageProbe.compareSignature('+JSON.stringify(kind)+
      ',signatureBefore,{ordinary:!element.matches("input,select,textarea") && !element.shadowRoot,'+
      'labelChanged:labelBefore!==labelImages.get(element)},()=>'+signature+'))');
    source = source.slice(0,left)+block+source.slice(right);
  }
  return source;
}

const report = {live,sampleInvalidation,styleRevisit,signaturePhases,signatureUse,signaturePacking,styleReuse,idleGroups,compareGeometryOrder,checkBackdropReuse,labelReuse,inkSnapshot,thumbnailBytes,signatureReplay,pixelReuse,denialReuse,reverse,status:'running',source:await sourceHashes(),trials:[]};
let browser,server,assetServer;
try {
  if (!live) server = await startServer();
  if (!live && denialReuse) assetServer = await startServer();
  browser = await launchBrowser(undefined,{extensionDirectory});
  report.browser = browser.version.product;
  const targets = live ? [
    {name:'Amazon.es homepage',url:'https://www.amazon.es/?language=es_ES',selector:'#nav-belt'},
    ...(!labelReuse ? [
      ...(!pixelReuse ? [{name:'Amazon.es search',url:'https://www.amazon.es/s?k=lampara',selector:'.s-main-slot [data-component-type="s-search-result"]'}] : []),
      {name:'BOOTH',url:'https://booth.pm/ja',selector:'main, [role="main"]'}
    ] : [])
  ] : groupAncestry ? [
    {name:'Local inherited paint and carousel',url:server.base+'/fixtures/diagnostics/inline-motion-dependency.html?foreground=ancestor',
      selector:'#ink-state',noImages:true}
  ] : fixedScan ? [
    {name:'Local fixed catalogue',url:server.base+'/fixtures/diagnostics/dynamic-catalogue.html?colors=varied',
      selector:'.card:nth-child(300)',noImages:true}
  ] : signaturePhases || signatureUse ? [
    {name:'Local generated signature control',url:server.base+'/fixtures/diagnostics/signature-invalidation.html',
      selector:'#pseudo',noImages:true}
  ] : [
    {name:'Local Amazon image label',url:server.base+'/fixtures/diagnostics/large-image-label.html',selector:'img'},
    ...(styleRevisit ? [{name:'Local ancestor paint control',
      url:server.base+'/fixtures/diagnostics/inline-motion-dependency.html?foreground=ancestor',
      selector:'#ink-state',ancestorControl:true}] : [])
  ];
  for (const target of repeatHome || sampleInvalidation && live ? targets.slice(0,2) : targets) {
    let priorThumbnails, priorStyles, previousInstance;
    await browser.rule(target.url,'chromium');
    const candidate = idleGroups ? 'wide' : styleReuse ? 'reuse' : 'compact';
    const packingModes = [...(signatureComparison ? ['verify'] : []),'stock','stock',...Array.from({length:4},(_,i)=>
      i%2===Number(reverse) ? ['stock',candidate] : [candidate,'stock']).flat()];
    const visits = fixedScan && !live ? packingModes.length : repeatHome ? 6 : groupParentControl ? 3 : groupAncestry ? 4 :
      live || denialReuse || styleRevisit || compareGeometryOrder ? 2 : 1;
    for (let visit=1;visit<=visits;visit++) {
      const useDenials = denialReuse && (visit===1)===reverse;
      const lateGeometry = compareGeometryOrder && (visit===1)===reverse;
      const packing = signatureComparison ? live ? 'verify' : packingModes[visit-1] : null;
      const wider = groupParentControl ? visit!==1 : groupAncestry ? ([2,3].includes(visit))!==reverse :
        live ? (visit===1)===reverse : packingModes[visit-1]==='wide';
      const groupSize = idleGroups ? wider && !idleBoundaries ? 32 : 16 : null;
      const row = {site:target.name,visit,...(denialReuse ? {useDenials} : {}),
        ...(compareGeometryOrder ? {lateGeometry} : {}),...(packing ? {packing} : {}),...(groupSize ? {groupSize} : {})};
      report.trials.push(row);
      const page = await browser.open('about:blank');
      try {
        await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
        await page.send('Page.bringToFront');
        if (idleGroups && live) await page.send('Performance.enable');
        const expectedUrl = new URL(target.url);
        if (lateGeometry) expectedUrl.searchParams.set('ndmLateGeometry','1');
        if (packing) expectedUrl.searchParams.set(styleReuse ? 'ndmStyleReuse' : 'ndmSignaturePacking',packing);
        if (groupSize) expectedUrl.searchParams.set('ndmIdleGroupSize',String(groupSize));
        if (groupParentControl && visit===3) expectedUrl.searchParams.set('ndmRestoreProbeParent','1');
        if (useDenials) expectedUrl.searchParams.set('ndmDenialCacheStudy','1');
        if (target.ancestorControl && visit===2) expectedUrl.searchParams.set('ndmAncestorDisabled','1');
        await page.send('Page.navigate',{url:expectedUrl.href});
        row.atStartupMs = await until(()=>page.evaluate(`(() => {
          if (location.hostname!==${JSON.stringify(expectedUrl.hostname)} || location.pathname!==${JSON.stringify(expectedUrl.pathname)} ||
            !document.querySelector(${JSON.stringify(target.selector)}) || (${!target.ancestorControl && !target.noImages} && document.images.length===0) ||
            performance.now()<${fixedScan && !live ? 0 : 5000} ||
            getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()!=='yes') return false;
          return performance.now();
        })()`).catch(()=>false),'verified document at startup checkpoint',15000);
        const identity = compareRendererIdentity(expected,await browser.rendererIdentity(page));
        assert.equal(identity.status,'match');
        assert.equal(identity.observed.preset,'chromium');
        assert.notEqual(identity.observed.instanceId,previousInstance,'Each visit must initialize a new renderer');
        previousInstance = identity.observed.instanceId;
        row.identity = identity.status;
        const sample = async () => (await browser.inRendererWorld(page,function() {return readCacheWorkCoverage();}))[0].result;
        const startup = await sample();
        row.startup = summarizeThumbs(startup,priorThumbnails);
        const readInvalidation = async () =>
          (await browser.inRendererWorld(page,function() {return readSampleInvalidation();}))[0].result;
        if (sampleInvalidation) row.sampleInvalidation = await readInvalidation();
        const readPhases = async () => (await browser.inRendererWorld(page,function() {return readSignaturePhases();}))[0].result;
        const readUse = async () => (await browser.inRendererWorld(page,function() {return readSignatureUse();}))[0].result;
        const readIdle = async () => {
          const sizes = (await browser.inRendererWorld(page,function(){return readIdleGroupStats();}))[0].result;
          const {metrics} = await page.send('Performance.getMetrics');
          const included = ['TaskDuration','ScriptDuration','RecalcStyleCount','RecalcStyleDuration','LayoutCount','LayoutDuration','Nodes'];
          return {sizes,browser:Object.fromEntries(metrics.filter(metric=>included.includes(metric.name)).map(metric=>[metric.name,metric.value]))};
        };
        if (signatureUse) row.signatureUse = await readUse();
        if (idleGroups && live) row.idleGroups = await readIdle();
        if (idleBoundaries) {
          row.idleBoundaries = (await browser.inRendererWorld(page,function(){return readIdleBoundaryAudit();}))[0].result;
        }
        if (signaturePhases) {
          row.signaturePhases = await readPhases();
          assert.ok(Object.values(row.signaturePhases.calls).some(row=>row.calls>0),'Signature phase probe had no calls');
        }
        if (styleRevisit) {
          if (target.ancestorControl) {
            assert.equal(await page.evaluate("document.querySelector('#ink-state').getAttribute('aria-disabled')"),visit===2?'true':null);
            row.ancestorInk = await page.evaluate("[...document.querySelectorAll('#ink-state > span')].map(e=>getComputedStyle(e).color)");
          }
          const read = async offset => (await browser.inRendererWorld(page,async start=>readStyleRevisitAudit(start),[offset]))[0].result;
          const current = await read(0);
          assert.ok(current.entries.length,'Style revisit needs classified elements');
          while (current.entries.length<current.total) {
            const batch = await read(current.entries.length);
            assert.ok(batch.entries.length && batch.total===current.total,'Style observations changed after collection stopped');
            current.entries.push(...batch.entries);
          }
          row.styleRevisit = compareStyleVisits(current,priorStyles);
          priorStyles = current;
        } else if (live) {
          const start = await page.evaluate('scrollY');
          if (idleGroups) await page.evaluate(`(()=>{
            const frames = [];
            const watch = at=>{if(frames.length<240){frames.push(at);requestAnimationFrame(watch)}};
            window.ndmIdleGroupFrames = frames;
            requestAnimationFrame(watch);
          })()`);
          await page.send('Input.synthesizeScrollGesture',{x:760,y:600,yDistance:-780,speed:1200,gestureSourceType:'mouse',preventFling:true});
          await until(()=>page.evaluate('scrollY>='+String(start+500)),'wheel gesture moved the document',4000);
          await page.evaluate('new Promise(resolve=>setTimeout(()=>resolve(true),750))');
          const afterScroll = await sample();
          row.afterScroll = summarizeThumbs(afterScroll,priorThumbnails);
          if (sampleInvalidation) row.afterScroll.sampleInvalidation = await readInvalidation();
          if (signaturePhases) row.afterScroll.signaturePhases = await readPhases();
          if (signatureUse) row.afterScroll.signatureUse = await readUse();
          if (idleGroups) {
            row.afterScroll.idleGroups = await readIdle();
            row.afterScroll.frames = await page.evaluate(`(()=>{
              const times = window.ndmIdleGroupFrames;
              const gaps = times.slice(1).map((time,i)=>time-times[i]).sort((a,b)=>a-b);
              return {count:gaps.length,maxMs:gaps.at(-1),p95Ms:gaps[Math.floor((gaps.length-1)*.95)]};
            })()`);
          }
          if (signatureComparison) {
            const verification = (await browser.inRendererWorld(page,function(){return readSignaturePackingVerification();}))[0].result;
            assert.ok(verification.verified>=200,'Live verification must exercise the signature builder');
            assert.equal(verification.mismatches,0,'Candidate and original style reads must agree');
            row.packingVerification = verification;
          }
          if (thumbnailBytes) priorThumbnails = new Set(afterScroll.thumbnails.map(record=>record.key));
        } else if (groupAncestry) {
          const settled = async () => (await browser.inRendererWorld(page,function(){return signaturePackingReady();}))[0].result;
          const readPaint = () => page.evaluate(`[...document.querySelectorAll('.ink-parent span,#ink-state > span,.ink-frame,.ink-control')].map(element=>{
            const style = getComputedStyle(element);
            const line = getComputedStyle(element,'::before');
            const box = element.getBoundingClientRect();
            return [style.color,style.backgroundColor,line.borderRightColor,line.borderRightWidth,
              Math.round(box.width*1000)/1000,Math.round(box.height*1000)/1000];
          })`);
          const motionSettled = () => page.evaluate(`[...document.querySelectorAll('.probe-track')]
            .every(node=>node.getAnimations().every(animation=>animation.playState==='finished'))`);
          await until(settled,'initial inherited paint settled');
          const before = await readPaint();
          if (groupParentControl) {
            row.groupAncestryTrace = (await browser.inRendererWorld(page,function(){return readGroupAncestryTrace();}))[0].result;
            assert.ok(row.groupAncestryTrace.length,'The affected label must be sampled');
          }
          await page.evaluate("document.getElementById('next').click()");
          await until(motionSettled,'carousel moved to disabled state');
          await until(settled,'the disabled labels settled');
          const moved = await readPaint();
          assert.notDeepEqual(moved,before,'The changed inherited ink or generated frame must be observed');
          await page.evaluate("document.getElementById('previous').click()");
          await until(motionSettled,'carousel reset stopped moving');
          await until(settled,'carousel reset settled');
          row.groupPaint = {before,moved,restored:await readPaint()};
        } else if (fixedScan) {
          await until(async()=>(await browser.inRendererWorld(page,function(){return signaturePackingReady();}))[0].result,
            'initial catalogue scans drained',12000);
          const before = await readUse();
          row.packingResult = (await browser.inRendererWorld(page,function(){return runSignaturePacking();}))[0].result;
          const after = await readUse();
          const route = 'idle';
          row.packingCounts = Object.fromEntries(['hits','misses','checkMs'].map(key=>[key,after[route][key]-before[route][key]]));
          if (packing==='verify') {
            assert.ok(row.packingResult.verified>=2000,'Signature verification did not exercise the catalogue');
            assert.equal(row.packingResult.mismatches,0,'Compact and original catalogue signatures must agree');
          }
          assert.ok(row.packingCounts.hits>0 && row.packingCounts.misses>0,'Both stable and changed cache paths must run');
        } else if (signaturePhases || signatureUse) {
          if (signaturePhases) assert.ok(Object.entries(row.signaturePhases.phases)
            .some(([key,value])=>key.endsWith('generated pseudo') && value.calls>0));
          const readPaint = () => page.evaluate(`['#pseudo','#control'].map(selector=>{
            const style = getComputedStyle(document.querySelector(selector),'::before');
            return [style.borderTopWidth,style.borderTopColor];
          })`);
          const before = await readPaint();
          await page.evaluate('changeFrame(true)');
          const after = await until(async()=>{
            const paint = await readPaint();
            return paint[0][0]==='4px' && paint[0][1]!==before[0][1] && paint;
          },'authored generated frame changed');
          assert.deepEqual(after[1],before[1]);
          row.generatedControl = {before,after};
          if (signaturePhases) row.generatedControl.afterPhases = await readPhases();
          if (signatureUse) {
            const afterUse = await readUse();
            assert.ok(afterUse.full.misses>row.signatureUse.full.misses,'Generated edit must miss');
            assert.ok(afterUse.full.hits>row.signatureUse.full.hits,'Stable control must hit');
            row.generatedControl.afterUse = afterUse;
          }
        } else if (sampleInvalidation) {
          const initial = row.sampleInvalidation;
          await page.evaluate(`document.images[0].closest('picture').querySelector('source').remove();
            document.images[0].src='assets/bright-picture.png'; true`);
          const afterImage = await until(async()=>{
            const stats = await readInvalidation();
            return stats.imageLoads>initial.imageLoads && stats.imageLabelQueues>initial.imageLabelQueues && stats;
          },'image load dirtied a dependent label');
          assert.deepEqual(afterImage.global,initial.global,'Image replacement must stay local');
          await page.evaluate("document.querySelector('style').append('body { outline: 1px solid transparent }'); true");
          const afterStyle = await until(async()=>{
            const stats = await readInvalidation();
            return stats.global['head or stylesheet content']>(afterImage.global['head or stylesheet content'] ?? 0) && stats;
          },'stylesheet mutation caused broad invalidation');
          row.invalidationControl = {afterImage,afterStyle};
        } else if (signatureReplay) {
          // Keep the label fixture's layout and add a source-only paint change
          // after its first full pass has time to populate the signature map.
          await page.evaluate("document.querySelector('style').append('h1{border-inline-start:2px solid #6d7f93}');true");
          row.afterEdit = await until(async()=>{
            const facts = await sample();
            return facts.signatureReads.full?.repeated>0 && facts;
          },'second signature after a real authored edit');
        } else if (denialReuse) {
          row.control = await verifyDenialReload(browser,page,assetServer.base);
          assert.deepEqual(row.control.readable,[false,false,true,true,false,false]);
          assert.equal(row.control.denials.skipped,useDenials ? 102 : 0);
          assert.ok(row.control.denials.loadClears>=Number(useDenials));
        }
      } catch (error) {
        row.error = error.message.slice(0,180);
      } finally {
        await page.close();
      }
      console.log(JSON.stringify(row));
    }
  }
  assert.ok(report.trials.some(row=>row.startup && !row.error),'No valid cache-work observations');
  if (sampleInvalidation && !live) assert.ok(report.trials[0].invalidationControl,'Both cache invalidation controls must finish');
  if (groupAncestry) {
    assert.ok(report.trials.every(row=>row.groupPaint && !row.error),'Both inherited-paint controls must finish');
    const stock = report.trials.find(row=>row.groupSize===16).groupPaint;
    for (const row of report.trials) {
      row.groupDifferences = Object.fromEntries(Object.keys(stock).map(state=>[state,
        row.groupPaint[state].filter((sample,i)=>JSON.stringify(sample)!==JSON.stringify(stock[state][i])).length]));
    }
    if (!groupParentControl) {
      assert.ok(report.trials.every(row=>Object.values(row.groupDifferences).every(count=>count===0)),
        'Grouped paint must agree with stock');
    } else {
      assert.ok(report.trials[1].groupDifferences.before>0,'The wide group must reproduce the paint difference');
      assert.ok(report.trials[2].groupAncestryTrace.some(sample=>sample.restored),'The probe must restore a parent marker');
    }
  }
  if (fixedScan && !live) {
    assert.ok(report.trials.every(row=>row.packingResult && !row.error),'All fixed catalogue trials must finish');
    const paints = row => row.packingResult.stages.map(stage=>stage.paint);
    const baseline = paints(report.trials[0]);
    assert.notDeepEqual(baseline[0][1],baseline[1][1],'Changed pseudo must update');
    assert.deepEqual(baseline[0][0],baseline[1][0],'Independent card must retain its paint');
    for (const row of report.trials) {
      assert.deepEqual(paints(row),baseline);
      assert.deepEqual(row.packingResult.stages.map(stage=>stage.ruleDigest),
        report.trials[0].packingResult.stages.map(stage=>stage.ruleDigest),'Installed paint must agree for every catalogue element');
    }
  }
  if (compareGeometryOrder && !live) {
    assert.ok(report.trials.every(row=>row.generatedControl),'Both signature order controls must complete');
    assert.deepEqual(report.trials[0].generatedControl.after,report.trials[1].generatedControl.after);
  }
  if (!live && !signaturePhases && !signatureUse)
    assert.ok(report.trials[0].startup.paths.sampledImageLabelPaint?.results>0,'Local positive must exercise image labels');
  if (styleRevisit && !live) {
    assert.ok(report.trials[1].styleRevisit.byPath.full.exact.same>0,'Unchanged document must match some complete signatures');
    assert.ok(report.trials[2].styleRevisit && report.trials[3].styleRevisit,'Both ancestor controls must complete');
    assert.notDeepEqual(report.trials[2].ancestorInk,report.trials[3].ancestorInk,'Ancestor state must change rendered ink');
    assert.ok(Object.values(report.trials[3].styleRevisit.byPath).some(path=>path.exact.different>0),
      'The complete key must expose a stale prediction in the ancestor control');
    assert.ok(Object.values(report.trials[3].styleRevisit.byPath).some(path=>path.exact.changedPaint.color>0),
      'The mismatch summary must identify the changed ink property');
  }
  if (labelReuse) {
    assert.ok(report.trials.every(row=>!row.startup?.contrastReuse?.mismatches && !row.afterScroll?.contrastReuse?.mismatches));
    if (!live) assert.ok(report.trials[0].startup.contrastReuse.sampled>0,'Local fixture must exercise color selection');
  }
  report.status = report.trials.some(row=>row.error) ? 'partial' : 'complete';
} catch (error) {
  report.status = 'incomplete';
  report.error = error.message;
  throw error;
} finally {
  try { report.cleanup = await closeBrowser(browser); }
  catch (error) { report.cleanup = error.cleanup; report.status = 'incomplete'; throw error; }
  finally {
    await assetServer?.close();
    await server?.close();
    report.end = await sourceHashes();
    await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
    console.log(directory);
    assert.deepEqual(report.source,report.end);
  }
}

async function verifyDenialReload(browser,page,assetOrigin) {
  return (await browser.inRendererWorld(page,async origin=>{
    const image = new Image();
    image.hidden = true;
    const plain = origin+'/cors/diagnostics/assets/bright-picture.png';
    async function load(crossOrigin) {
      if (crossOrigin===null) image.removeAttribute('crossorigin');
      else image.crossOrigin = crossOrigin;
      const loaded = new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=reject;});
      image.src = plain;
      await loaded;
    }
    document.body.append(image);
    await load(null);
    const readable = [Boolean(readCacheWorkPixels(image,32,32)),Boolean(readCacheWorkPixels(image,32,32))];
    const start = performance.now();
    for (let i=0;i<100;i++) {
      if (readCacheWorkPixels(image,32,32)) throw Error('Readback unexpectedly succeeded');
    }
    const repeatedReadMs = performance.now()-start;
    await load('anonymous');
    readable.push(Boolean(readCacheWorkPixels(image,32,32)),Boolean(readCacheWorkPixels(image,32,32)));
    await load(null);
    readable.push(Boolean(readCacheWorkPixels(image,32,32)),Boolean(readCacheWorkPixels(image,32,32)));
    return {readable,repeatedReadMs,denials:readCacheWorkCoverage().denials};
  },[assetOrigin]))[0].result;
}

function summarizeThumbs({thumbnails,...facts},prior) {
  if (!thumbnails) return facts;
  const repeated = thumbnails.filter(row=>prior?.has(row.key));
  const sum = (rows,field)=>rows.reduce((total,row)=>total+row[field],0);
  return {...facts,thumbnailBytes:{completed:thumbnails.length,decodeMs:sum(thumbnails,'decodeMs'),
    hashMs:sum(thumbnails,'hashMs'),decodedBytes:sum(thumbnails,'pixels'),
    repeated:repeated.length,repeatedDecodeMs:sum(repeated,'decodeMs')}};
}
