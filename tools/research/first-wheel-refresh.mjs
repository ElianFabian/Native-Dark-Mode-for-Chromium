// Browser-injected wheel during a fixed streamed navigation or a public storefront visit.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {launchBrowser, closeBrowser, root, until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity, expectedRendererIdentity, initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {connectTrace} from './browser-trace.mjs';
import {instrumentScope} from './stylesheet-scope.mjs';
import {instrumentReads, correlateReads} from './refresh-reads.mjs';
import {auditBorderFields, pairedBorderRenderer, withBorderShorthands} from './border-shorthands.mjs';
import {instrumentReveal, recordReveal} from './reveal-trace.mjs';
import {instrumentStartup, summarizeStartup} from './startup-profile.mjs';
import {pendingScanRenderer} from './pending-scans.mjs';
import {instrumentFollowups} from './followup-scans.mjs';
import {instrumentScrollGaps, summarizeScrollGaps, withDenseLookaheadControl, withShortScrollLookahead} from './scroll-gaps.mjs';
import {instrumentFullRefresh, summarizeFullRefresh} from './full-refresh-trace.mjs';
import {withInitialPlainText} from './initial-plain-text.mjs';
import {firstWheelPhases, summarizeCalibration} from './first-wheel-calibration.mjs';

const pilot = process.argv.includes('--pilot');
const reverse = process.argv.includes('--reverse');
const gesture = process.argv.includes('--gesture');
const baseline = process.argv.includes('--baseline');
const drainStudy = process.argv.includes('--drain-study');
const drainDetail = process.argv.includes('--drain-detail');
const drainTiming = process.argv.includes('--drain-timing');
const calibrate = process.argv.includes('--calibrate');
const plainText = process.argv.includes('--cold-text');
const plainTextAudit = process.argv.includes('--cold-text-audit');
assert.ok(!plainText || drainTiming, 'Compare first-inspection text using the drain timing route');
assert.ok(!plainTextAudit || plainText, 'Audit only the first-inspection text candidate');
assert.ok(!calibrate || (drainTiming && !plainText), 'Compare identical renderers on the lightweight drain route');
assert.ok(!drainDetail || drainStudy, 'Use --drain-detail with --drain-study');
assert.ok(!drainTiming || !drainStudy, 'Measure drain timing separately from attribution');
const measureDrain = drainStudy || drainTiming;
assert.ok(!measureDrain || baseline, 'Use drain measurements with --baseline');
assert.ok(!baseline || gesture && process.argv.slice(2).every(arg =>
  ['--baseline','--gesture','--pilot','--reverse','--drain-study','--drain-detail','--drain-timing','--cold-text','--cold-text-audit','--calibrate'].includes(arg)), 'Use --baseline with --gesture');
const compareIdle = process.argv.includes('--compare-idle');
const live = process.argv.includes('--live');
const liveLoading = process.argv.includes('--live-loading');
const startupStudy = process.argv.includes('--startup-study');
const pendingStudy = process.argv.includes('--pending-study');
const followupStudy = process.argv.includes('--followup-study');
const generationLookaheadPair = process.argv.includes('--generation-lookahead-pair');
const generationJumpControl = process.argv.includes('--generation-jump-control');
assert.ok(!generationJumpControl || generationLookaheadPair && !process.argv.includes('--reveal-trace'),
  'The far jump control uses the generation pair without the scroll filmstrip');
const denseLookaheadPair = process.argv.includes('--dense-lookahead-pair') || generationLookaheadPair;
const classificationStudy = process.argv.includes('--classification-study');
const earlyRefreshPairs = process.argv.includes('--early-refresh-pairs');
const refreshReuseAudit = process.argv.includes('--refresh-reuse-audit');
const fullRefreshStudy = process.argv.includes('--full-refresh-study') || classificationStudy || earlyRefreshPairs;
const scrollGapStudy = process.argv.includes('--scroll-gap-study') || denseLookaheadPair || fullRefreshStudy;
const shortLookahead = process.argv.includes('--short-lookahead');
const lookaheadPair = process.argv.includes('--lookahead-pair');
const coalescePending = process.argv.includes('--coalesce-pending');
const signaturePhases = process.argv.includes('--signature-phases');
const scopeAudit = process.argv.includes('--scope-audit');
const readTiming = process.argv.includes('--read-timing');
const borderPair = process.argv.includes('--border-pair');
const revealTrace = process.argv.includes('--reveal-trace');
const revealStock = process.argv.includes('--reveal-stock');
const phases = signaturePhases || process.argv.includes('--phases');
const phaseNames = ['collection','signature','classification','application',
  ...(signaturePhases ? ['signatureSetup','ownCSS','backdrop','attributesAndImages','generatedLayers','serialization'] : [])];
assert.ok(!phases || !compareIdle, 'Profile the current policy separately from scheduling comparisons.');
assert.ok(!live || gesture && !compareIdle && !pilot, 'Live attribution uses --gesture without local comparisons or raw trace export.');
assert.ok(!scopeAudit || !phases && !compareIdle && !pilot, 'Run scope verification separately from phase timers and scheduling experiments.');
assert.ok(!readTiming || !scopeAudit && !phases && !compareIdle, 'Record read timing independently.');
assert.ok(!borderPair || gesture && !live && !readTiming && !compareIdle && !scopeAudit && !signaturePhases, 'Border pairs use the fixed local gesture.');
assert.ok(!revealStock || revealTrace);
assert.ok(!revealTrace || gesture && !live && !phases && !readTiming && !scopeAudit && !compareIdle && !borderPair,'Trace tile pixels only on the local gesture');
assert.ok(!liveLoading || live && !phases && !scopeAudit && !readTiming, 'Loading comparison uses unmodified live renderer copies');
assert.ok(!startupStudy || liveLoading,'Startup profiling uses the five-second live loading benchmark');
assert.ok(!pendingStudy || startupStudy,'Pending scan attribution uses the live startup study');
assert.ok(!followupStudy || startupStudy && !pendingStudy || revealStock && !coalescePending,'Use the follow-up study with live startup or the local stock filmstrip');
assert.ok(!scrollGapStudy || gesture && !startupStudy && !phases && !scopeAudit && !compareIdle &&
  !readTiming && !borderPair && (!revealTrace || denseLookaheadPair) && (!live || liveLoading || fullRefreshStudy),
  'Use scroll-gap attribution on the fixed gesture');
assert.ok(!denseLookaheadPair || !live && !revealStock && !lookaheadPair,'Use matched local gestures on the dense fixture');
assert.ok(!shortLookahead || revealTrace && revealStock && !coalescePending && !followupStudy,'Use the local filmstrip for the shorter lookahead');
assert.ok(!lookaheadPair || scrollGapStudy && liveLoading,'Use matched live gestures to compare lookahead');
assert.ok(!fullRefreshStudy || !lookaheadPair && !denseLookaheadPair,'Measure full refresh attribution independently');
assert.ok(!earlyRefreshPairs || live && !liveLoading && !classificationStudy,'Use early refresh pairs on the live first wheel');
assert.ok(!refreshReuseAudit || fullRefreshStudy,'Signature reuse audit requires a full refresh trace');
assert.ok(!coalescePending || revealTrace && revealStock && !live,'Pending scan candidate uses the local stock filmstrip guard');
const directory = path.join(root, 'research-artifacts/diagnostics/first-wheel-refresh-' +
  (measureDrain ? 'drain-' : baseline ? 'baseline-' : live ? 'live-' : '') + Date.now());
