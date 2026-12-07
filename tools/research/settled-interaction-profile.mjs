import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launchBrowser, closeBrowser, root, until} from '../../scripts/dev/diagnostics/browser.mjs';
import {compareRendererIdentity, expectedRendererIdentity, initializerFingerprint} from '../../scripts/dev/diagnostics/identity.mjs';
import {sourceHashes} from '../../scripts/dev/diagnostics/metrics.mjs';
import {startServer} from '../../scripts/dev/diagnostics/server.mjs';
import {connectTrace,scrollPresentation} from './browser-trace.mjs';
import {matchFilmstrip} from './reveal-trace.mjs';
import {installSkipAudit} from './carousel-skip-audit.mjs';
import {installStyleReadStudy} from './carousel-style-reads.mjs';
import {installPaintPhaseProbe} from './carousel-paint-phases.mjs';
import {installBackgroundReadStudy} from './carousel-background-read.mjs';
import {installPaintGroupStudy} from './carousel-paint-groups.mjs';
import {installDrainProbe, summarizeDrainTrace} from './carousel-drain-profile.mjs';
import {installIdleHandoff} from './carousel-idle-handoff.mjs';

const film = process.argv.includes('--film');
const pilot = process.argv.includes('--pilot');
const reverse = process.argv.includes('--reverse');
const attribute = process.argv.includes('--attribute');
const auditSkip = process.argv.includes('--audit-skip');
const styleReads = process.argv.includes('--style-reads');
const backgroundReads = process.argv.includes('--background-reads');
const paintGroups = process.argv.includes('--paint-groups');
const idleHandoff = process.argv.includes('--idle-handoff');
const compareReads = styleReads || backgroundReads || paintGroups || idleHandoff;
const verifyReads = process.argv.includes('--verify-reads');
const paintPhases = process.argv.includes('--paint-phases');
const samplePaintPhases = process.argv.includes('--sample-paint-phases');
const drainProfile = process.argv.includes('--drain-profile');
const drainTargets = process.argv.includes('--drain-targets');
assert.ok(!drainTargets || drainProfile,'Count repeated inspections only in a drain profile');
assert.ok(!drainProfile || (!compareReads && !attribute && !auditSkip && !paintPhases && !film),'Profile queue drain separately');
assert.ok(!samplePaintPhases || paintPhases, 'Sample property reads only in paint phase attribution');
assert.ok([styleReads,backgroundReads,paintGroups,idleHandoff].filter(Boolean).length<=1,'Choose one paint candidate');
assert.ok(!paintPhases || (!compareReads && !attribute && !auditSkip && !film), 'Run paint phase attribution separately');
assert.ok(!compareReads || (!attribute && !auditSkip), 'Run style sharing as a separate experiment');
assert.ok(!verifyReads || (compareReads && !film), 'Verify style reads separately from filmstrip capture');
assert.ok(!auditSkip || (!attribute && !film), 'Run the skip audit separately from timing attribution and film');
assert.ok(!attribute || !film,'Attribute the click separately from filmstrip capture');
const directory = path.join(root,'research-artifacts','diagnostics','settled-interaction-'+Date.now());
const extension = path.join(directory,'extension');
const candidateExtension = path.join(directory,'candidate');
const report = {start:await sourceHashes(),film,pilot,reverse,attribute,auditSkip,styleReads,backgroundReads,paintGroups,verifyReads,paintPhases,samplePaintPhases,
  drainProfile,drainTargets,idleHandoff,firstContentfulPaintGuard:true,visits:[]};