await mkdir(directory, {recursive:true});
const extensionDirectory = path.join(directory, 'extension');
await cp(path.join(root,'extension'), extensionDirectory, {recursive:true});
const file = path.join(extensionDirectory, 'website-theme.js');
const original = (await readFile(file,'utf8')).replace(/\r\n/g,'\n');
const source = coalescePending ? pendingScanRenderer(original,'candidate') :
  shortLookahead ? withShortScrollLookahead(original) : followupStudy && !live ? instrumentFollowups(original) : original;
const anchor = 'const visible = paintVisibleSurfaces(false, false);';
assert.equal(source.split(anchor).length, 2);
let timed = source.replace(anchor, "performance.mark('ndm-full-start');\n          " + anchor + `
          performance.mark('ndm-full-end');
          if (wheelProbeDelay) {
            wheelProbeDelay = false;
            wheelProbeUntil = performance.now() + 50;
          }`);
const batch = 'function paintBatch(idleDeadline) {';
assert.equal(timed.split(batch).length,2);
const busyProbe = `globalThis.wheelResearch = {
    busy() { return Boolean(${drainTiming ? '' : 'wheelProbeTimer || '}elements || pending.size || dirtySurfaces.size ||
      idleBatch !== undefined || viewportFrame !== undefined || chromiumRefreshTimer !== undefined ||
      deferredRefreshTimer !== undefined || horizontalScrollTimer !== undefined || hoverFrame !== undefined); }
  };`;
timed = timed.replace(batch, `let wheelProbeDelay = false, wheelProbeUntil = 0, wheelProbeTimer;
  ${busyProbe}
  if (${compareIdle}) document.addEventListener('ndm-research-delay-idle', () => { wheelProbeDelay = true; }, {once:true});
  function paintBatch(deadline) {
    const wait = wheelProbeUntil - performance.now();
    if (wait > 0) {
      performance.mark('ndm-idle-postponed');
      // Keep the outstanding callback handle until the timer releases it so
      // another mutation cannot enqueue a duplicate idle callback in the gap.
      wheelProbeTimer = setTimeout(() => {
        wheelProbeTimer = undefined;
        idleBatch = undefined;
        if (preset && (elements || pending.size)) schedule();
      }, Math.ceil(wait));
      return;
    }
    performance.mark('ndm-idle-start');
    try { return timedBatch(deadline); } finally { performance.mark('ndm-idle-end'); }
  }
  function timedBatch(idleDeadline) {`);
if (drainTiming) timed = source.replace(batch,busyProbe+'\n  '+batch);
if (borderPair) {
  timed = pairedBorderRenderer(timed);
  await writeFile(path.join(directory,'candidate.js'),withBorderShorthands(source));
}
if (phases) {
  const names = ['collectVisibleSurfaces','sampleSignature','inspect','applyRoles'];
  const wrappers = names.map((name,index) => {
    const declaration = 'function ' + name + '(';
    assert.equal(timed.split(declaration).length,2);
    timed = timed.replace(declaration,'function originalWheel_' + name + '(');
    return `function ${name}(...args) {
      if (!wheelWork) return originalWheel_${name}(...args);
      const start = performance.now();
      try { return originalWheel_${name}(...args); }
      finally { wheelWork[${index}][0]++; wheelWork[${index}][1] += performance.now() - start; }
    }`;
  });
  const start = "performance.mark('ndm-full-start');", end = "performance.mark('ndm-full-end');";
  timed = timed.replace(start,start + '\n          wheelWork = Array.from({length:' + phaseNames.length + '},()=>[0,0]);')
    .replace(end,`performance.mark('ndm-work:' + JSON.stringify(wheelWork));
          wheelWork = null;
          ` + end);
  const install = '  requestPreset();\n})();';
  assert.equal(timed.split(install).length,2);
  timed = timed.replace(install,'  let wheelWork;\n' + wrappers.join('\n') + '\n' + install);
  if (signaturePhases) {
    const begin = timed.indexOf('function originalWheel_sampleSignature(');
    const end = timed.indexOf('\n  let inspectingElement;',begin);
    assert.ok(begin > 0 && end > begin);
    let body = timed.slice(begin,end);
    const change = (from,to) => {
      assert.equal(body.split(from).length,2,from);
      body = body.replace(from,()=>to);
    };
    change('const rect =',`let clock = wheelWork && performance.now();
    function boundary(i) {
      if (!wheelWork) return;
      const now = performance.now();
      wheelWork[i][0]++; wheelWork[i][1] += now-clock; clock = now;
    }
    const rect =`);
    change('return [\n      style.color', 'boundary(4);\n    const fields = [\n      style.color');
    change('String(chromiumTextBackdrop(element, backdrops.solid)),', '(boundary(5),String(chromiumTextBackdrop(element, backdrops.solid))),');
    change('element.childElementCount,','(boundary(6),element.childElementCount),');
    change('...[before, after].flatMap','...(boundary(7),[before, after]).flatMap');
    change("].join('\\u0001');", "];\n    boundary(8);\n    const result = fields.join('\\u0001');\n    boundary(9);\n    return result;");
    timed = timed.slice(0,begin)+body+timed.slice(end);
  }
}
if (scopeAudit) timed = instrumentScope(timed, !live);
if (readTiming) timed = instrumentReads(timed);
if (revealTrace) timed = revealStock ? source : instrumentReveal(timed);
new Function(timed);
if (liveLoading) timed = source;
if (denseLookaheadPair) timed = withDenseLookaheadControl(timed,generationLookaheadPair);
if (scrollGapStudy) timed = instrumentScrollGaps(timed);
if (fullRefreshStudy) timed = instrumentFullRefresh(timed,classificationStudy,refreshReuseAudit);
if (drainStudy) timed = instrumentStartup(timed,{localInspection:true,detailed:drainDetail});
let textExtension, textExpected;
if (plainText) {
  textExtension = path.join(directory,'candidate');
  await cp(extensionDirectory,textExtension,{recursive:true});
  const candidate = withInitialPlainText(timed,{candidate:true,audit:plainTextAudit});
  new Function(candidate);
  await writeFile(path.join(textExtension,'website-theme.js'),candidate);
  textExpected = await expectedRendererIdentity();
  textExpected.initialized.renderer = initializerFingerprint(candidate,'nativeDarkModeWebsiteTheme');
  if (plainTextAudit) timed = withInitialPlainText(timed,{candidate:false,audit:true});
}
new Function(timed);
if (measureDrain || !baseline && (scrollGapStudy || shortLookahead || coalescePending || followupStudy && !live || !revealStock && !liveLoading)) await writeFile(file, timed);
const expected = await expectedRendererIdentity();
if (!baseline || measureDrain) expected.initialized.renderer = initializerFingerprint(timed, 'nativeDarkModeWebsiteTheme');
let startupDirectory, startupExpected;
if (startupStudy || lookaheadPair) {
  startupDirectory = path.join(directory,'profiled-extension');
  await cp(extensionDirectory,startupDirectory,{recursive:true});
  const audit = pendingStudy ? pendingScanRenderer(source,'audit') : followupStudy ? instrumentFollowups(source) : source;
  const profiled = lookaheadPair ? instrumentScrollGaps(withShortScrollLookahead(source)) : instrumentStartup(audit);
  new Function(profiled);
  await writeFile(path.join(startupDirectory,'website-theme.js'),profiled);
  startupExpected = await expectedRendererIdentity();
  startupExpected.initialized.renderer = initializerFingerprint(profiled,'nativeDarkModeWebsiteTheme');
}

const fixture = name => readFile(path.join(root,'fixtures/diagnostics',name),'utf8');
const [catalogue, workload] = await Promise.all([fixture('dynamic-catalogue.html'), fixture('first-wheel-workload.mjs')]);
let stream;
const server = http.createServer((request, response) => {
  if (request.url === '/first-wheel-workload.mjs') {
    response.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'}).end(workload);
    return;
  }
  if (!request.url.startsWith('/catalogue?')) { response.writeHead(404).end(); return; }
  response.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  response.write(catalogue);
  stream = response;
});
if (!live) await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
async function probeHash() {
  const hash = createHash('sha256');
  for (const file of ['./first-wheel-refresh.mjs','./browser-trace.mjs','./stylesheet-scope.mjs','./refresh-reads.mjs','./border-shorthands.mjs','./reveal-trace.mjs','./reveal-pixels.py','./startup-profile.mjs','./pending-scans.mjs','./followup-scans.mjs','./scroll-gaps.mjs','./full-refresh-trace.mjs','./initial-plain-text.mjs','./first-wheel-calibration.mjs','../../scripts/dev/diagnostics/browser.mjs']) hash.update(await readFile(new URL(file, import.meta.url)));
  return hash.digest('hex');
}
const report = {status:'running', baseline, drainStudy, drainDetail, drainTiming, gesture, pilot, reverse, compareIdle, live, liveLoading, startupStudy, pendingStudy, followupStudy,
  scrollGapStudy, fullRefreshStudy, classificationStudy, earlyRefreshPairs, refreshReuseAudit, shortLookahead, lookaheadPair, denseLookaheadPair, generationLookaheadPair,
  generationJumpControl, coalescePending, phases, signaturePhases, scopeAudit, readTiming,
  borderPair, revealTrace, revealStock, plainText, plainTextAudit, calibrate, start:await sourceHashes(), probe:await probeHash(), trials:[]};
const reference = new Map();
let browser, trace;
try {
  if (liveLoading) await compareStorefrontLoading();
  else if (live) await measureStorefront();
  else if (scopeAudit) await measureScopeControls();
  else await measureCatalogue();
  report.status = report.trials.some(row=>row.error) ? 'partial' : 'complete';
  if (baseline && report.status === 'partial') process.exitCode = 1;
} catch (error) {
  report.status = 'incomplete';
  report.error = error.message;
  throw error;
} finally {
  trace?.close();
  try { if (browser) report.cleanup = await closeBrowser(browser); }
  catch (error) {
    report.cleanup = error.cleanup;
    report.status = 'incomplete';
    report.error ??= error.message;
    throw error;
  }
  finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    report.end = await sourceHashes();
    await writeFile(path.join(directory,'results.json'), JSON.stringify(report,null,2));
    console.log(directory);
    assert.deepEqual(report.start, report.end);
    assert.equal(report.probe,await probeHash());
  }
}