await mkdir(directory,{recursive:true});
await cp(path.join(root,'extension'),extension,{recursive:true});
const rendererFile = path.join(extension,'website-theme.js');
let renderer = (await readFile(rendererFile,'utf8')).replace(/\r\n/g,'\n');
const init = '  requestPreset();\n})();';
assert.equal(renderer.split(init).length,2);
if (attribute) {
  const wrappers = [];
  for (const name of ['paintStateBeforeFrame','paintVisibleSurfaces','flushViewport','inspectLocal','applyRoles','paintBatch']) {
    const signature='function '+name+'(';
    assert.equal(renderer.split(signature).length,2,signature);
    renderer=renderer.replace(signature,'function measured_'+name+'(');
    wrappers.push(`function ${name}(...args) {
      if (!settledClickMeasuring) return measured_${name}(...args);
      const label='${name}:'+ ++settledClickSequence + ':' + (args[0]?.length ?? 0);
      performance.mark('settled-begin:'+label);
      try { return measured_${name}(...args); }
      finally { performance.mark('settled-end:'+label); }
    }`);
  }
  renderer=renderer.replace(init,[
    '  let settledClickMeasuring = false, settledClickSequence = 0;',
    '  globalThis.settledMeasureClick = () => { settledClickMeasuring = true; };',
    ...wrappers,init
  ].join('\n'));
}
if (auditSkip) renderer = installSkipAudit(renderer, init);
if (drainProfile) renderer = installDrainProbe(renderer,init,{targets:drainTargets});
renderer = renderer.replace(init, `  globalThis.settledInteractionBusy = () => Boolean(elements || pending.size ||
    dirtySurfaces.size || idleBatch !== undefined || viewportFrame !== undefined || hoverFrame !== undefined ||
    chromiumRefreshTimer !== undefined || deferredRefreshTimer !== undefined || horizontalScrollTimer !== undefined);
`+init);
const expected = await expectedRendererIdentity();
const candidateExpected = structuredClone(expected);
if (compareReads || paintPhases) {
  await cp(extension,candidateExtension,{recursive:true});
  const installReadStudy = idleHandoff ? installIdleHandoff : paintGroups ? installPaintGroupStudy :
    backgroundReads ? installBackgroundReadStudy : installStyleReadStudy;
  const candidate = paintPhases ? installPaintPhaseProbe(renderer,init,{properties:true,sampleStride:samplePaintPhases?4:1}) :
    installReadStudy(renderer,init,{share:true,audit:verifyReads});
  await writeFile(path.join(candidateExtension,'website-theme.js'),candidate);
  candidateExpected.initialized.renderer = initializerFingerprint(candidate,'nativeDarkModeWebsiteTheme');
  if (paintPhases) renderer = installPaintPhaseProbe(renderer,init,{properties:false});
  else if (verifyReads) renderer = installReadStudy(renderer,init,{share:false,audit:true});
}
await writeFile(rendererFile,renderer);
expected.initialized.renderer = initializerFingerprint(renderer,'nativeDarkModeWebsiteTheme');
const references = new Map();
const outputReferences = new Map();
const server = await startServer();

function isThemed(mode) {
  return mode==='themed' || mode==='candidate' || mode==='stock-repeat';
}