async function measureCatalogue() {
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/catalogue?cards=300&css=heavy&firstwheel' +
    (denseLookaheadPair ? '&denselookahead' : '')+(plainTextAudit?'&plain-text-controls':'');
  if (!baseline) {
    browser = await launchBrowser(undefined,{extensionDirectory});
    report.browser = browser.version.product;
  }
  if (borderPair) {
    const control = await browser.open('about:blank');
    try { report.borderFields = await auditBorderFields(control); }
    finally { await control.close(); }
  }
  const categories = 'benchmark,input,latencyInfo,cc,blink.user_timing,devtools.timeline'+(scrollGapStudy || calibrate ? ',toplevel' : '');
  if (!baseline && !revealTrace) trace = await connectTrace(browser,categories);
  // Each four-trial block contains all cells. Reverse their order on alternate blocks.
  const cells = [['source',false],['chromium',true],['chromium',false],['source',true]];
  const variants = denseLookaheadPair ? [['chromium',true,false,undefined,'stock'],
    ['chromium',true,false,undefined,generationLookaheadPair ? 'generation' : 'short']] :
    borderPair ? [['chromium',true,false,'longhand'],['chromium',true,false,'shorthand']] :
    compareIdle ? [['chromium',true,false],['chromium',true,true]] : cells;
  const order = Array.from({length:borderPair || denseLookaheadPair && !revealTrace ? 8 : 4},(_,i) =>
    (i % 2 === Number(reverse) ? variants : [...variants].reverse())).flat();
  const baselineCells = [['clean',false],['source',false],['chromium',false],
    ['clean',true],['source',true],['chromium',true]];
  const baselineOrder = Array.from({length:pilot ? 1 : 4}, (_, block) => {
    const rotated = [...baselineCells.slice(block), ...baselineCells.slice(0,block)];
    if ((block % 2 === 1) !== reverse) rotated.reverse();
    // Repeat clean and themed once per block, alternating which workload is repeated.
    const repeats = [['chromium',block % 2 === 0],['clean',block % 2 === 0]];
    return [...rotated,...(pilot ? [] : repeats)].map(([policy,edit]) =>
      [policy,edit,false,undefined,undefined,block]);
  }).flat();
  const textModes = plainTextAudit ? ['clean','chromium','candidate'] : ['clean','chromium','candidate','stock-repeat'];
  const textOrder = Array.from({length:pilot?1:plainTextAudit?2:4},(_,block)=>{
    const offsets = plainTextAudit ? [0,1,2] : [0,1,3,2];
    const rotated = offsets.map(offset=>textModes[(offset+block)%textModes.length]);
    if (reverse) rotated.reverse();
    return rotated.map(policy=>[policy,false,false,undefined,undefined,block]);
  }).flat();
  const calibrationOrder = Array.from({length:pilot?1:6},(_,block)=>{
    const pair = ['chromium','stock-repeat'];
    if ((block%2===1)!==reverse) pair.reverse();
    return pair.map(policy=>[policy,false,false,undefined,undefined,block]);
  }).flat();
  const trials = calibrate ? calibrationOrder : plainText ? textOrder : baseline ? baselineOrder : pilot ?
    (denseLookaheadPair ? variants : [borderPair ? variants[1] : ['chromium',true]]) : order;
  for (const [policy, edit, delayIdle = false, borderMode, lookaheadMode, block] of trials) {
    const url = baseUrl+(borderMode==='shorthand' ? '&borderShort' : '')+(revealTrace ? '&revealtrace' : '')+
      (lookaheadMode==='short' ? '&shortDenseLookahead' : '')+(lookaheadMode==='generation' ? '&generationLookahead' : '');
    let page;
    const attempt = baseline ? {block,policy,edit,status:'running'} : undefined;
    const themed = ['chromium','candidate','stock-repeat'].includes(policy);
    if (attempt) report.trials.push(attempt);
    try {
      if (baseline) {
        browser = await launchBrowser(undefined,{extensionDirectory:policy==='clean' ? null :
          policy==='candidate' ? textExtension : extensionDirectory});
        report.browser ??= browser.version.product;
        assert.equal(browser.version.product,report.browser);
        attempt.isolation = browser.isolation;
        trace = await connectTrace(browser,categories);
      }
      if (policy !== 'clean') await browser.rule(url,themed?'chromium':policy);
      page = await browser.open('about:blank');
      if (revealTrace) trace = await connectTrace(browser,categories+',disabled-by-default-devtools.screenshot',page);
      await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
      await page.send('Page.bringToFront');
      if (calibrate) await page.send('Performance.enable');
      if (drainStudy || calibrate) await trace.start();
      await page.send('Page.navigate',{url});
      await until(() => page.evaluate("!!window.wheelProbe && document.querySelectorAll('.card').length===300 && " +
        (!themed ? "getComputedStyle(document.querySelector('#control')).backgroundColor==='rgb(255, 255, 255)'" :
          "getComputedStyle(document.querySelector('#control')).backgroundColor!=='rgb(255, 255, 255)'")).catch(() => false),'visible control ready');
      if (policy !== 'clean') {
        const identity = compareRendererIdentity(policy==='candidate'?textExpected:expected, await browser.rendererIdentity(page));
        assert.equal(identity.status,'match');
        assert.equal(identity.observed.preset,policy === 'source' ? null : 'chromium');
        if (attempt) attempt.identity = identity.status;
      }
      const waitForDrain = () => until(async () => !(await browser.inRendererWorld(page,function () {
        return wheelResearch.busy();
      }))[0].result,'queues drained');
      const densePaint = () => page.evaluate("getComputedStyle(document.querySelector('#dense-lookahead>div')).backgroundColor");
      let denseBefore;
      if (denseLookaheadPair) {
        stream.end();
        await until(()=>page.evaluate("document.readyState==='complete'"),'fixed page loaded');
        await waitForDrain();
        assert.equal((await browser.inRendererWorld(page,function () {return denseLookaheadProbe.mode;}))[0].result,lookaheadMode);
        denseBefore = await densePaint();
      }
      if (!calibrate && (baseline || compareIdle || denseLookaheadPair)) {
        await page.send('Performance.enable');
      }
      if (!drainStudy && !calibrate) await trace.start();
      const taskTime = async () => (await page.send('Performance.getMetrics')).metrics.find(m=>m.name==='TaskDuration').value;
      const initialTask = (baseline || compareIdle || denseLookaheadPair) && await taskTime();
      await page.evaluate('wheelProbe.arm(' + edit + ',' + delayIdle + ')' +
        (scrollGapStudy ? ";document.dispatchEvent(new Event('ndm-start-wheel-profile'))" : ''));
      if (gesture) await page.send('Input.synthesizeScrollGesture',{x:740,y:560,yDistance:-420,speed:1450,gestureSourceType:'mouse',preventFling:true});
      else await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:740,y:560,deltaX:0,deltaY:420});
      if (calibrate) await page.evaluate("performance.mark('wheel-calibration-gesture-done').startTime");
      if (attempt) attempt.taskThroughGestureMs = 1000*(await taskTime()-initialTask);
      await until(() => page.evaluate('wheelProbe.result.movement'),'first window scroll');
      const row = attempt ?? {policy,edit,delayIdle,borderMode,lookaheadMode};
      row.observed = await page.evaluate('wheelProbe.result');
      assert.equal(row.observed.readyState,denseLookaheadPair ? 'complete' : 'loading');
      assert.ok(row.observed.movement.y > 0);
      const finalY = await page.evaluate('scrollY');
      assert.ok(Math.abs(finalY-420) <= 1, 'Entire input route completed');
      if (!stream.writableEnded) stream.end();
      await until(() => page.evaluate("document.readyState==='complete' && !!wheelProbe.result.firstEditFrame && !!wheelProbe.result.nextReveal"),'complete response and reveal');
      Object.assign(row,await page.evaluate('({firstReveal:wheelProbe.result.firstReveal,nextReveal:wheelProbe.result.nextReveal})'));
      row.settled = await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(wheelProbe.facts()))))');
      if (denseLookaheadPair) row.taskThroughGestureMs = 1000*(await taskTime()-initialTask);
      let cutoff, profile, calibrationCutoff;
      if (measureDrain) {
        row.taskThroughPageSettleMs = 1000*(await taskTime()-initialTask);
        if (policy !== 'clean') await waitForDrain();
        if (calibrate) calibrationCutoff = await page.evaluate("performance.mark('wheel-calibration-drained').startTime");
        const finalTask = await taskTime();
        row.taskThroughDrainMs = 1000*(finalTask-initialTask);
        if (plainText) {
          row.taskCounterAtArmMs = initialTask*1000;
          row.taskCounterAtDrainMs = finalTask*1000;
        }
        if (drainStudy) {
          cutoff = await page.evaluate("performance.mark('ndm-load-cutoff').startTime");
          assert.ok(cutoff < 5000,'Drain exceeded startup profiling window');
          if (policy !== 'clean') {
            profile = (await browser.inRendererWorld(page,function () {return readStartupProfile();}))[0].result;
          }
        }
        row.tail = await page.evaluate("getComputedStyle(document.querySelector('.card:last-child .tile')).backgroundColor");
        if (edit) assert.equal(row.tail,row.settled[2][0]);
      }
      const events = await trace.stop();
      if (drainStudy) row.startup = summarizeStartup(events,profile,cutoff,{stopAtCutoff:true});
      if (calibrate) row.calibration = firstWheelPhases(events,calibrationCutoff);
      if (borderPair) assert.equal((await browser.inRendererWorld(page,function () {return wheelBorderMode;}))[0].result,borderMode);
      if (compareIdle) {
        await waitForDrain();
        row.taskThroughDrainMs = 1000 * (await taskTime() - initialTask);
        row.tail = await page.evaluate("getComputedStyle(document.querySelector('.card:last-child .tile')).backgroundColor");
        assert.equal(row.tail, row.settled[2][0]);
      }
      if (pilot) await writeFile(path.join(directory,baseline ? `pilot-${policy}-${Number(edit)}.json` : 'pilot-trace.json'), JSON.stringify(events));
      row.enteredAfterRoute = await page.evaluate('wheelProbe.enteredPaint()');
      assert.deepEqual(row.enteredAfterRoute,row.settled[2]);
      if (plainTextAudit) {
        if (themed) {
          row.plainText = (await browser.inRendererWorld(page,function () {return initialPlainTextAudit();}))[0].result;
          assert.ok(row.plainText.eligible>0,'Expected plain text classifications');
          assert.equal(row.plainText.wrong,0,'A shortcut prediction differs from ordinary paint');
          assert.ok(['generated layer','own paint','structure'].every(reason=>row.plainText.rejected[reason]?.count),
            'Expected generated, framed and linked fallback controls');
          if (policy==='candidate') assert.equal(row.plainText.used,row.plainText.eligible);
        }
        row.textReveal = await page.evaluate('wheelProbe.textReveal()');
        row.textSettled = await page.evaluate('wheelProbe.textSettled()');
        assert.deepEqual(row.textReveal,row.textSettled.entering,'First sampled text paint differs from settled');
        const textKey = themed?'themed text':'authored text';
        if (!reference.has(textKey)) reference.set(textKey,row.textSettled);
        assert.deepEqual(row.textSettled,reference.get(textKey));
      }
      row.metrics = summarize(events,await readIntervals(browser,page));
      if (generationLookaheadPair) {
        const marks = events.filter(event=>/^dense-invalidation-(start|end)$/.test(event.name));
        assert.deepEqual(marks.map(event=>event.name),['dense-invalidation-start','dense-invalidation-end']);
        row.secondScanMs = (marks[1].ts-marks[0].ts)/1000;
      }
      if (classificationStudy && edit && policy === 'chromium') {
        assert.ok(row.metrics.fullRefresh.some(pass=>pass.classification.ms>0), 'No measured local classification');
      }
      if (!attempt) report.trials.push(row);
      if (revealTrace) row.reveal = await recordReveal({events,page,row,directory:path.join(directory,'trial-'+report.trials.length)});
      if (denseLookaheadPair) {
        const afterGesture = await densePaint();
        await browser.inRendererWorld(page,function () {denseLookaheadProbe.jump();});
        const revealed = await densePaint();
        if (generationJumpControl) {
          const farPaint = () => page.evaluate("getComputedStyle(document.querySelector('.card:nth-child(100) .tile')).backgroundColor");
          const beforeJump = await farPaint();
          assert.notEqual(beforeJump,row.settled[2][0],'Far tile must still have its previous paint');
          const position = await page.evaluate("document.querySelector('.card:nth-child(100) .tile').getBoundingClientRect().top+scrollY-160");
          await browser.inRendererWorld(page,function (position) {denseLookaheadProbe.jump(position);},[position]);
          const revealedFar = await farPaint();
          assert.equal(revealedFar,row.settled[2][0],'Far tile must have new paint as soon as it is revealed');
          row.farJump = {beforeJump,revealed:revealedFar};
        }
        await browser.inRendererWorld(page,function () {denseLookaheadProbe.finish();});
        await waitForDrain();
        row.dense = {before:denseBefore,afterGesture,revealed,settled:await densePaint()};
        row.taskThroughDrainMs = 1000*(await taskTime()-initialTask);
        assert.equal(row.dense.revealed,row.dense.settled,'Jumped dense band must match settled paint');
        assert.notEqual(row.dense.before,row.dense.settled,'Dense band must exercise an authored paint change');
        assert.equal(row.dense.afterGesture,lookaheadMode==='short' ? row.dense.before : row.dense.settled,
          'The dense band must exercise the intended gap between lookahead boundaries');
      }
      if (followupStudy) row.followup = (await browser.inRendererWorld(page,function () {
        return readFollowupProfile();
      }))[0].result;
      assert.deepEqual(row.observed.before[1],row.settled[1]);
      assert.equal(row.settled[0][2],edit ? 'visible' : 'hidden');
      assert.deepEqual(row.observed.firstEditFrame,row.settled);
      assert.deepEqual(row.observed.movement.paint,row.settled);
      // Keep every observation, including a stale early rAF read that may be
      // updated later in the same frame. Quantify each policy before verdict.
      row.firstRevealMatches = JSON.stringify(row.firstReveal) === JSON.stringify(row.settled[2]);
      row.nextRevealMatches = JSON.stringify(row.nextReveal) === JSON.stringify(row.settled[2]);
      const key = JSON.stringify([themed?'chromium':'source',edit]);
      if (!reference.has(key)) reference.set(key,row.settled);
      assert.deepEqual(row.settled,reference.get(key));
      if (borderPair) assert.ok(row.metrics.refreshDurations.length,'Edited catalogue produced no full refresh');
      if (attempt) attempt.status = 'complete';
      console.log(JSON.stringify({policy,edit,delayIdle,borderMode,lookaheadMode,taskThroughGestureMs:row.taskThroughGestureMs,
        calibration:row.calibration, ...row.metrics}));
    } catch (error) {
      if (!attempt) throw error;
      attempt.status = 'incomplete';
      attempt.error = error.message;
    } finally {
      if (stream && !stream.writableEnded) stream.end();
      if (baseline || revealTrace) { trace?.close(); trace = undefined; }
      try { await page?.close(); }
      finally {
        if (attempt && browser) {
          attempt.cleanup = await closeBrowser(browser);
          browser = undefined;
        }
      }
    }
  }
  report.revealMismatches = report.trials.filter(row=>!row.firstRevealMatches).length;
  if (calibrate) report.calibration = summarizeCalibration(report.trials);
  const candidateRows = baseline ? report.trials.filter(row=>row.status==='complete') :
    denseLookaheadPair ? report.trials.filter(row=>row.lookaheadMode!=='stock') : report.trials;
  if (revealTrace) {
    const showedPrevious = row => row.reveal.frames.some(f=>f.presentedMs!==null && f.state==='previous');
    report.presentedPrevious = report.trials.filter(showedPrevious).length;
    assert.ok(report.trials.every(row=>row.reveal.frames.some(f=>f.presentedMs!==null && ['settled','previous'].includes(f.state))),
      'No classifiable presented tile in a trial');
    assert.ok(!candidateRows.some(showedPrevious),'Previous tile fill in captured frame with presentation feedback');
  }
  assert.ok(candidateRows.every(row=>row.nextRevealMatches), 'Entered tile still stale at following frame sample');
  assert.ok(candidateRows.every(row=>row.firstRevealMatches),'Entered tile stale at first sampled reveal');
  if (compareIdle) assert.ok(report.trials.some(row=>row.delayIdle && row.metrics.idlePostponements>0),'Intervention never exercised');
}

async function measureScopeControls() {
  const url = 'http://127.0.0.1:' + server.address().port + '/catalogue?cards=300&css=heavy&firstwheel&scopeaudit';
  browser = await launchBrowser(undefined,{extensionDirectory});
  report.browser = browser.version.product;
  await browser.rule(url,'source');
  const page = await browser.open('about:blank');
  try {
    await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await page.send('Page.bringToFront');
    await page.send('Page.navigate',{url});
    await until(()=>page.evaluate('Boolean(window.scopeControl)').catch(()=>false),'scope controls installed');
    stream.end();
    await until(()=>page.evaluate("document.readyState==='complete'"),'catalogue complete');
    const paint = () => page.evaluate('scopeControl.paint()');
    const edit = kind => page.evaluate('scopeControl.edit('+JSON.stringify(kind)+')');
    report.source = await paint();
    await edit('generated');
    report.sourceChanged = await paint();
    assert.notEqual(report.source[0],report.sourceChanged[0]);
    assert.notEqual(report.source[1],report.sourceChanged[1]);
    assert.equal(report.source[2],report.sourceChanged[2]);
    await page.evaluate("document.querySelector('#changing').textContent=''");
    await browser.rule(url,'chromium');
    const state = async () => (await browser.inRendererWorld(page,function () {
      return {rows:readWheelScope(),busy:wheelResearch.busy()};
    }))[0].result;
    await until(async()=>!(await state()).busy,'initial queues drained');
    const identity = compareRendererIdentity(expected,await browser.rendererIdentity(page));
    assert.equal(identity.status,'match');
    assert.equal(identity.observed.preset,'chromium');
    report.identity = identity.status;
    for (const kind of ['warm','inherit','generated','removed','mixed','grouped','reset','silent']) {
      const before = await paint(), count = (await state()).rows.length;
      await edit(kind);
      const result = await until(async()=>{const s=await state(); return s.rows.length>count && !s.busy && s;},kind+' refresh and drain');
      report.trials.push({kind,before,after:await paint(),passes:result.rows.slice(count)});
    }
    for (const trial of report.trials) {
      const {kind,before,after,passes} = trial;
      if (kind !== 'silent' && kind !== 'warm') assert.equal(after[2],before[2],kind+' control ink');
      if (kind === 'inherit') { assert.notEqual(after[0],before[0]); assert.notEqual(after[3],before[3]); }
      if (kind === 'warm') assert.equal(after[3],'visible');
      if (['generated','removed'].includes(kind)) assert.notEqual(after[1],before[1],kind+' pseudo edge');
      if (['inherit','generated','removed','silent'].includes(kind)) assert.ok(passes.some(p=>p.proposed>0),kind+' exercised comparison');
      if (['mixed','grouped'].includes(kind)) assert.ok(passes.every(p=>p.proposed===0),kind+' proved fallback');
      if (['inherit','generated','removed'].includes(kind)) {
        assert.ok(passes.every(p=>p.signatureChanged===0 && p.paintChanged===0),kind+' missed production change');
        assert.ok(passes.some(p=>p.direct>0 && p.ancestors>0),kind+' retained affected host and ancestors');
      }
      if (kind==='inherit') assert.ok(passes.some(p=>p.descendants>0),'retained inherited label');
      if (kind==='silent') {
        assert.notEqual(after[2],before[2]);
        assert.ok(passes.some(p=>p.paintChanged>0 && p.signatureChanged>0),'detect unsafe omission on silent CSSOM edit');
      }
    }
  } finally {
    if (stream && !stream.writableEnded) stream.end();
    await page.close();
  }
  report.reference = await replayScopeControls(url);
}