function installInput(kind, filmstrip) {
  const track = document.querySelector('.probe-track');
  const subject = track ? track.querySelector('.motion-dependent') :
    [...document.querySelectorAll('.tile')].find(tile=>tile.getBoundingClientRect().top>=innerHeight+30 &&
      tile.getBoundingClientRect().top<innerHeight+160);
  if (!subject) throw Error('Missing motion paint probe');
  const control = track ? track.querySelector('.motion-control') : document.querySelector('h1');
  const marker = document.createElement('canvas');
  let state;
  const rect = node => node.getBoundingClientRect();
  const trackedCard = subject.closest('.card');
  const ink = trackedCard?.querySelector('.ink-parent span');
  const border = trackedCard?.querySelector('.ink-frame');
  const status = trackedCard?.querySelectorAll('#ink-state span');
  const stable = trackedCard?.querySelector('.ink-control');
  const imageMotion = trackedCard?.querySelector('.image-motion');
  const imageAnimation = trackedCard?.querySelector('.image-animation');
  const imageControl = trackedCard?.querySelector('.image-control');
  const edgeProbes = trackedCard?.querySelectorAll('.edge-probe');
  const read = () => {
    const paint = [subject,control].map(node=>getComputedStyle(node).backgroundColor);
    if (ink) paint.push(getComputedStyle(ink).color, getComputedStyle(border,'::before').borderRightColor,
      [...status].map(node=>getComputedStyle(node).color), getComputedStyle(stable).color);
    if (imageMotion) paint.push(...[imageMotion,imageAnimation,imageControl].map(node=>getComputedStyle(node).backgroundImage),
      getComputedStyle(imageControl,'::before').backgroundImage);
    if (edgeProbes?.length) paint.push(...[...edgeProbes].map(node=>{
      const style = getComputedStyle(node);
      return [style.outlineStyle,style.outlineWidth,style.outlineOffset];
    }));
    return paint;
  };
  const position = () => track ? rect(track).left : scrollY;
  if (filmstrip) {
    marker.width = marker.height = 24;
    marker.style.cssText = 'position:absolute;pointer-events:none;z-index:1';
    const canvas = marker.getContext('2d');
    canvas.fillStyle = '#ff00fe';
    canvas.fillRect(0,0,24,24);
    if (track) {
      marker.style.left = subject.offsetLeft+'px';
      marker.style.top = (subject.offsetTop-25)+'px';
      subject.parentElement.append(marker);
    } else {
      marker.style.left = '12px';
      marker.style.top = (rect(subject).top+scrollY+10)+'px';
      document.body.append(marker);
    }
  }
  window.settledInput = {
    arm(direction) {
      const start = position();
      const prior = read();
      const box = rect(subject), location = rect(marker);
      state = {start,prior,frames:[],probe:{axis:track?'x':'y',locator:[location.x,location.y],
        sample:[box.x+box.width/2,box.y+box.height/2],viewport:[innerWidth,innerHeight]}};
      if (track) document.getElementById(direction).addEventListener('click', event=>{
        if (!event.isTrusted) throw Error('Expected physical browser input');
        performance.mark('settled-input-click');
        state.click = performance.now();
      },{capture:true,once:true});
      else addEventListener('scroll',()=>performance.mark('settled-wheel-observed'),{passive:true,once:true});
      performance.mark('settled-input-arm');
      const current = state;
      function frame(now) {
        if (state !== current || current.done) return;
        const displacement = position()-start;
        current.frames.push(now);
        if (Math.abs(displacement)>=2 && current.first===undefined) {
          performance.mark('settled-first-motion');
          current.first = performance.now();
          current.firstPaint = read();
        }
        if (!track && current.firstReveal===undefined) {
          const box = rect(subject);
          if (box.top>=0 && box.top+8<innerHeight) current.firstReveal = read();
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    },
    complete() {
      return state?.first!==undefined && (track ? track.getAnimations().length===0 : Math.abs(position()-state.start-420)<=1);
    },
    finish() {
      state.done = true;
      performance.mark('settled-input-end');
      return {...state,end:position(),settled:read()};
    }
  };
}

async function filmEvidence(events, arm, input, folder) {
  const shots = matchFilmstrip(events,arm);
  await mkdir(folder,{recursive:true});
  const frames = [];
  for (const [index,{snapshot,...frame}] of shots.entries()) {
    const file = index+'.jpg';
    await writeFile(path.join(folder,file),Buffer.from(snapshot,'base64'));
    frames.push({file,...frame});
  }
  const script = fileURLToPath(new URL('./settled-motion-pixels.py',import.meta.url));
  const read = JSON.parse(execFileSync('python',[script,folder],{input:JSON.stringify({frames,probe:input.probe}),encoding:'utf8'}));
  const moves = read.filter(frame=>frame.presentedMs!==null && Math.abs(frame.delta)>=3).sort((a,b)=>a.presentedMs-b.presentedMs);
  const first = moves.find(frame=>frame.pixel);
  if (!first?.pixel) return {frames:read, firstLocatedPaint:'unobserved'};
  const near = css => css.match(/\d+/g).slice(0,3).every((component,index)=>Math.abs(+component-first.pixel[index])<=16);
  const click = events.find(event=>event.name==='settled-input-click');
  return {frames:read,firstLocatedPaint:near(input.settled[0])?'settled':near(input.prior[0])?'previous':'other',
    firstLocatedMovementMs:first.presentedMs,
    clickToLocatedPresentationMs:click ? first.presentedMs-(click.ts-arm.ts)/1000 : undefined};
}

function clickAttribution(events) {
  const click=events.find(event=>event.name==='settled-input-click');
  const motion=events.find(event=>event.name==='settled-first-motion');
  assert.ok(click && motion && click.pid===motion.pid && click.tid===motion.tid && motion.ts>=click.ts);
  const begin = new Map(), intervals = [], style = [];
  function duration(left,right) { return Math.max(0,Math.min(right,motion.ts)-Math.max(left,click.ts))/1000; }
  for (const event of events.filter(event=>event.pid===click.pid && event.tid===click.tid).sort((a,b)=>a.ts-b.ts)) {
    if (event.name.startsWith('settled-begin:')) begin.set(event.name.slice(14),event.ts);
    else if (event.name.startsWith('settled-end:')) {
      const key=event.name.slice(12), start=begin.get(key);
      const [name,,count]=key.split(':');
      if (start!==undefined && duration(start,event.ts)>0) intervals.push({name,count:+count,ms:duration(start,event.ts)});
    } else if (event.ph==='X' && ['UpdateLayoutTree','Layout'].includes(event.name)) {
      const left=Math.max(click.ts,event.ts),right=Math.min(motion.ts,event.ts+event.dur);
      if (right>left) {
        const last=style.at(-1);
        if (last && last[1]>=left) last[1]=Math.max(last[1],right);
        else style.push([left,right]);
      }
    }
  }
  return {intervals,browserStyleLayoutMs:style.reduce((sum,[left,right])=>sum+(right-left)/1000,0)};
}

function offscreenPaint() {
  const swatch = document.querySelector('.far-swatch');
  const bounds = swatch.getBoundingClientRect(), clip = swatch.closest('.probe-window').getBoundingClientRect();
  return {color:getComputedStyle(swatch).backgroundColor,visible:bounds.left<clip.right && bounds.right>clip.left};
}

async function visit(browser, mode, kind, block) {
  const row = {mode,kind,block,actions:[]};
  report.visits.push(row);
  const url = server.base+'/fixtures/diagnostics/'+(kind==='scroll'?'dynamic-catalogue.html?cards=300&css=heavy':
    'inline-motion-dependency.html'+(kind==='ancestor'?'?foreground=ancestor':kind==='image-motion'?'?background-motion':
      kind==='paint-groups'?'?background-motion&paint-groups':kind==='handoff'?'?handoff':''));
  if (mode!=='clean') await browser.rule(url,isThemed(mode)?'chromium':'source',kind==='paint-groups'?'maximum':'off');
  const page = await browser.open('about:blank');
  let recorder;
  try {
    await page.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await page.send('Page.bringToFront');
    await page.send('Page.navigate',{url});
    await until(()=>page.evaluate('document.documentElement?.dataset.fixtureReady==="yes"').catch(()=>false),'fixed fixture ready');
    await page.evaluate('('+installInput.toString()+')('+JSON.stringify(kind)+','+film+')');
    const drain = async () => {
      if (mode!=='clean') await until(async()=>!(await browser.inRendererWorld(page,function () {
        return settledInteractionBusy();
      }))[0].result,'renderer queues empty');
    };
    if (mode!=='clean') await until(async()=>{
      const identity=compareRendererIdentity(mode==='candidate'?candidateExpected:expected,await browser.rendererIdentity(page));
      return identity.status==='match' && identity.observed.preset===(isThemed(mode)?'chromium':null);
    },'verified renderer condition');
    row.firstContentfulPaintMs = await until(()=>page.evaluate(
      'document.readyState==="complete" && performance.getEntriesByName("first-contentful-paint")[0]?.startTime'),
    'fixture first contentful paint');
    await page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
    await drain();
    const readOffscreen = '(()=>{return ('+offscreenPaint.toString()+')();})()';
    const initialOffscreen = kind==='handoff' ? await page.evaluate(readOffscreen) : undefined;
    if (initialOffscreen) assert.equal(initialOffscreen.visible,false);
    await page.send('Performance.enable');
    const tasks = async()=> (await page.send('Performance.getMetrics')).metrics.find(metric=>metric.name==='TaskDuration').value;
    recorder = await connectTrace(browser,'benchmark,input,latencyInfo,cc,blink.user_timing,devtools.timeline,toplevel'+
      (film?',disabled-by-default-devtools.screenshot':''),film?page:undefined);
    const directions = kind==='scroll'?['down']:auditSkip?['next','previous','next','previous']:['next','previous'];
    for (const direction of directions) {
      let point;
      if (kind!=='scroll') {
        point=await page.evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(direction)}),r=e.getBoundingClientRect();
          const x=r.x+r.width/2,y=r.y+r.height/2;return e===document.elementFromPoint(x,y)?{x,y}:null;})()`);
        assert.ok(point,'Missing hit-tested carousel control');
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
        await drain();
      }
      await recorder.start();
      if (attribute && mode!=='clean') await browser.inRendererWorld(page,function () {settledMeasureClick();});
      if (auditSkip && mode==='themed') await browser.inRendererWorld(page,function () {settledStartSkipAudit();});
      if (verifyReads && isThemed(mode)) await browser.inRendererWorld(page,function () {settledStartStyleReadAudit();});
      if (paintPhases) await browser.inRendererWorld(page,function (offset) {settledStartPaintPhases(offset);},[block]);
      if (drainProfile && mode==='themed') {
        await browser.inRendererWorld(page,function () {settledStartDrainProbe();});
      }
      const before = await tasks();
      await page.evaluate('settledInput.arm('+JSON.stringify(direction)+')');
      if (kind==='scroll') await page.send('Input.synthesizeScrollGesture',
        {x:730,y:550,yDistance:-420,speed:1100,gestureSourceType:'mouse',preventFling:true});
      else for (const type of ['mousePressed','mouseReleased']) await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
      await until(()=>page.evaluate('settledInput.complete()'),'interaction completed');
      const endOfMotion = await tasks();
      await drain();
      const after = await tasks();
      const input = await page.evaluate('settledInput.finish()');
      const capturedDrain = drainProfile && mode==='themed' ?
        (await browser.inRendererWorld(page,function () {return settledFinishDrainProbe();}))[0].result : undefined;
      const events = await recorder.stop();
      const arm = events.find(event=>event.name==='settled-input-arm');
      assert.ok(arm && input.firstPaint && input.settled);
      const result = {direction,taskMotionMs:1000*(endOfMotion-before),taskDrainMs:1000*(after-before),
        firstPaint:input.firstPaint,firstReveal:input.firstReveal,settled:input.settled};
      if (kind==='scroll') {
        assert.ok(Math.abs(input.end-input.start-420)<=1);
        assert.deepEqual(input.firstReveal,input.settled,'wrong colour on first sampled scroll reveal');
        Object.assign(result,scrollPresentation(events,arm));
      } else {
        assert.ok(Number.isFinite(input.click) && Math.abs(Math.abs(input.end-input.start)-489)<=1);
        result.clickToMotionSampleMs = input.first-input.click;
        result.firstPaintMatches = JSON.stringify(input.firstPaint)===JSON.stringify(input.settled);
        if (compareReads || paintPhases || drainProfile) assert.ok(result.firstPaintMatches,'Stale paint at first sampled motion');
        if (drainProfile) result.drainAttribution = summarizeDrainTrace(events,capturedDrain);
        if (idleHandoff && verifyReads && isThemed(mode)) {
          result.handoffAudit = (await browser.inRendererWorld(page,function () {return settledFinishStyleReadAudit();}))[0].result;
          assert.equal(result.handoffAudit.wrong,0,'A matched idle handoff returned a paint rule in stock');
          if (kind!=='ancestor') {
            assert.ok(result.handoffAudit.matched>0,'Expected eligible idle handoff samples');
            assert.ok(result.handoffAudit.idleInspected>0,'Expected additional idle inspections');
            if (mode==='candidate') assert.equal(result.handoffAudit.reused,result.handoffAudit.matched);
          }
        } else if (paintPhases || (verifyReads && isThemed(mode))) {
          const audits = (await browser.inRendererWorld(page,function (phases) {
            return phases ? settledFinishPaintPhases() : settledFinishStyleReadAudit();
          },[paintPhases]))[0].result;
          assert.ok(audits.length,'Expected an audited viewport batch');
          const measured = audits.map(({comparisons, ...counts})=>({
            ...counts, outputs: comparisons.length,
            paintHash: createHash('sha256').update(JSON.stringify(comparisons)).digest('hex')
          }));
          if (backgroundReads) {
            assert.ok(measured.every(batch=>batch.repeatedReads>0),'Expected repeated background image reads');
            assert.ok(measured.every(batch=>batch.changedValues===0),'Computed background changed during a cached interval');
            if (kind==='image-motion') assert.ok(measured.some(batch=>batch.imageReads>0),'Expected visible image samples');
          }
          if (paintGroups) {
            assert.ok(measured.every(batch=>batch.imageIneligible>0),'Expected elements without a background image');
            if (kind==='paint-groups') {
              assert.ok(measured.some(batch=>batch.imageEligible>0 && batch.separatorEligible>0),'Missing positive gates');
            } else assert.ok(measured.every(batch=>batch.separatorIneligible>0),'Expected disabled emphasis');
          }
          const comparisonKey = [block,kind,direction].join(':');
          const hashes = measured.map(result=>result.paintHash);
          if (!outputReferences.has(comparisonKey)) outputReferences.set(comparisonKey,hashes);
          assert.deepEqual(hashes,outputReferences.get(comparisonKey),'Viewport paint outputs differ');
          result[paintPhases?'paintPhaseAudit':'styleReadAudit'] = measured;
        }
        if (attribute) result.attribution=clickAttribution(events);
        if (paintPhases) result.browserStyleLayoutMs = clickAttribution(events).browserStyleLayoutMs;
        if (auditSkip && mode==='themed') {
          result.skipAudit = (await browser.inRendererWorld(page,function () {return settledFinishSkipAudit();}))[0].result;
          assert.ok(result.skipAudit.length, 'Expected a large inspection batch');
        }
        assert.equal(input.prior[1],input.settled[1],'unaffected carousel control changed');
        assert.notEqual(input.prior[0],input.settled[0],'authored motion work did not run');
        if (kind==='ancestor') {
          assert.notEqual(input.prior[2],input.settled[2],'inherited ink did not change');
          assert.notEqual(input.prior[3],input.settled[3],'generated border did not change');
          assert.equal(input.prior[5],input.settled[5],'stable ink changed');
        }
        if (kind==='image-motion' || kind==='paint-groups') {
          assert.notEqual(input.prior[2],input.settled[2],'Track selector did not change the background image');
          assert.notEqual(input.prior[3],input.settled[3],'The paused animation did not change the background image');
          assert.deepEqual(input.prior.slice(4),input.settled.slice(4),'The image controls changed');
        }
        if (kind==='paint-groups') {
          const [clipped,open] = input.settled.slice(6);
          assert.equal(open[0],'none','Open panel unexpectedly gained an outline');
          if (isThemed(mode)) {
            assert.equal(clipped[0],'solid','Clipped panel needs an emphasized outline');
            assert.ok(parseFloat(clipped[1])>0 && parseFloat(clipped[2])<0,'Expected an inward outline');
          } else assert.equal(clipped[0],'none','Unexpected authored outline');
        }
      }
      const key=[isThemed(mode)?'themed':'authored',kind,direction].join(':');
      if (!references.has(key)) references.set(key,input.settled);
      assert.deepEqual(input.settled,references.get(key));
      if (initialOffscreen) {
        result.offscreen = await page.evaluate(readOffscreen);
        assert.equal(result.offscreen.visible,false,'Far card entered the viewport too early');
        assert.notEqual(result.offscreen.color,initialOffscreen.color,'Idle scan did not update the offscreen swatch');
        const offscreenKey = key+':offscreen';
        if (!references.has(offscreenKey)) references.set(offscreenKey,result.offscreen);
        assert.deepEqual(result.offscreen,references.get(offscreenKey),'Offscreen paint differs between copies');
      }
      if (kind==='paint-groups') {
        const source = references.get(['authored',kind,direction].join(':'));
        const themed = references.get(['themed',kind,direction].join(':'));
        if (source && themed) {
          assert.notEqual(source[4],themed[4],'Expected the own-background group to repair the light gradient');
          assert.equal(source[5],themed[5],'Generated image should retain its authored value');
        }
      }
      if(film) result.film=await filmEvidence(events,arm,input,path.join(directory,[block,mode,kind,direction].join('-')));
      row.actions.push(result);
      const skipAudit = result.skipAudit?.map(({changedExamples, ...counts})=>counts);
      const paintPhaseAudit = result.paintPhaseAudit?.map(({phases, ...batch})=>({
        ...batch, phases:Object.fromEntries(Object.entries(phases).map(([name,{reads,...totals}])=>[name,totals]))
      }));
      const drainAttribution = result.drainAttribution && {...result.drainAttribution,passes:result.drainAttribution.passes.length};
      console.log(JSON.stringify({block,mode,kind,...result,skipAudit,paintPhaseAudit,drainAttribution,film:result.film?.firstLocatedPaint}));
    }
    if (initialOffscreen) {
      const expectedPaint = row.actions.at(-1).offscreen.color;
      const point = await page.evaluate(`(()=>{
        const rect=document.getElementById('far').getBoundingClientRect();
        return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
      })()`);
      await page.evaluate(`(() => {
        const read = ${offscreenPaint.toString()};
        document.getElementById('far').addEventListener('click',event=>{
          if (!event.isTrusted) throw Error('Expected physical browser input');
          function check() {
            const paint = read();
            if (paint.visible) window.firstFarPaint = paint.color;
            else requestAnimationFrame(check);
          }
          requestAnimationFrame(check);
        },{once:true});
      })()`);
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      for (const type of ['mousePressed','mouseReleased']) await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
      row.firstFarPaint = await until(()=>page.evaluate('window.firstFarPaint'),'first far-card reveal');
      assert.equal(row.firstFarPaint,expectedPaint,'Stale first sampled paint on the far card');
      await until(()=>page.evaluate('document.querySelector(".probe-track").getAnimations().length===0'),'far-card motion completed');
      await drain();
      assert.equal((await page.evaluate(readOffscreen)).color,expectedPaint,'Far card changed after the first reveal');
    }
    row.status='complete';
  } finally { recorder?.close(); await page.close(); }
}

try {
  const conditions = drainTargets ? ['themed'] : (backgroundReads || paintGroups || idleHandoff) && verifyReads ? ['clean','themed','candidate'] :
    verifyReads || paintPhases ? ['themed','candidate'] : compareReads ? ['clean','themed','candidate','stock-repeat'] :
    auditSkip || attribute ? ['excluded','themed'] : ['clean','excluded','themed'];
  const blocks = pilot ? 1 : paintPhases ? 4 : verifyReads ? 2 : compareReads ? 4 : attribute||auditSkip||drainProfile ? 3 : 6;
  for (let block=0;block<blocks;block++) {
    const at = block%conditions.length;
    const order = compareReads && !verifyReads ? [0,1,3,2].map(offset=>conditions[(at+offset)%conditions.length]) :
      [...conditions.slice(at),...conditions.slice(0,at)];
    if ((block>=3&&!compareReads&&!paintPhases)!==reverse) order.reverse();
    for (const mode of order) {
      const browser = await launchBrowser(undefined,{extensionDirectory:mode==='clean'?null:
        mode==='candidate'?candidateExtension:extension});
      const run={mode,block,version:browser.version.product};
      (report.browsers ??= []).push(run);
      try {
        const routes=idleHandoff && verifyReads ? ['carousel','ancestor','handoff'] :
          paintGroups && verifyReads ? ['carousel','ancestor','paint-groups'] :
          backgroundReads && verifyReads ? ['carousel','ancestor','image-motion'] :
          auditSkip || compareReads || paintPhases || drainProfile ? ['carousel','ancestor'] : attribute ? ['carousel'] :
          block%2?['carousel','scroll']:['scroll','carousel'];
        for (const kind of routes) await visit(browser,mode,kind,block);
      } finally { run.cleanup=await closeBrowser(browser); }
    }
  }
  report.status='complete';
} catch (error) {
  report.status='failed';
  report.error=error.message;
  throw error;
} finally {
  report.end=await sourceHashes();
  await server.close();
  await writeFile(path.join(directory,'results.json'),JSON.stringify(report,null,2));
  console.log(directory);
  assert.deepEqual(report.start,report.end);
}