async function replayScopeControls(url) {
  const original = await launchBrowser();
  const result = {matched:[]};
  try {
    await original.rule(url,'source');
    const page = await original.open('about:blank');
    await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await page.send('Page.bringToFront');
    await page.send('Page.navigate',{url});
    await until(()=>page.evaluate('Boolean(window.scopeControl)').catch(()=>false),'reference controls installed');
    stream.end();
    await until(()=>page.evaluate("document.readyState==='complete'"),'reference document complete');
    const paint = () => page.evaluate('scopeControl.paint()');
    assert.deepEqual(await paint(),report.source);
    await page.evaluate("scopeControl.edit('generated')");
    assert.deepEqual(await paint(),report.sourceChanged);
    await page.evaluate("document.querySelector('#changing').textContent=''");
    await original.rule(url,'chromium');
    const expectedOriginal = await expectedRendererIdentity();
    const identity = await until(async()=>{
      const check = compareRendererIdentity(expectedOriginal,await original.rendererIdentity(page));
      return check.status==='match' && check.observed.preset==='chromium' && check;
    },'production renderer active');
    result.identity = identity.status;
    for (const trial of report.trials) {
      await page.evaluate('scopeControl.edit('+JSON.stringify(trial.kind)+')');
      const sample = () => page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(scopeControl.paint()))))');
      await until(async()=>{
        const actual = await sample();
        return JSON.stringify(actual)===JSON.stringify(trial.after);
      },'production paint for '+trial.kind);
      assert.deepEqual(await sample(),trial.after,trial.kind+' reference paint on following frames');
      result.matched.push(trial.kind);
    }
    return result;
  } finally {
    if (stream && !stream.writableEnded) stream.end();
    result.cleanup = await closeBrowser(original);
  }
}

function observeLoading(markCheckpoint) {
  if (window !== window.top) return;
  const longTasks = [];
  let lcp;
  // Observe the document from its start. Retain timings only.
  for (const type of ['largest-contentful-paint','longtask']) {
    new PerformanceObserver(list => {
      for (const {startTime,duration} of list.getEntries()) {
        if (type==='longtask') longTasks.push([startTime,duration]);
        else lcp = startTime;
      }
    }).observe({type,buffered:true});
  }
  setTimeout(() => {
    const navigation = performance.getEntriesByType('navigation')[0];
    if (!navigation) return;
    const cutoff = markCheckpoint ? performance.mark('ndm-load-cutoff').startTime : performance.now();
    const fcp = performance.getEntriesByName('first-contentful-paint','paint')[0]?.startTime ?? null;
    const tasks = longTasks.filter(([start])=>start<cutoff);
    const resourceCount = performance.getEntriesByType('resource').length;
    const layout = {nodes:document.getElementsByTagName('*').length,
      height:document.documentElement.scrollHeight,
      storefront:location.hostname==='www.amazon.es' && Boolean(document.querySelector('#nav-belt'))};
    if (markCheckpoint) layout.themed = getComputedStyle(document.documentElement)
      .getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes';
    globalThis.ndmLoadStudy = {cutoff,fcp,lcp:lcp ?? null,ttfb:navigation.responseStart || null,
      domContentLoaded:navigation.domContentLoadedEventEnd || null,load:navigation.loadEventEnd || null,
      longTasks:tasks.length,longTaskMs:tasks.reduce((n,[start,duration])=>n+Math.min(duration,cutoff-start),0),
      blockingAfterFcpMs:fcp===null ? null : tasks.reduce((n,[start,duration])=>
        n+Math.max(0,Math.min(start+duration,cutoff)-Math.max(start+50,fcp)),0),
      resourceCount,...layout};
  },Math.max(0,5000-performance.now()));
}

async function compareStorefrontLoading() {
  const url = 'https://www.amazon.es/?language=es_ES';
  const readCpu = async page => Object.fromEntries((await page.send('Performance.getMetrics')).metrics
    .filter(m=>['TaskDuration','ScriptDuration','RecalcStyleDuration','LayoutDuration'].includes(m.name))
    .map(m=>[m.name,m.value]));
  const conditions = startupStudy ? ['stock','profiled'] : lookaheadPair ? ['stock','short-lookahead'] :
    fullRefreshStudy ? ['chromium'] : ['source','chromium'];
  for (let pair=1;pair<=(startupStudy || lookaheadPair ? 4 : 8);pair++) {
    const order = pair%2===Number(!reverse) ? conditions : [...conditions].reverse();
    for (const condition of order) {
      const profiled = condition==='profiled' || condition==='short-lookahead';
      const policy = startupStudy || lookaheadPair ? 'chromium' : condition;
      const row = {pair,policy,condition};
      report.trials.push(row);
      let owned, recorder;
      try {
        owned = await launchBrowser(undefined,{extensionDirectory:profiled ? startupDirectory : extensionDirectory});
        report.browser = owned.version.product;
        await owned.rule(url,policy);
        const page = await owned.open('about:blank');
        await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
        await page.send('Page.bringToFront');
        await page.send('Page.enable');
        await page.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+observeLoading.toString()+')('+startupStudy+')'});
        await page.send('Performance.enable');
        const categories = 'benchmark,input,latencyInfo,cc,blink.user_timing,devtools.timeline'+(scrollGapStudy ? ',toplevel' : '');
        if (startupStudy) {
          recorder = await connectTrace(owned,categories);
          await recorder.start();
        }
        const before = await readCpu(page);
        await page.send('Page.navigate',{url});
        row.loading = await until(()=>page.evaluate('globalThis.ndmLoadStudy ?? false').catch(()=>false),'loading window complete',16000);
        assert.ok(row.loading.storefront && row.loading.height>=1480,'Normal scrollable storefront unavailable');
        const after = await readCpu(page);
        row.cpu = Object.fromEntries(Object.entries(before).map(([name,value])=>[name,1000*(after[name]-value)]));
        row.cpuAt = await page.evaluate('performance.now()');
        const measureIdentity = async () => compareRendererIdentity(profiled ? startupExpected : expected,
          await owned.rendererIdentity(page));
        const identity = fullRefreshStudy ? await until(async () => {
          const check = await measureIdentity();
          return check.status === 'match' && check.observed.preset === 'chromium' && check;
        },'themed renderer active after loading checkpoint',5000) : await measureIdentity();
        assert.equal(identity.status,'match');
        row.observedPreset = identity.observed.preset;
        assert.equal(identity.observed.preset,policy==='source' ? null : 'chromium');
        if (startupStudy) assert.equal(row.loading.themed,true,'Simulated Native did not apply by the checkpoint');
        row.identity = identity.status;
        if (!startupStudy) {
          recorder = await connectTrace(owned,categories);
          await recorder.start();
        }
        row.scrollAt = await page.evaluate(`(() => {
          if (scrollY!==0) throw Error('Expected the first scroll');
          const arm = performance.mark('wheel-arm');
          ${scrollGapStudy ? "document.dispatchEvent(new Event('ndm-start-wheel-profile'));" : ''}
          addEventListener('scroll',()=>performance.mark('wheel-observed'),{passive:true,once:true});
          return arm.startTime;
        })()`);
        await page.send('Input.synthesizeScrollGesture',{x:720,y:510,yDistance:-480,speed:1450,gestureSourceType:'mouse',preventFling:true});
        await until(()=>page.evaluate("scrollY>=470 && performance.getEntriesByName('wheel-observed').length>0"),'completed wheel',2500);
        const events = await recorder.stop();
        if (startupStudy) {
          const data = profiled ? (await owned.inRendererWorld(page,function () { return readStartupProfile(); }))[0]?.result : null;
          if (profiled) assert.ok(data?.paths.length>0,'No measured startup phases');
          row.startup = summarizeStartup(events,data,row.loading.cutoff);
          if (pendingStudy && profiled) row.pending = (await owned.inRendererWorld(page,function () {
            return readPendingScanProfile();
          }))[0].result;
          if (followupStudy && profiled) row.followup = (await owned.inRendererWorld(page,function () {
            return readFollowupProfile();
          }))[0].result;
        }
        row.scroll = summarize(events);
      } catch (error) {
        row.error = error.message.slice(0,200);
      } finally {
        recorder?.close();
        try { row.cleanup = await closeBrowser(owned); }
        catch (error) { row.cleanup = error.cleanup; throw error; }
      }
      console.log(JSON.stringify({pair,condition,loading:row.loading,cpu:row.cpu,attributed:row.startup?.paths,
        pending:row.pending,followup:row.followup,fullRefresh:row.scroll?.fullRefresh,error:row.error}));
    }
    if (pair===1 && !report.trials.some(row=>row.loading)) throw Error('Loading observer did not run in either first-pair visit');
  }
  assert.ok(conditions.every(condition=>report.trials.some(row=>row.identity==='match' && row.condition===condition && !row.error)),
    'Every live condition must be verified');
}

async function measureStorefront() {
  const target = 'https://www.amazon.es/?language=es_ES';
  const conditions = earlyRefreshPairs ? Array.from({length:4},(_,index)=>
    index%2===Number(reverse) ? ['source','chromium'] : ['chromium','source']).flat() :
    phases || scopeAudit || readTiming || fullRefreshStudy ? Array(classificationStudy ? 8 : 4).fill('chromium') :
    ['source','chromium','chromium','source'];
  for (const [index,policy] of conditions.entries()) {
    const row = {policy,...(earlyRefreshPairs ? {pair:Math.floor(index/2)+1} : {})};
    report.trials.push(row);
    let ownedBrowser, recorder;
    try {
      ownedBrowser = await launchBrowser(undefined,{extensionDirectory});
      report.browser = ownedBrowser.version.product;
      await ownedBrowser.rule(target,policy);
      const page = await ownedBrowser.open('about:blank');
      await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
      await page.send('Page.bringToFront');
      recorder = await connectTrace(ownedBrowser,'benchmark,input,latencyInfo,cc,blink.user_timing,devtools.timeline'+
        (fullRefreshStudy ? ',toplevel' : ''));
      await page.send('Page.navigate',{url:target});
      const scrollable = "location.origin==='https://www.amazon.es' && !!document.querySelector('#nav-belt') && document.documentElement.scrollHeight-innerHeight>=480";
      const activeTheme = " && getComputedStyle(document.documentElement).getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes'";
      const needsActiveTheme = fullRefreshStudy && policy==='chromium';
      await until(()=>page.evaluate(scrollable + (needsActiveTheme ? activeTheme : '')).catch(()=>false),
        needsActiveTheme ? 'themed scrollable storefront' : 'normal scrollable storefront',10000);
      await recorder.start();
      row.atInput = await page.evaluate(`(() => {
        if (scrollY !== 0) throw Error('Not first scroll');
        const facts = {nodes:document.getElementsByTagName('*').length,height:document.documentElement.scrollHeight,
          state:document.readyState, navigationMs:performance.now()};
        performance.mark('wheel-arm');
        ${fullRefreshStudy ? "document.dispatchEvent(new Event('ndm-start-wheel-profile'));" : ''}
        addEventListener('scroll',()=>performance.mark('wheel-observed'),{passive:true,once:true});
        return facts;
      })()`);
      await page.send('Input.synthesizeScrollGesture',{x:720,y:510,yDistance:-480,speed:1450,gestureSourceType:'mouse',preventFling:true});
      await until(()=>page.evaluate("scrollY >= 470 && performance.getEntriesByName('wheel-observed').length>0"),'completed wheel');
      row.metrics = summarize(await recorder.stop(),await readIntervals(ownedBrowser,page));
      if (scopeAudit) row.startupPasses = (await ownedBrowser.inRendererWorld(page,function () { return readWheelScope(); }))[0].result;
      const identity = compareRendererIdentity(expected, await ownedBrowser.rendererIdentity(page));
      assert.equal(identity.status,'match');
      assert.equal(identity.observed.preset,policy==='source' ? null : 'chromium');
      row.identity = identity.status;
      console.log(JSON.stringify(classificationStudy ? {atInput:row.atInput,presentationMs:row.metrics.presentationMs,
        beforeWheelMs:row.metrics.fullBeforeArrivalMs,refreshes:row.metrics.fullRefresh.map(pass=>({ms:pass.ms,
          targets:pass.targets,classificationMs:pass.classification.ms,slowestInspectionMs:pass.classification.slowest?.ms}))} : row));
    } catch (error) {
      row.error = error.message.slice(0,200);
      console.log(JSON.stringify({policy,error:row.error}));
    } finally {
      recorder?.close();
      row.cleanup = await closeBrowser(ownedBrowser);
    }
  }
  assert.ok(report.trials.some(row=>row.identity==='match'),'No completed live attribution');
  if (earlyRefreshPairs) assert.ok(report.trials.some(row=>row.policy==='source' && row.identity==='match') &&
    report.trials.some(row=>row.policy==='chromium' && row.identity==='match'),'Both early wheel conditions must reach the storefront');
}

async function readIntervals(owner,page) {
  if (!readTiming) return [];
  return (await owner.inRendererWorld(page,function () { return readWheelIntervals(); }))[0].result;
}

function summarize(events, intervals) {
  const arm = events.find(e=>e.name==='wheel-arm');
  const moved = events.find(e=>e.name==='wheel-observed');
  assert.ok(arm && moved && moved.ts >= arm.ts);
  const after = events.filter(e=>e.ts >= arm.ts).sort((a,b)=>a.ts-b.ts);
  const updates = after.filter(e=>e.name==='EventLatency' && e.ph==='b' &&
    ['FIRST_GESTURE_SCROLL_UPDATE','GESTURE_SCROLL_UPDATE'].includes(e.args?.event_latency?.event_type));
  const frames = [];
  for (const update of updates) {
    const track = e=>e.pid === update.pid && update.id2?.local && e.id2?.local === update.id2.local;
    const end = after.find(e=>track(e) && e.name==='EventLatency' && e.ph==='e' && e.ts >= update.ts);
    if (!end) continue;
    const stages = after.filter(e=>track(e) && e.ts >= update.ts && e.ts <= end.ts);
    const submitted = stages.find(e=>e.name==='SubmitCompositorFrameToPresentationCompositorFrame' && e.ph==='b');
    if (!submitted) continue;
    const presentation = stages.find(e=>e.name==='SwapEndToPresentationCompositorFrame' && e.ph==='e');
    if (presentation) frames.push({update, submitted, presentation});
  }
  assert.ok(frames.length, 'No scroll update with a traced presentation stage');
  frames.sort((a,b)=>a.presentation.ts-b.presentation.ts);
  const first = frames[0];
  const arrival = first.update.args.event_latency.scroll_begin_arrival_us;
  assert.ok(arrival >= arm.ts && arrival <= first.presentation.ts, 'Missing compositor scroll begin');
  const dispatch = after.find(e=>gesture ? e.name==='SyntheticGestureTarget::DispatchInputEventToPlatform' && e.args?.type==='MouseWheel' :
    e.name==='RenderWidgetHostImpl::ForwardWheelEvent' && e.args?.dy);
  assert.ok(dispatch && dispatch.ts <= arrival, 'Missing first dispatched wheel');
  function overlap(label, start, end) {
    let opening, sum = 0;
    for (const e of events.filter(e=>e.pid===arm.pid && e.tid===arm.tid && e.name.startsWith('ndm-'+label+'-')).sort((a,b)=>a.ts-b.ts)) {
      if (e.name.endsWith('-start')) opening = e.ts;
      if (e.name.endsWith('-end') && opening !== undefined) {
        sum += Math.max(0,Math.min(e.ts,end)-Math.max(opening,start));
        opening = undefined;
      }
    }
    return sum/1000;
  }
  const fullPasses = [];
  if (phases) {
    let start;
    for (const e of after) {
      if (e.pid !== arm.pid || e.tid !== arm.tid) continue;
      if (e.name==='ndm-full-start') start = e.ts;
      if (start === undefined || !e.name.startsWith('ndm-work:')) continue;
      const samples = JSON.parse(e.name.slice('ndm-work:'.length));
      fullPasses.push({startMs:(start-arm.ts)/1000, durationMs:(e.ts-start)/1000,
        beforeFirstPresentation:e.ts <= first.presentation.ts,
        work:Object.fromEntries(phaseNames.map((key,i)=>[key,{calls:samples[i][0],ms:samples[i][1]}]))});
      start = undefined;
    }
  }
  const refreshDurations = [];
  if (borderPair) {
    let start;
    for (const e of after) {
      if (e.pid!==arm.pid || e.tid!==arm.tid || e.args?.data?.navigationId!==arm.args.data.navigationId) continue;
      if (e.name==='ndm-full-start') start = e.ts;
      if (e.name==='ndm-full-end' && start!==undefined) { refreshDurations.push((e.ts-start)/1000); start=undefined; }
    }
  }
  const gapStudy = scrollGapStudy ? summarizeScrollGaps(events,arm,frames) : undefined;
  return {observerMs:(moved.ts-arm.ts)/1000, presentationMs:(first.presentation.ts-arm.ts)/1000,
    ...(gapStudy ? {gapStudy} : {}),
    ...(fullRefreshStudy ? {fullRefresh:summarizeFullRefresh(events,arm,gapStudy.gaps)} : {}),
    ...(baseline || liveLoading || denseLookaheadPair ? {presentedScrollUpdates:frames.length,
      maxPresentedScrollGapMs:frames.length>1 ? Math.max(...frames.slice(1).map((frame,i)=>(frame.presentation.ts-frames[i].presentation.ts)/1000)) : null} : {}),
    ...(borderPair ? {refreshDurations} : {}),
    ...(readTiming ? {readPasses:correlateReads(events,intervals,arm,first.presentation.ts)} : {}),
    ...(scopeAudit ? {scopePasses:after.filter(e=>e.pid===arm.pid && e.tid===arm.tid && e.name.startsWith('ndm-scope:'))
      .map(e=>({...JSON.parse(e.name.slice(10)),endsBeforePresentation:e.ts<=first.presentation.ts}))} : {}),
    armToDispatchMs:(dispatch.ts-arm.ts)/1000, dispatchToPresentationMs:(first.presentation.ts-dispatch.ts)/1000,
    dispatchToSubmitMs:(first.submitted.ts-dispatch.ts)/1000, submitToPresentationMs:(first.presentation.ts-first.submitted.ts)/1000,
    toCompositorMs:(arrival-arm.ts)/1000, compositorToPresentationMs:(first.presentation.ts-arrival)/1000,
    fullBeforeArrivalMs:overlap('full',arm.ts,arrival), idleBeforeArrivalMs:overlap('idle',arm.ts,arrival),
    fullToPresentationMs:overlap('full',arm.ts,first.presentation.ts), idleToPresentationMs:overlap('idle',arm.ts,first.presentation.ts),
    idlePostponements:after.filter(e=>e.name==='ndm-idle-postponed').length,
    firstPresentedUpdate:first.update.args.event_latency.event_type, ...(phases ? {fullPasses} : {})};
}
