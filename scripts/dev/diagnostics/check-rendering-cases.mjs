// Independent fixture expectations: sample displayed ink, retain negative controls,
// and assert computed geometry instead of trusting renderer classification tokens.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMetrics, sourceHashes } from './metrics.mjs';
import { assertEvidence, writeFailureEvidence, failureSignature } from './failure.mjs';
import { expectedRendererIdentity, compareRendererIdentity } from './identity.mjs';
import { startServer } from './server.mjs';
import { launchBrowser, closeBrowser, root, until } from './browser.mjs';
import { color, contrast, composite } from '../../../tools/diagnostics/analysis.mjs';
import { selectRenderingCases, expectedCaseVariants, resultVariants, caseListing } from './case-selection.mjs';
import { decodeScreenshotPng } from './png-pixels.mjs';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--list-cases') { console.table(caseListing()); process.exit(0); }
if (args.length && (args.length !== 2 || !['--groups','--cases'].includes(args[0]))) throw Error('Use --groups GROUPS, --cases IDS or --list-cases');
const selection = selectRenderingCases(args.length ? { [args[0].slice(2)]: args[1] } : {});
const selected = selection.mode === 'groups' ? selection.requestedGroups : selection.groups;
let server, browser, page, primaryError, outcome = 'failed', evidenceContext = { caseId: 'unscoped' }, abortRequested = false, abortReason, abortDeadline;
function checkAborted() { if (abortRequested) { const error = Error('Shared run aborted: ' + abortReason); error.name = 'AbortError'; throw error; } }
function requestAbort(reason) {
  if (abortRequested) return;
  abortRequested = true; abortReason = reason;
  // Leave time for the parent's 45-second grace, including startup and failure evidence.
  abortDeadline = setTimeout(() => { console.error('Cooperative cleanup exceeded 40 seconds; cleanup remains unconfirmed.'); process.exit(1); }, 40000);
  abortDeadline.unref();
  void browser?.close().catch(() => {});
}
const abortMessage = message => {
  if (message?.type !== 'abort-shared-run') return;
  requestAbort('parent-cancelled');
};
const parentDisconnected = () => requestAbort('parent-disconnected');
if (process.send) { process.on('message', abortMessage); process.once('disconnect', parentDisconnected); }
const started = performance.now();
const results = [];
const directory = path.join(root, 'research-artifacts', 'diagnostics'); await mkdir(directory, { recursive: true });
const runDirectory = path.join(directory, 'shared-' + Date.now() + '-' + randomUUID().slice(0, 8));
await mkdir(runDirectory, { recursive: true });
if(process.connected)process.send({type:'shared-run-started',directory:path.relative(root,runDirectory).replaceAll('\\','/')},()=>{});
const environment = { platform: process.platform, node: process.version, groups: selected, selection, ...await sourceHashes(), expectedRendererIdentity: await expectedRendererIdentity() };
const metrics = createMetrics({ category: 'shared', sessionId: process.env.NDM_METRICS_SESSION, hashes: environment, scope: [selection.mode,...(selection.mode==='cases'?selection.requestedCases:selected)] });
environment.sessionId = metrics.sessionId; environment.runId = metrics.runId;
const finishRun = metrics.start('run', { artifact: path.relative(root, runDirectory).replaceAll('\\', '/') });
try {
  checkAborted();
  server = await startServer();
  browser = await metrics.measure('browser-startup', () => launchBrowser());
  checkAborted();
  environment.browser = browser.version.product;
  environment.browserIsolation = browser.isolation;
  await writeFile(path.join(runDirectory, 'run.json'), JSON.stringify({ status: 'running', environment }, null, 2));
  page = await browser.open('about:blank');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
  const caseExecutions = [];
  async function runCase(id, action) {
    checkAborted();
    if (!selection.units.includes(id)) return;
    evidenceContext = { caseId: id };
    const first = results.length, started = performance.now();
    await metrics.measure('case', async () => {
      await action();
      checkAborted();
      const expected = expectedCaseVariants(id), actual = resultVariants(results.slice(first));
      assertEvidence(JSON.stringify(actual) === JSON.stringify(expected), 'case-result-inventory', { variants: expected }, { variants: actual }, {caseId:id});
    }, {caseId:id});
    caseExecutions.push({id,results:results.length-first,durationMs:performance.now()-started});
  }
  console.log(`Rendering scope: ${selection.mode}; requested cases: ${selection.requestedCases.join(',') || '(none)'}; included cases: ${selection.includedCases.join(',')}; companions: ${selection.companions.join(',') || '(none)'}. Expected combinations: ${selection.expectedResults}.`);
  async function settled(read, accepts, label) {
    let previous, since=0;
    return until(async()=>{
      checkAborted();
      const facts=await read(),key=JSON.stringify(facts),now=performance.now();
      if(!accepts(facts)){previous=undefined;since=0;return false;}
      if(key!==previous){previous=key;since=now;return false;}
      return now-since>=200&&facts;
    },label);
  }
  async function sourcePaint(read, label) {
    // A source snapshot must follow the actual Off handoff in this document,
    // not merely DOM readiness. Keep pending controller/frame replies explicit.
    const sample = await settled(async () => {
      const identity = compareRendererIdentity(environment.expectedRendererIdentity, await browser.rendererIdentity(page));
      return { ready: identity.status === 'match' && identity.observed.preset === null, paint: await read() };
    }, sample => sample.ready, label + ' source handoff');
    return sample.paint;
  }
  async function open(group) {
    const url = `${server.base}/fixtures/diagnostics/specimens.html?group=${group}`;
    await browser.rule(url, 'source'); await page.send('Page.navigate', { url });
    await until(() => page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"), 'fixture ' + group);
    await page.evaluate('Promise.all([...document.images].map(i=>i.decode()))'); return url;
  }
  await runCase('kotlin-blog-header', async () => {
    const url = server.base + '/fixtures/diagnostics/kotlin-blog-header.html';
    const viewport = {width:1920,height:1000,deviceScaleFactor:1,mobile:false};
    await page.send('Emulation.setDeviceMetricsOverride', viewport);
    try {
      await browser.rule(url, 'source');
      await page.send('Page.navigate', {url});
      await until(() => page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"), 'Kotlin header assets decoded');
      const read = () => page.evaluate(`(() => {
        const layer = (node, pseudo) => {
          const style = getComputedStyle(node, pseudo);
          return {fill:style.backgroundColor, ink:style.webkitTextFillColor, content:style.content, font:style.fontFamily,
            box:[style.width,style.height,style.left,style.top,style.paddingLeft,style.paddingRight,style.boxSizing]};
        };
        return Object.fromEntries([...document.querySelectorAll('[id]')].map(node => {
          const box = node.getBoundingClientRect();
          return [node.id,{rect:[box.x,box.y,box.width,box.height],src:node.currentSrc,
            alt:node.alt,main:layer(node),before:layer(node,'::before'),after:layer(node,'::after')}];
        }));
      })()`);
      const capture = async () => decodeScreenshotPng(Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
      const pixel = (shot,x,y) => {
        const offset = (Math.floor(y)*shot.width+Math.floor(x))*4;
        return [...shot.pixels.subarray(offset,offset+3),1];
      };
      const source = await sourcePaint(read, 'Kotlin header authored paint');
      const original = await capture();
      const [x,y] = source.wordmark.rect;
      const [menuX,menuY,,menuHeight] = source.menu.rect;
      const navY = menuY + menuHeight / 2;
      const emblem = pixel(original,x+5,y+10);
      assert.deepEqual(source.wordmark.rect.slice(2), [174,48]);
      assert.deepEqual(pixel(original,x+70,y+12), [0,0,0,1]);
      assert.equal(source.menu.main.fill, 'rgb(255, 255, 255)');
      assert.equal(source.menu.before.fill, source.menu.main.fill);
      assert.equal(source.menu.after.fill, source.menu.main.fill);
      assert.equal(source.menu.before.box[0], '9999px');
      assert.equal(source.menu.after.box[0], '9999px');
      assert.equal(source.menu.before.box[6], 'border-box');
      assert.equal(source.menu.after.box[6], 'border-box');
      assert.equal(source.different.after.box[0], '10023px');
      assert.equal(source.warning.before.font, 'icomoon');
      assert.equal(source.warning.before.ink, 'rgb(25, 25, 28)');
      const repaired = f => f.wordmark.main.content.startsWith('url("data:image/svg+xml,') &&
        f.menu.before.fill === f.menu.main.fill && f.menu.after.fill === f.menu.main.fill &&
        f.menu.main.fill !== source.menu.main.fill && f.warning.before.ink !== source.warning.before.ink;
      for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
        await browser.rule(url, theme, level);
        const f = await settled(read, repaired, theme + ' Kotlin header and warning');
        for (const id of Object.keys(source)) assert.deepEqual(f[id].rect,source[id].rect,id+' geometry');
        for (const pseudo of ['before','after']) {
          assert.deepEqual(f.menu[pseudo].box,source.menu[pseudo].box,'gutter geometry');
          assert.equal(f.different[pseudo].fill,source.different[pseudo].fill,'authored decorative layer');
        }
        assert.equal(f.wordmark.src,source.wordmark.src);
        assert.equal(f.wordmark.alt,source.wordmark.alt);
        assert.equal(f.unlinked.main.content,source.unlinked.main.content);
        assert.equal(f['dark-wordmark'].main.content,source['dark-wordmark'].main.content);
        assert.equal(f.ordinary.before.ink,source.ordinary.before.ink);
        assert.deepEqual(f.warning.before.box,source.warning.before.box);
        assert.equal(f.warning.before.content,source.warning.before.content);
        assert.equal(f.warning.before.font,source.warning.before.font);
        const shot = await capture();
        const navFill = pixel(shot, menuX+40,navY);
        assert.deepEqual(pixel(shot,8,navY),navFill,'left gutter pixels');
        assert.deepEqual(pixel(shot,viewport.width-8,navY),navFill,'right gutter pixels');
        assert.deepEqual(pixel(shot,x+5,y+10),emblem,'gradient emblem pixel');
        assert.ok(contrast(pixel(shot,x+70,y+12),pixel(shot,x+56,y+12))>=4.5,'wordmark letter contrast');
        const [warningX,warningY] = f.warning.rect;
        const backing = pixel(shot,warningX+8,warningY+24);
        let visibleInk = 0;
        for (let dy=14;dy<38;dy++) for (let dx=18;dx<36;dx++) {
          if (contrast(pixel(shot,warningX+dx,warningY+dy),backing)>=4.5) visibleInk++;
        }
        assert.ok(visibleInk >= 8,'warning glyph pixels must contrast with the composited backing');
        await page.evaluate("document.querySelector('#menu a').focus(); document.documentElement.classList.add('resample')");
        await settled(read, facts => repaired(facts) && facts.warning.rect[3] !== source.warning.rect[3] &&
          facts.menu.before.box[0] === '0px' && facts.menu.after.box[0] === '0px' &&
          facts.menu.before.box[6] === 'content-box' && facts.menu.after.box[6] === 'content-box',
          theme + ' focused navigation and resampled warning').catch(async error => {
          const state = await read();
          throw Error(error.message + ' ' + JSON.stringify({
            logoReplaced:state.wordmark.main.content.startsWith('url'),
            menu:[state.menu.main.fill,state.menu.before.fill,state.menu.after.fill],
            warning:[state.warning.before.ink,state.warning.rect[3],source.warning.rect[3]]
          }));
        });
        await page.evaluate("document.activeElement.blur(); document.documentElement.classList.remove('resample')");
        await settled(read, facts => repaired(facts) && facts.warning.rect[3] === source.warning.rect[3] &&
          facts.menu.before.box[0] === '9999px' && facts.menu.after.box[0] === '9999px', 'restored fixture geometry');
        results.push({case:'kotlin-blog-header',theme,level,passed:true});
      }
      await browser.rule(url, 'source');
      await settled(read, facts => JSON.stringify(facts)===JSON.stringify(source), 'Kotlin authored paint restored');
    } finally {
      await page.send('Emulation.setDeviceMetricsOverride', {...viewport,width:1000});
    }
  });
  await runCase('embedded-vector-caption', async () => {
    const url=server.base+'/fixtures/diagnostics/embedded-svg-wordmark.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'embedded vector caption source');
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e);return[e.dataset.auditId,{image:s.backgroundImage,display:s.display,bg:s.backgroundColor,opacity:s.opacity,parentOpacity:getComputedStyle(e.parentElement).opacity,box:[e.clientWidth,e.clientHeight],size:s.backgroundSize,position:s.backgroundPosition}]}))}))()");const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.body)[0]<128&&f.items.reported.image!==source.items.reported.image,theme+' visible vector caption');
      if(f.items['hidden-caption'].display!=='none')throw Error('Hidden HTML caption was made visible');
      for(const[id,item]of Object.entries(f.items)){
        for(const prop of ['box','opacity','parentOpacity','size','position'])if(JSON.stringify(item[prop])!==JSON.stringify(source.items[id][prop]))throw Error('Vector-caption source geometry/opacity/crop changed '+id+'/'+prop);
        if(id!=='reported'&&item.image!==source.items[id].image)throw Error('Vector-caption preservation control changed '+id);
      }
      if(color(f.items.reported.bg)[3]!==0)throw Error('Vector caption gained a rectangular backing');
      const pixels=await page.evaluate(`(async()=>{const source=${JSON.stringify(source.items.reported.image)}.slice(5,-2),applied=getComputedStyle(document.querySelector('[data-audit-id=reported]')).backgroundImage.slice(5,-2),metadata=u=>{const s=new DOMParser().parseFromString(decodeURIComponent(u.slice(u.indexOf(',')+1)),'image/svg+xml');return{geometry:[...s.querySelectorAll('svg,path')].map(e=>[e.tagName,e.getAttribute('d'),e.getAttribute('viewBox'),e.getAttribute('width'),e.getAttribute('height')]),stops:[...s.querySelectorAll('stop')].map(e=>e.outerHTML)}};const a=metadata(source),b=metadata(applied);if(JSON.stringify(a)!==JSON.stringify(b))throw Error('Original vector paths/gradient changed');const render=async u=>{const i=new Image();i.src=u;await i.decode();const c=document.createElement('canvas');c.width=139;c.height=18;const x=c.getContext('2d');x.drawImage(i,0,0);return x.getImageData(0,0,139,18).data};const [original,repaired]=await Promise.all([render(source),render(applied)]);let gray=0,blue=0;for(let n=0;n<original.length;n+=4){if(Math.abs(original[n+3]-repaired[n+3])>1)throw Error('Vector alpha changed');const v=[...original.slice(n,n+3)];if(original[n+3]>=224&&Math.max(...v)-Math.min(...v)<=12&&v[0]>=50&&v[0]<=130){gray++;if(Math.min(...repaired.slice(n,n+3))<235)throw Error('Visible gray caption still dim')}if(original[n+3]>=32&&Math.max(...v)-Math.min(...v)>45){blue++;if(v.some((c,i)=>Math.abs(c-repaired[n+i])>1))throw Error('Brand gradient pixels recolored')}}return{gray,blue}})()`);
      if(pixels.gray<8||pixels.blue<8)throw Error('Missing original neutral/gradient pixel evidence');
      await page.evaluate("document.querySelector('.examples').classList.toggle('resample')");await settled(read,g=>g.items.reported.image===f.items.reported.image,theme+' stable embedded caption');
      if(level==='off')await writeFile(path.join(directory,'embedded-svg-caption-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
      results.push({case:'embedded-vector-caption',theme,level,pixels,passed:true});
    }
  });
  await runCase('background-crop-capacity-retry', async () => {
    const url=server.base+'/fixtures/diagnostics/background-crop-burst.html';
    for(const theme of ['chromium','soft','contrast']){
      await browser.rule(url,'source');await page.send('Network.enable');await page.send('Network.emulateNetworkConditions',{offline:false,latency:120,downloadThroughput:-1,uploadThroughput:-1});
      try{
        await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'background capacity workload');
        const source=await page.evaluate("[...document.querySelectorAll('[data-probe]')].map(e=>[getComputedStyle(e).backgroundImage,e.clientWidth,e.clientHeight])");
        const start=performance.now();await browser.rule(url,theme);
        await until(()=>page.evaluate("[...document.querySelectorAll('[data-probe]')].every(e=>getComputedStyle(e).filter!=='none')"),theme+' capacity retries without hover',10000);
        const facts=await page.evaluate("({items:[...document.querySelectorAll('[data-probe]')].map(e=>[getComputedStyle(e).backgroundImage,e.clientWidth,e.clientHeight]),negative:getComputedStyle(document.querySelector('[data-negative]')).filter})");
        if(JSON.stringify(facts.items)!==JSON.stringify(source)||facts.negative!=='none')throw Error('Capacity retry changed resource/geometry/disabled crop');
        results.push({case:'background-crop-capacity-retry',theme,elapsed:performance.now()-start,passed:true});
      }finally{await page.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1})}
    }
  });
  await runCase('compact-action-followup', async () => {
    const url=server.base+'/fixtures/diagnostics/compact-action-paint.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'compact action source');
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.color,fill:s.webkitTextFillColor,bg:s.backgroundColor,edge:s.borderTopColor,width:s.borderTopWidth,shadow:s.boxShadow,filter:s.filter,image:s.backgroundImage,size:s.backgroundSize,position:s.backgroundPosition,opacity:s.opacity,glyph:getComputedStyle(e,'::before').color,box:[r.width,r.height],xy:[r.x,r.y],parent:getComputedStyle(e.parentElement).backgroundColor}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast']){let off;
      for(const level of ['off','maximum']){
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});await browser.rule(url,theme,level);
        const f=await settled(read,f=>color(f.body)[0]<128&&['dropdown','right','quantity-arrow'].every(id=>f.items[id].filter!=='none'),theme+' compact sprites');
        if(level==='off')off=f;
        for(const[id,item]of Object.entries(f.items))if(item.width!==source.items[id].width||item.opacity!==source.items[id].opacity||JSON.stringify(item.box)!==JSON.stringify(source.items[id].box)||item.image!==source.items[id].image||item.size!==source.items[id].size||item.position!==source.items[id].position)throw Error('Compact control source geometry/resource/state changed '+id);
        if(contrast(color(f.items['standalone-font-arrow'].glyph),color(f.body))<6.99)throw Error('Neutral standalone font glyph remains dim');
        if(['unpaired','disabled','mixed','visible-overlay'].some(id=>f.items[id].filter!=='none'))throw Error('Unsupported compact sprite tinted');
        for(const id of ['dropdown-frame','quantity-frame'])if(level==='off'&&contrast(color(f.items[id].edge),color(f.items[id].bg))>contrast(color(source.items[id].edge),color(source.items[id].bg))+.15)throw Error('Split frame acquired glyph-white emphasis in Off');
        if(level==='maximum'&&(!['dropdown-frame','quantity-frame'].every(id=>f.items[id].shadow.includes('inset'))||color(f.items.signin.edge)[3]<=color(off.items.signin.edge)[3]))throw Error('Action frames ignore emphasis '+JSON.stringify({theme,off:off.items.signin,now:f.items.signin,dropdown:f.items['dropdown-frame']}));
        if(theme==='chromium'&&f.items['bright-picture-action'].ink!==source.items['bright-picture-action'].ink)throw Error('Weak glass fill over an unchanged bright picture lost source ink');
        if(parseFloat(f.items['glass-decoration'].width)!==0||f.items['glass-decoration'].shadow!=='none')throw Error('Unframed glass decoration gained an action frame');
        if(contrast(color(f.items['short-label'].fill),color(f.items['short-label'].parent))<Math.min(14,contrast([255,255,255,1],color(f.items['short-label'].parent)))-.1)throw Error('Short action label remains dim');
        const [x,y]=f.items.signin.xy,[width,height]=f.items.signin.box;await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+width/2,y:y+height/2});
        const hover=await settled(read,g=>color(g.items.signin.ink)[0]>180&&g.items['signin-icon'].glyph===g.items.signin.ink,theme+' glass hover label and inherited font glyph');
        if(JSON.stringify(hover.items.signin.box)!==JSON.stringify(source.items.signin.box))throw Error('Hover changed source geometry');
        const samples=await page.evaluate("(async()=>{const out=[];for(const id of ['dropdown','right','quantity-arrow']){const e=document.querySelector('[data-audit-id='+id+']'),s=getComputedStyle(e),i=new Image();i.src=s.backgroundImage.slice(5,-2);await i.decode();const c=document.createElement('canvas');c.width=e.clientWidth;c.height=e.clientHeight;const x=c.getContext('2d');x.filter=s.filter;const [left,top]=s.backgroundPosition.split(' ').map(parseFloat);x.drawImage(i,left,top,400,900);const p=x.getImageData(0,0,c.width,c.height).data;const at=p.findIndex((v,n)=>n%4===3&&v>=224)-3;out.push({id,ink:at<0?null:[...p.slice(at,at+3),p[at+3]/255]})}return out})()");
        if(samples.some(p=>!p.ink||contrast(composite(p.ink,composite(color(f.items[p.id].parent),color(f.body))),composite(color(f.items[p.id].parent),color(f.body)))<4.5))throw Error('Actual compact raster ink remains dark '+JSON.stringify({theme,level,samples,parents:samples.map(p=>f.items[p.id].parent),body:f.body}));
        if(level==='off')await writeFile(path.join(directory,'compact-actions-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
        results.push({case:'compact-action-followup',theme,level,passed:true});
      }
    }
  });
  await runCase('static-internal-mask', async () => {
    const url=server.base+'/fixtures/diagnostics/static-masked-logo.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'static masked logo');
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.images].map(e=>{const r=e.getBoundingClientRect();return[e.dataset.auditId,{src:e.currentSrc,filter:getComputedStyle(e).filter,box:[r.width,r.height]}]}))}))()");const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.body)[0]<128&&f.items.logo.filter!=='none',theme+' static masked logo ink');
      for(const[id,item]of Object.entries(f.items))if(item.src!==source.items[id].src||JSON.stringify(item.box)!==JSON.stringify(source.items[id].box))throw Error('Static masked image source/geometry changed');
      if(['readable','mixed'].some(id=>f.items[id].filter!=='none'))throw Error('Readable/mixed mask control tinted');
      const pixel=await page.evaluate("(async()=>{const e=document.querySelector('[data-audit-id=logo]'),c=document.createElement('canvas');c.width=e.naturalWidth;c.height=e.naturalHeight;const x=c.getContext('2d');x.filter=getComputedStyle(e).filter;x.drawImage(e,0,0);const p=x.getImageData(0,0,c.width,c.height).data;const n=p.findIndex((v,i)=>i%4===3&&v===255)-3;return [...p.slice(n,n+3),1]})()");
      if(contrast(pixel,color(f.body))<7)throw Error('Displayed masked logo remains dark');results.push({case:'static-internal-mask',theme,level,passed:true});
    }
  });
  await runCase('transparent-embedded-canvas', async () => {
    const url=server.base+'/fixtures/diagnostics/embedded-count.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.querySelectorAll('iframe').length===2&&[...document.querySelectorAll('iframe')].every(f=>f.contentDocument?.documentElement?.dataset.fixtureReady==='yes')"),'embedded source canvases');
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,frames:[...document.querySelectorAll('iframe')].map(f=>{const d=f.contentDocument;return{root:getComputedStyle(d.documentElement).backgroundColor,body:getComputedStyle(d.body).backgroundColor,count:getComputedStyle(d.querySelector('.gh-count')).backgroundColor,box:[d.querySelector('.gh-count').getBoundingClientRect().width,d.querySelector('.gh-count').getBoundingClientRect().height],rect:f.getBoundingClientRect().toJSON()}})}))()");const source=await read();
    for(const theme of ['chromium','soft','contrast']){
      await browser.rule(url,theme);const f=await settled(read,f=>color(f.body)[0]<128&&color(f.frames[0].root)[3]===0&&color(f.frames[0].body)[3]===0&&color(f.frames[1].body)[3]===1,theme+' transparent embedded canvas').catch(async error=>{throw Error(error.message+' '+JSON.stringify(await read()))});
      if(f.frames.some((n,i)=>JSON.stringify(n.box)!==JSON.stringify(source.frames[i].box)))throw Error('Counter geometry changed');
      const {data}=await page.send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(directory,'embedded-count-'+theme+'.png'),Buffer.from(data,'base64'));
      const [r]=f.frames.map(f=>f.rect),pixel=await page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return [...x.getImageData(${Math.floor(r.x+180)},${Math.floor(r.y+35)},1,1).data]})()`);
      if(pixel.slice(0,3).some((v,i)=>Math.abs(v-color(f.body)[i])>1))throw Error('Transparent iframe still has a rectangular pixel backing '+theme+'/'+pixel);results.push({case:'transparent-embedded-canvas',theme,passed:true});
    }
  });
  await runCase('popup-first-paint', async () => {
    const url=server.base+'/fixtures/diagnostics/popup-opening.html';
    for(const theme of ['chromium','soft','contrast']){
      await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'popup source');
      const source=await page.evaluate("(()=>{const d=document.querySelector('.decorative');return{color:getComputedStyle(d).backgroundColor,disabled:document.querySelector('[aria-disabled=true]').getAttribute('aria-disabled')}})()");
      await browser.rule(url,theme);await until(()=>page.evaluate("getComputedStyle(document.body).backgroundColor!=='rgb(255, 255, 255)'"),'popup active');
      const trace=await page.evaluate("new Promise(resolve=>{const menu=document.querySelector('.menu'),out=[];let n=0;const tick=()=>{if(n===0)menu.style.display='block';if(n===4)document.body.classList.add('scrolled');queueMicrotask(()=>out.push({n,bg:getComputedStyle(menu).backgroundColor,inks:[...menu.querySelectorAll('[role^=menuitem]')].map(e=>getComputedStyle(e).color),sticky:getComputedStyle(document.querySelector('.sticky')).backgroundColor}));if(++n<10)requestAnimationFrame(tick);else setTimeout(()=>resolve(out),0)};requestAnimationFrame(tick)})");
      if(trace.slice(1).some(f=>color(f.bg)[0]>=128||f.inks.some(c=>color(c)[0]<180))||trace.slice(5).some(f=>color(f.sticky)[0]>=128))throw Error('Popup/root state waits for hover or exposes light frames '+theme+'/'+JSON.stringify(trace));
      await until(()=>page.evaluate("[...document.querySelectorAll('.clip')].every(e=>getComputedStyle(e).filter!=='none')"),'new menu glyph cohort');
      if(await page.evaluate("getComputedStyle(document.querySelector('.decorative')).backgroundColor")!==source.color||!await page.evaluate("document.querySelector('[aria-disabled=true]').matches('[aria-disabled=true]')"))throw Error('Popup repair changed preservation controls');
      await page.evaluate("document.querySelector('.menu').style.display='none'");await until(()=>page.evaluate("getComputedStyle(document.querySelector('.menu')).display==='none'"),'popup closed');await page.evaluate("document.querySelector('.menu').style.display='block'");await until(()=>page.evaluate("getComputedStyle(document.querySelector('.menu')).backgroundColor!=='rgb(255, 255, 255)'"),'popup reopened');results.push({case:'popup-first-paint',theme,trace,passed:true});
    }
    for(const colors of ['shared','varied']){
    const workload=server.base+'/fixtures/diagnostics/dynamic-catalogue.html?colors='+colors;await browser.rule(workload,'source');await page.send('Page.navigate',{url:workload});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'catalogue workload');
    const catalogueReadSource=()=>page.evaluate("(()=>{const e=[...document.querySelectorAll('.card')].at(-1),s=getComputedStyle(e),r=e.getBoundingClientRect();return{box:[r.width,r.height],background:s.backgroundColor,border:s.borderTopColor,borderWidth:s.borderTopWidth,japanese:document.querySelector('.card h2').textContent.startsWith('作品')}})()");
    const catalogueSource=await sourcePaint(catalogueReadSource,'catalogue '+colors+' source');
    if(!catalogueSource.japanese)throw Error('Catalogue source labels lost their UTF-8 encoding');
    if(colors==='varied'&&(catalogueSource.background!=='rgb(231, 229, 240)'||catalogueSource.border!=='rgb(103, 140, 130)'||catalogueSource.borderWidth!=='1px'))throw Error('Varied catalogue source colors/border do not match the declared synthetic input');
    for(const theme of ['chromium','soft','contrast']){
      await page.evaluate(`(()=>{const record=window.catalogueSchemeFrames={frames:0,wrong:0,active:true};function frame(){if(!record.active)return;const s=getComputedStyle(document.documentElement);const active=${JSON.stringify(theme)}==='chromium'?s.getPropertyValue('--native-dark-mode-chromium-active').trim()==='yes':s.getPropertyValue('--native-dark-mode-palette-active').trim()===${JSON.stringify(theme==='soft'?'#252a34':'#080a0e')};if(active){record.frames++;if(!s.colorScheme.startsWith('dark'))record.wrong++;if(document.querySelector('[data-native-dark-mode-sampling~="source-scheme"]'))record.wrong++;}requestAnimationFrame(frame);}requestAnimationFrame(frame);})()`);
      try {
        await page.send('Performance.enable');const before=(await page.send('Performance.getMetrics')).metrics;
        await browser.rule(workload,theme);
        await until(()=>page.evaluate("getComputedStyle(document.querySelector('.card h2')).color!=='rgb(37, 47, 61)'"),'catalogue initial paint');
        await page.evaluate("document.querySelector('#batch').click()");
        await until(()=>page.evaluate("getComputedStyle(document.querySelector('.grid a')).color!=='rgb(49, 93, 138)'"),'nested catalogue insertion');
        const last=await settled(()=>page.evaluate("(()=>{const e=[...document.querySelectorAll('.card')].at(-1),r=e.getBoundingClientRect();return{ink:getComputedStyle(e.querySelector('h2')).color,background:getComputedStyle(e).backgroundColor,box:[r.width,r.height]}})()"),facts=>facts.background!==catalogueSource.background&&facts.ink!=='rgb(37, 47, 61)',theme+' '+colors+' catalogue offscreen tail painted');
        const frames=await page.evaluate("({frames:catalogueSchemeFrames.frames,wrong:catalogueSchemeFrames.wrong})");
        if(!frames.frames||frames.wrong)throw Error('Sampling exposed an authored color scheme across a browser frame: '+theme);
        if(JSON.stringify(last.box)!==JSON.stringify(catalogueSource.box))throw Error('Catalogue sampling changed source geometry: '+theme+'/'+colors);
        const after=(await page.send('Performance.getMetrics')).metrics;
        if(colors==='shared')results.push({case:'dynamic-catalogue-workload',theme,colors,source:catalogueSource,before,after,frames,last,passed:true});
        else results.push({case:'dynamic-catalogue-varied-workload',theme,colors,source:catalogueSource,before,after,frames,last,passed:true});
      } finally { await page.evaluate('if(window.catalogueSchemeFrames)catalogueSchemeFrames.active=false'); }
    }
    }
  });
  await runCase('accepted-large-image-label', async () => {
    const url=server.base+'/fixtures/diagnostics/large-image-label.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'large image label');
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.color,background:s.backgroundColor,font:s.font,box:[r.width,r.height]}]})),images:[...document.images].map(e=>({src:e.currentSrc,filter:getComputedStyle(e).filter}))}))()");const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.body)[0]<128&&['subtitle','title','small'].every(id=>color(f.items[id].background)[3]===0&&(id==='small'||color(f.items[id].ink)[0]>=235)),theme+' retained accepted image ink').catch(async error=>{throw Error(error.message+' '+JSON.stringify(await read()))});
      for(const id of ['subtitle','title','small','authored'])if(f.items[id].font!==source.items[id].font||JSON.stringify(f.items[id].box)!==JSON.stringify(source.items[id].box))throw Error('Image-label repair changed typography/geometry');
      if(JSON.stringify(f.images)!==JSON.stringify(source.images)||color(f.items.authored.background)[3]===0)throw Error('Image-label repair changed artwork/authored backing');
      await page.evaluate("document.querySelector('.cards').classList.toggle('resample')");await settled(read,g=>['subtitle','title'].every(id=>color(g.items[id].background)[3]===0),theme+' stable no-strip label');
      if(level==='off')await writeFile(path.join(directory,'large-image-label-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
      results.push({case:'accepted-large-image-label',theme,level,passed:true});
    }
  });
  await runCase('toolbar-control-families', async () => {
    const url=server.base+'/fixtures/diagnostics/document-toolbar-controls.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'toolbar follow-up controls');
    const read=()=>page.evaluate("(()=>({background:getComputedStyle(document.querySelector('.toolbar')).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),p=getComputedStyle(e.parentElement),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.webkitTextFillColor,background:s.backgroundColor,content:s.content,mask:s.maskImage,filter:p.filter,left:s.left,top:s.top,opacity:s.opacity,edge:s.borderBottomColor,box:[r.width,r.height]}]}))}))()");
    const source=await read(),glyphs=['zoom-arrow','style-arrow','font-arrow','minus','color'];
    if(await page.evaluate("Boolean(document.querySelector('[data-audit-id=outside]').closest('[role=toolbar]'))"))throw Error('Invalid fixture: outside control nested inside toolbar');
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.background)[0]<128&&glyphs.every(id=>f.items[id].filter!=='none')&&contrast(color(f.items.bold.background),color(f.items['bold-control'].background))>=6.9,theme+' toolbar glyph families');
      for(const id of ['style','font','zoom']){
        const ink=composite(color(f.items[id].ink),color(f.background)),minimum=Math.min(12,contrast([255,255,255,1],color(f.background)));
        if(contrast(ink,color(f.background))<minimum-.1)throw Error('Toolbar label remains dim '+theme+'/'+id+'/'+JSON.stringify(f.items[id]));
      }
      for(const id of ['bold',...glyphs])for(const prop of ['left','top','content','mask','box'])if(JSON.stringify(f.items[id][prop])!==JSON.stringify(source.items[id][prop]))throw Error('Toolbar geometry/resource changed '+id+'/'+prop);
      const samples=await page.evaluate("(async()=>{const out=[];for(const id of ['style-arrow','minus','color']){const e=document.querySelector('[data-audit-id='+id+']'),s=getComputedStyle(e),p=e.parentElement,i=new Image();i.src=s.content.slice(5,-2);await i.decode();const c=document.createElement('canvas');c.width=p.clientWidth;c.height=p.clientHeight;const x=c.getContext('2d');x.filter=getComputedStyle(p).filter;x.drawImage(i,parseFloat(s.left),parseFloat(s.top));const pixels=x.getImageData(0,0,c.width,c.height).data;let at=3;for(let n=7;n<pixels.length;n+=4)if(pixels[n]>pixels[at])at=n;out.push({id,ink:[...pixels.slice(at-3,at),pixels[at]/255]})}return out})()");
      if(samples.some(s=>contrast(composite(s.ink,color(f.background)),color(f.background))<3))throw Error('Actual thin toolbar pixels remain unreadable '+JSON.stringify(samples));
      if(f.items.indicator.edge!==source.items.indicator.edge)throw Error('Formatting color indicator changed '+theme+'/'+f.items.indicator.edge);
      if(!await page.evaluate("document.querySelector('[aria-label=Bold]').matches('[aria-pressed=true]')"))throw Error('Bold selection changed');
      if(level==='off')await writeFile(path.join(directory,'toolbar-controls-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
      results.push({case:'toolbar-control-families',theme,level,passed:true});
    }
  });
  await runCase('field-surface-policy-preservation', async () => {
    const url=server.base+'/fixtures/diagnostics/field-surfaces.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'field surface');
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{background:s.backgroundColor,image:s.backgroundImage,ink:s.webkitTextFillColor,opacity:s.opacity,box:[r.width,r.height],disabled:e.disabled,readonly:e.readOnly}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.body)[0]<128,theme+' separated editable surfaces');
      for(const[id,item]of Object.entries(f.items))if(JSON.stringify(item.box)!==JSON.stringify(source.items[id].box)||item.opacity!==source.items[id].opacity||item.disabled!==source.items[id].disabled||item.readonly!==source.items[id].readonly||item.image!==source.items[id].image)throw Error('Field surface changed geometry/state/image '+id);
      if(color(f.items.transparent.background)[3]!==0||f.items.status.background!==f.items['status-control'].background)throw Error('Field surface manufactured backing/changed status fill');
      if(['text','email','notes'].some(id=>contrast(color(f.items[id].ink),color(f.items[id].background))<4.49))throw Error('Raised field lost text contrast');
      results.push({case:'field-surface-policy-preservation',theme,level,passed:true});
    }
  });
  await runCase('nested-job-pane-scroll', async () => {
    const url=server.base+'/fixtures/diagnostics/nested-job-pane.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'nested job pane');
    for(const theme of ['chromium','soft','contrast']){
      await browser.rule(url,theme);await until(()=>page.evaluate("parseInt(getComputedStyle(document.body).backgroundColor.slice(4))<128"),theme+' nested pane theme');
      await page.send('Performance.enable');const before=(await page.send('Performance.getMetrics')).metrics;
      const trace=await page.evaluate("new Promise(resolve=>{const e=document.querySelector('#pane'),trace=[];let n=0,last=performance.now();function step(){const now=performance.now();trace.push(now-last);last=now;e.scrollTop=(n%2?1:-1)*80+e.scrollTop+100;n++;if(n<40)requestAnimationFrame(step);else resolve(trace)}requestAnimationFrame(step)})");
      const after=(await page.send('Performance.getMetrics')).metrics;
      await until(()=>page.evaluate("(()=>{const p=document.querySelector('#pane').getBoundingClientRect();return [...document.querySelectorAll('#pane a')].filter(e=>{const r=e.getBoundingClientRect();return r.top>=p.top&&r.bottom<=p.bottom}).every(e=>e.hasAttribute('data-native-dark-mode-paint'))})()"),theme+' exposed nested links painted');
      await page.evaluate("(()=>{const p=document.createElement('p');p.id='dynamic-pane-text';p.style.color='black';p.textContent='New synthetic pane text';document.querySelector('#pane header').append(p)})()");
      await until(()=>page.evaluate("parseInt(getComputedStyle(document.querySelector('#dynamic-pane-text')).color.slice(4))>128"),theme+' nested mutation remains observed');
      await page.evaluate("document.querySelector('#dynamic-pane-text').remove();document.querySelector('#pane').scrollTop=0");
      const metrics=Object.fromEntries(['ScriptDuration','LayoutDuration','RecalcStyleDuration'].map(name=>[name,after.find(m=>m.name===name).value-before.find(m=>m.name===name).value]));
      results.push({case:'nested-job-pane-scroll',theme,trace,metrics,passed:true});
    }
  });
  await runCase('grouped-sprite-publication', async () => {
    const url=server.base+'/fixtures/diagnostics/sprite-batch.html';
    for(const theme of ['chromium','soft','contrast']){
      await browser.rule(url,'source');await page.send('Page.navigate',{url});
      await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'cold sprite cohort');
      const geometry=await page.evaluate("[...document.querySelectorAll('.crop')].map(e=>getComputedStyle(e).left)");
      await page.evaluate("window.trace=[];window.tracking=true;window.started=performance.now();function tick(){const n=[...document.querySelectorAll('.clip')].filter(e=>getComputedStyle(e).filter!=='none').length;if(trace.at(-1)?.n!==n)trace.push({n,ms:performance.now()-started});if(tracking)requestAnimationFrame(tick)}requestAnimationFrame(tick)");
      await browser.rule(url,theme);
      await until(()=>page.evaluate('trace.at(-1)?.n===32'),'all resource crops published together');
      const facts=await page.evaluate("tracking=false;({trace,geometry:[...document.querySelectorAll('.crop')].map(e=>getComputedStyle(e).left)})");
      if(facts.trace.some(f=>f.n!==0&&f.n!==32))throw Error('Sprite cohort visibly repainted one by one '+JSON.stringify(facts.trace));
      if(JSON.stringify(geometry)!==JSON.stringify(facts.geometry))throw Error('Sprite cohort changed crop offsets');
      results.push({case:'grouped-sprite-publication',theme,...facts,passed:true});
    }
  });
  await runCase('file-activation-frame', async () => {
    const url=server.base+'/fixtures/diagnostics/file-activation-frame.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'file activation frame');await page.evaluate("document.body.style.zoom='1.25'");
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.borderTopColor,width:s.borderTopWidth,shadow:s.boxShadow,opacity:s.opacity,box:[r.width,r.height],after:getComputedStyle(e,'::after').content}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast']){let ink;
      for(const level of ['off','very-low','low','medium','high','maximum']){
        await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.body)[0]<128&&contrast(color(f.items.upload.ink),color(f.body))>=4.49&&(level==='off'?f.items.upload.shadow==='none':f.items.upload.shadow.includes('inset')),theme+' file frame '+level);
        if(level==='off')ink=f.items.upload.ink;else if(f.items.upload.ink!==ink)throw Error('File frame emphasis changed repaired blue');
        const blue=color(f.items.upload.ink);if(blue[2]<=blue[0]||blue[2]<=blue[1])throw Error('File frame lost blue hue');
        for(const [id,item]of Object.entries(f.items))if(item.width!==source.items[id].width||JSON.stringify(item.box)!==JSON.stringify(source.items[id].box)||item.opacity!==source.items[id].opacity)throw Error('File frame changed geometry/opacity '+id);
        if(f.items.upload.after!=='none'||f.items.file.opacity!=='0'||color(f.items.reserved.ink)[3]!==0)throw Error('File frame became an overlay/revealed a reserved layer');
        if(['disabled','visible','decoration'].some(id=>f.items[id].shadow!=='none'))throw Error('Non-action file wrapper gained reinforcement');
        if(level==='maximum')await writeFile(path.join(directory,'file-frame-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
        results.push({case:'file-activation-frame',theme,level,passed:true});
      }
    }
  });
  await runCase('transparent-inline-label-frame', async () => {
    const url=server.base+'/fixtures/diagnostics/inline-label-frames.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'actual inline label frame');await page.evaluate("document.body.style.zoom='1.25'");
    const read=()=>page.evaluate("(()=>({background:getComputedStyle(document.documentElement).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.borderTopColor,width:s.borderTopWidth,box:[r.width,r.height]}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast']){let first,last=0;
      for(const level of ['off','very-low','low','medium','high','maximum']){
        await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.background)?.[3]===1&&contrast(color(f.items.tag.ink),color(f.background))>=2.99,theme+' inline tag '+level);
        const ratio=contrast(color(f.items.tag.ink),color(f.background));if(ratio<last-.01)throw Error('Inline capsule emphasis decreased');last=ratio;
        if(level==='off')first=ratio;
        if(level==='maximum'&&ratio<=first+.1)throw Error('Inline capsule emphasis ineffective');
        for(const id of ['tag','long','reserved','status','explicit'])if(f.items[id].width!==source.items[id].width||JSON.stringify(f.items[id].box)!==JSON.stringify(source.items[id].box))throw Error('Inline capsule geometry changed');
        if(color(f.items.reserved.ink)[3]!==0)throw Error('Reserved inline frame became visible');
        await page.evaluate("document.querySelector('.ij-List').classList.toggle('resample')");await settled(read,g=>g.items.tag.ink===f.items.tag.ink,theme+' inline tag resampling');
        results.push({case:'transparent-inline-label-frame',theme,level,ratio,passed:true});
      }
    }
  });
  await runCase('toolbar-placeholder-readability', async () => {
    const url=server.base+'/fixtures/diagnostics/document-toolbar-fields.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'toolbar placeholder');
    const read=()=>page.evaluate("(()=>{const e=document.querySelector('[data-audit-id=hint]'),s=getComputedStyle(e,'::placeholder'),r=e.getBoundingClientRect();return {background:getComputedStyle(document.querySelector('.goog-toolbar')).backgroundColor,ink:s.webkitTextFillColor,opacity:Number(s.opacity),hidden:Number(getComputedStyle(document.querySelector('[data-audit-id=hidden]'),'::placeholder').opacity),box:[r.width,r.height]}})()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.background)[0]<128&&contrast(composite([...color(f.ink).slice(0,3),color(f.ink)[3]*f.opacity],color(f.background)),color(f.background))>=8.49,theme+' toolbar hint contrast');
      if(f.hidden!==0||JSON.stringify(f.box)!==JSON.stringify(source.box))throw Error('Placeholder repair changed hidden state/geometry '+JSON.stringify({theme,level,source,f}));
      if(level==='off')await writeFile(path.join(directory,'toolbar-hint-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
      results.push({case:'toolbar-placeholder-readability',theme,level,ink:f.ink,ratio:contrast(composite([...color(f.ink).slice(0,3),color(f.ink)[3]*f.opacity],color(f.background)),color(f.background)),passed:true});
    }
  });
  await runCase('verified-css-content-sprite-crop', async () => {
    const url=server.base+'/fixtures/diagnostics/document-content-sprite.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'CSS content sprite crop');
    const read=()=>page.evaluate("(()=>({background:getComputedStyle(document.querySelector('.bar')).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),p=getComputedStyle(e.parentElement),r=e.getBoundingClientRect(),q=e.parentElement.getBoundingClientRect();return[e.dataset.auditId,{content:s.content,filter:p.filter,ownFilter:s.filter,left:s.left,top:s.top,box:[r.width,r.height,q.width,q.height]}]}))}))()");
    const source=await read(),positive=['star','folder','cloud','plus','back-enabled','mono','allowed'],muted=['back','disabled'];
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>color(f.background)[0]<128&&[...positive,...muted].every(id=>f.items[id].filter!=='none'),theme+' actual CSS content crop ink');
      for(const[id,facts]of Object.entries(f.items)){
        for(const prop of ['content','left','top','ownFilter','box'])if(JSON.stringify(facts[prop])!==JSON.stringify(source.items[id][prop]))throw Error('CSS content sprite geometry/resource changed '+id+'/'+prop);
        if(![...positive,...muted].includes(id)&&facts.filter!=='none')throw Error('Mixed/readable/disabled/animated/denied/unpaired crop tinted '+id);
      }
      const samples=await page.evaluate("(async()=>{const result=[];for(const id of ['star','folder','cloud','plus','back-enabled','back','disabled','mono','allowed']){const e=document.querySelector('[data-audit-id='+id+']'),s=getComputedStyle(e),p=e.parentElement,i=new Image();i.crossOrigin='anonymous';i.src=s.content.slice(5,-2);await i.decode();const c=document.createElement('canvas');c.width=p.clientWidth;c.height=p.clientHeight;const x=c.getContext('2d');x.filter=getComputedStyle(p).filter;x.drawImage(i,-parseFloat(s.left)*i.naturalWidth/e.clientWidth,-parseFloat(s.top)*i.naturalHeight/e.clientHeight,p.clientWidth*i.naturalWidth/e.clientWidth,p.clientHeight*i.naturalHeight/e.clientHeight,0,0,c.width,c.height);const pixels=x.getImageData(0,0,c.width,c.height).data;let at=-1;for(let n=3;n<pixels.length;n+=4)if(pixels[n]>=224){at=n-3;break}result.push({id,ink:at<0?null:[...pixels.slice(at,at+3),pixels[at+3]/255]})}return result})()");
      for(const sample of samples){
        if(!sample.ink)throw Error('Missing CSS crop pixel sample');
        const opacity=sample.id==='disabled'?.4:1,ratio=contrast(composite([...sample.ink.slice(0,3),sample.ink[3]*opacity],color(f.background)),color(f.background));
        if(ratio<(sample.id==='disabled'?2.95:sample.id==='back'?4.49:6.9))throw Error('Actual CSS content crop pixels remain unreadable '+theme+' '+JSON.stringify({sample,ratio}));
      }
      const back=samples.find(s=>s.id==='back').ink,enabled=samples.find(s=>s.id==='back-enabled').ink;
      if(back[0]>=enabled[0]-20)throw Error('Disabled Back lost its muted distinction');
      if(!await page.evaluate("document.querySelector('[aria-label=Back]').matches('[aria-disabled=true]')"))throw Error('Back action was enabled');
      await page.evaluate("document.querySelector('.bar').classList.toggle('resample');scrollTo(0,10);scrollTo(0,0)");
      await settled(read,g=>positive.every(id=>g.items[id].filter===f.items[id].filter),theme+' stable content crop resampling');
      if(level==='off')await writeFile(path.join(directory,'content-sprite-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
      results.push({case:'verified-css-content-sprite-crop',theme,level,passed:true});
    }
  });
  await runCase('camouflaged-editable-title', async () => {
    const url=server.base+'/fixtures/diagnostics/document-title.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'camouflaged editable title');
    const read=()=>page.evaluate("(()=>({background:getComputedStyle(document.querySelector('.bar')).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.webkitTextFillColor,visibility:s.visibility,shadow:s.textShadow,stroke:s.webkitTextStrokeWidth,font:s.font,box:[r.width,r.height]}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);
      let f=await settled(read,f=>color(f.items.input.ink)[3]===0&&contrast(color(f.items.label.ink),color(f.background))>=4.5,theme+' single resting title');
      for(const id of ['input','label'])if(f.items[id].font!==source.items[id].font||JSON.stringify(f.items[id].box)!==JSON.stringify(source.items[id].box)||f.items[id].shadow!=='none'||parseFloat(f.items[id].stroke)!==0)throw Error('Title repair changed font/geometry/stroke');
      for(const id of ['visible','different','ordinary'])if(color(f.items[id].ink)[3]===0)throw Error('Ordinary input incorrectly hidden '+id);
      await page.evaluate("document.querySelector('[data-audit-id=input]').focus()");
      await settled(read,f=>f.items.label.visibility==='hidden'&&color(f.items.input.ink)[3]===1&&contrast(color(f.items.input.ink),color(f.background))>=4.5,theme+' title editing');
      await page.evaluate("document.activeElement.blur();document.querySelector('[data-audit-id=component]').classList.toggle('resample')");
      f=await settled(read,f=>f.items.label.visibility==='visible'&&color(f.items.input.ink)[3]===0,theme+' title blur restoration');
      if(level==='off')await writeFile(path.join(directory,'title-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
      results.push({case:'camouflaged-editable-title',theme,level,passed:true});
    }
  });
  await runCase('composite-rounded-field-frame', async () => {
    const url=server.base+'/fixtures/diagnostics/composite-search.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'composite search frame');await page.evaluate("document.body.style.zoom='1.25'");
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{edge:s.borderTopColor,width:s.borderTopWidth,shadow:s.boxShadow,outline:s.outlineStyle,layer:(()=>{const a=getComputedStyle(e,'::after');return {content:a.content,shadow:a.boxShadow,top:a.top,pointer:a.pointerEvents}})(),overflow:s.overflow,display:s.display,rect:[r.x,r.y,r.width,r.height]}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);
      const f=await settled(read,f=>color(f.body)[0]<128&&(level==='off'?f.items.frame.layer.content==='none':f.items.frame.layer.content==='""'),theme+' composite frame '+level);
      for(const id of ['frame','negative'])if(f.items[id].width!==source.items[id].width||JSON.stringify(f.items[id].rect)!==JSON.stringify(source.items[id].rect)||f.items[id].overflow!=='visible')throw Error('Composite frame changed layout/clipped menus');
      if(f.items.negative.layer.content!=='none')throw Error('Transparent inner fields received unnecessary overlay');
      if(level==='maximum'){
        const spread=f.items.frame.layer.shadow.replace(/rgba?\([^)]*\)/g,'').match(/-?[\d.]+px/g)?.[3];if(parseFloat(spread)<=parseFloat(f.items.frame.width)||parseFloat(f.items.frame.layer.top)>=0||f.items.frame.layer.pointer!=='none')throw Error('Composite reinforcement not aligned with existing frame');
        const [x,y,width,height]=f.items.frame.rect,{data}=await page.send('Page.captureScreenshot',{format:'png',clip:{x,y,width,height,scale:1},captureBeyondViewport:true});
        await writeFile(path.join(directory,'composite-'+theme+'.png'),Buffer.from(data,'base64'));
        const uniform=await page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const p=x.getImageData(60,2,i.width-120,1).data;let bright=0;for(let n=0;n<p.length;n+=4)if(Math.min(p[n],p[n+1],p[n+2])>220)bright++;return bright/(p.length/4)})()`);
        if(uniform<.95)throw Error('Rounded descendants still occlude reinforced composite frame '+theme+'/'+uniform);
      }
      await page.evaluate("document.querySelector('input').focus()");
      const focus=await read();if(focus.items.menu.display==='none'||focus.items.menu.rect[1]+focus.items.menu.rect[3]<=focus.items.frame.rect[1]+focus.items.frame.rect[3])throw Error('Composite overlay hid suggestions');
      await page.evaluate('document.activeElement.blur()');
      results.push({case:'composite-rounded-field-frame',theme,level,passed:true});
    }
  });
  await runCase('select-proxy-and-field-frames', async () => {
    evidenceContext = { caseId: 'select-proxy-and-field-frames', state: 'source' };
    const url=server.base+'/fixtures/diagnostics/select-proxy-fields.html';
    await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'select replacement fields');
    await page.evaluate("document.body.style.zoom='1.25';document.querySelector('[data-audit-id=proxy]').classList.add('chosen-with-drop')");
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.webkitTextFillColor,background:s.backgroundColor,image:s.backgroundImage,filter:s.filter,position:s.backgroundPosition,size:s.backgroundSize,repeat:s.backgroundRepeat,edge:s.borderTopColor,width:s.borderTopWidth,shadow:s.boxShadow,box:[r.width,r.height],outline:s.outlineStyle,opacity:Number(s.opacity),disabled:e.previousElementSibling?.matches('select')?e.previousElementSibling.disabled:null}]}))}))()");
    const source=await sourcePaint(read,'select replacement fields'),ids=['proxy','search','text','email','number','denied','denied-search','transparent-search'];
    for(const theme of ['chromium','soft','contrast']){
      const strengths=[];let off;
      for(const level of ['off','very-low','low','medium','high','maximum']){
        await browser.rule(url,theme,level);
        const f=await settled(read,f=>f.body===({chromium:'rgb(18, 18, 18)',soft:'rgb(48, 55, 69)',contrast:'rgb(17, 21, 29)'})[theme]&&
          f.items.proxy.image.startsWith('url("data:image/svg+xml,')&&['denied','hint-proxy','disabled-proxy','generic-proxy'].every(id=>f.items[id].image==='none')&&['label','denied-label','generic-label','denied-search','transparent-search'].every(id=>contrast(color(f.items[id].ink),color(f.items.proxy.background))>=4.5),theme+'/'+level+' verified field glyphs').catch(async error=>{const f=await read();throw Error(error.message+' '+JSON.stringify({body:f.body,items:Object.fromEntries(['proxy','search','label','denied-label','denied-search','transparent-search'].map(id=>[id,{...f.items[id],image:f.items[id].image.slice(0,90)}]))}))});
        for(const state of ['hint','disabled']){
          const frame=f.items[state+'-proxy'],label=f.items[state+'-label'],outside=color(f.body),backing=composite([...color(frame.background).slice(0,3),frame.opacity],outside);
          const visible=composite([...color(label.ink).slice(0,3),frame.opacity],outside);
          if(contrast(visible,backing)<(state==='hint'?5.99:3.49))throw Error('Proxy '+state+' label remains unreadable '+theme+' '+JSON.stringify({frame,label,backing,visible}));
          if(frame.opacity!==source.items[state+'-proxy'].opacity||frame.disabled!==source.items[state+'-proxy'].disabled||JSON.stringify(frame.box)!==JSON.stringify(source.items[state+'-proxy'].box))throw Error('Proxy state/opacity/geometry changed '+state);
          if(frame.image!=='none')throw Error('Semantic state indicator was not isolated from unsupported PNG');
        }
        const arrows=await page.evaluate("['denied','hint-proxy','disabled-proxy','generic-proxy'].map(id=>{const e=document.querySelector('[data-audit-id='+id+']'),slot=e.querySelector('.chosen-single>:last-child'),s=getComputedStyle(slot,'::after');return{id,image:getComputedStyle(e).backgroundImage,content:s.content,background:s.backgroundColor,ink:s.borderBottomColor,width:s.borderBottomWidth,pointer:s.pointerEvents}})");
        if(arrows.some(a=>a.image!=='none'||a.content!=='\"\"'||color(a.background)?.[3]!==0||parseFloat(a.width)<=0||a.pointer!=='none'))throw Error('Semantic dropdown arrow missing/opaque '+JSON.stringify(arrows));
        for(const id of ids){
          if(contrast(color(f.items[id].edge),composite(color(f.items[id].background),color(f.body)))<2.49)throw Error('Field edge remains unreadable '+id);
          if(f.items[id].width!==source.items[id].width||JSON.stringify(f.items[id].box)!==JSON.stringify(source.items[id].box))throw Error('Field frame changed geometry '+id);
        }
        for(const id of ['proxy','search'])for(const prop of ['filter','position','size','repeat'])if(f.items[id][prop]!==source.items[id][prop])throw Error('Field glyph host/crop changed '+id+'/'+prop);
        for(const id of ['multicolor','picture','overlap','denied-search','transparent-search'])if(f.items[id].image!==source.items[id].image)throw Error('Unsupported field image recolored: '+JSON.stringify({theme,level,id,expected:source.items[id].image,actual:f.items[id].image}));
        if(theme==='chromium'&&f.items['overlap-label'].ink!==source.items['overlap-label'].ink)throw Error('Unverified overlapping image region treated as solid label backing');
        strengths.push(ids.map(id=>contrast(color(f.items[id].edge),composite(color(f.items[id].background),color(f.body)))));
        if(level==='off'){
          off=f;
          // Decode the actual generated resource and verify its alpha/geometry,
          // rather than treating a computed background-image URL as a pass.
          const pixels=await page.evaluate("(async()=>{const result=[];for(const id of ['proxy','search']){const e=document.querySelector('[data-audit-id='+id+']');const urls=[getComputedStyle(e).backgroundImage.slice(5,-2),new URL(id==='proxy'?'site-assets/infojobs-select-arrow.png':'site-assets/infojobs-search-glyph.png',location.href).href];const images=[];for(const url of urls){const i=new Image();i.src=url;await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);images.push({width:i.width,height:i.height,pixels:[...x.getImageData(0,0,i.width,i.height).data]})}result.push({id,images})}return result})()");
          for(const {id,images:[tinted,original]}of pixels){
            if(tinted.width!==original.width||tinted.height!==original.height||tinted.pixels.some((v,i)=>i%4===3&&Math.abs(v-original.pixels[i])>1))throw Error('Field PNG alpha/extent changed '+id);
            const i=tinted.pixels.findIndex((v,i)=>i%4===3&&v>=224)-3;
            if(i<0||contrast(composite(tinted.pixels.slice(i,i+3).concat(tinted.pixels[i+3]/255),color(f.items[id].background)),color(f.items[id].background))<4.5)throw Error('Actual field glyph pixels remain dark '+id);
          }
          await writeFile(path.join(directory,'select-fields-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
        }
        if(['invalid','disabled'].some(id=>off&&f.items[id].edge!==off.items[id].edge))throw Error('Field emphasis overwrote status/disabled state');
        results.push({case:'select-proxy-and-field-frames',theme,level,passed:true});
      }
      for(const state of ['chosen-container-active','active-current'])for(const level of ['off','maximum']){
        evidenceContext = { caseId: 'select-proxy-and-field-frames', theme, level, state };
        await browser.rule(url,theme,level);await page.evaluate(`for(const id of ['proxy','denied'])document.querySelector('[data-audit-id='+id+']').classList.add('${state}','chosen-with-drop')`);
        // This includes an offscreen control at 125% zoom. Neutral paint from
        // the preceding state can already meet contrast while its queued
        // source resampling is pending; wait for the requested state as well.
        const active=await settled(read,f=>['proxy','denied'].every(id=>{
          const ink=color(f.items[id].edge);
          return ink[2]>ink[0]&&contrast(ink,color(f.items[id].background))>=4.49&&
            (level!=='maximum'||f.items[id].shadow?.includes('inset'));
        }),theme+' active selector edge '+state+'/'+level).catch(async error=>{
          const paint=await read(),viewport=await page.evaluate("({height:innerHeight,scrollY,items:Object.fromEntries(['proxy','denied'].map(id=>{const e=document.querySelector('[data-audit-id='+id+']'),r=e.getBoundingClientRect();return[id,{classes:[...e.classList],rect:[r.x,r.y,r.width,r.height]}]}))})");
          assertEvidence(false,'active-selector-state-ready',{blueGreaterThanRed:true,contrast:4.49,inset:level==='maximum'},
            {reason:error.message,paint,viewport},evidenceContext);
        });
        for(const id of ['proxy','denied']){
          const ink=color(active.items[id].edge), context={...evidenceContext,element:id};
          assertEvidence(ink[2]>ink[0], 'active-selector-blue-ink', {blueGreaterThanRed:true}, {edge:active.items[id].edge,ink}, context);
          assertEvidence(JSON.stringify(active.items[id].box)===JSON.stringify(source.items[id].box), 'active-selector-geometry', {box:source.items[id].box}, {box:active.items[id].box}, context);
          if(level==='maximum')assertEvidence(active.items[id].shadow?.includes('inset'), 'active-selector-inward-emphasis', {inset:true}, {shadow:active.items[id].shadow}, context);
        }
        await page.evaluate(`for(const id of ['proxy','denied'])document.querySelector('[data-audit-id='+id+']').classList.remove('${state}')`);
      }
      if(strengths.some((values,i)=>i&&values.some((v,j)=>v<strengths[i-1][j]-.01))||strengths[5].some((v,j)=>v<=strengths[0][j]+.1))throw Error('Field emphasis does not increase from repaired Off');
      await page.evaluate("document.querySelector('[data-audit-id=text]').focus()");
      await until(async()=>(await read()).items.text.outline==='solid',theme+' retained field focus');
      await page.evaluate("document.activeElement.blur();document.querySelector('[data-audit-id=proxy]').classList.remove('chosen-with-drop');scrollTo(0,10);scrollTo(0,0)");
      await settled(read,f=>f.items.proxy.image.startsWith('url("data:image/svg+xml,'),theme+' closed select resampling');
      await page.evaluate("document.querySelector('[data-audit-id=proxy]').classList.add('chosen-with-drop')");
    }
  });
  await runCase('thin-semantic-progress', async () => {
    const url=server.base+'/fixtures/diagnostics/progress-indicator.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'semantic progress indicator');
    await page.evaluate("document.body.style.zoom='1.25'");
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),c=getComputedStyle(e.firstElementChild),r=e.getBoundingClientRect(),f=e.firstElementChild.getBoundingClientRect();return[e.dataset.auditId,{background:s.backgroundColor,edge:s.borderTopColor,width:s.borderTopWidth,ink:c.backgroundColor,image:c.backgroundImage,box:[r.width,r.height,f.width,f.height],transform:c.transform,state:e.getAttribute('aria-valuenow')}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>Math.max(...color(f.body).slice(0,3))<128&&['complete','partial','translated'].every(id=>contrast(color(f.items[id].ink),color(f.items[id].background))>=4.5),theme+' progress contrast');
      for(const id of ['complete','partial','translated']){
        if(contrast(color(f.items[id].edge),color(f.items[id].background))<4.5||f.items[id].ink!==f.items[id].edge)throw Error('Progress fill/frame inks diverge');
        if(JSON.stringify(f.items[id].box)!==JSON.stringify(source.items[id].box)||f.items[id].state!==source.items[id].state||f.items[id].width!==source.items[id].width||f.items[id].transform!==source.items[id].transform)throw Error('Progress state/geometry changed');
        const [r,g,b]=color(f.items[id].ink);if(b<=g||g<=r)throw Error('Progress blue hue lost');
      }
      if(f.items.readable.ink!==source.items.readable.ink||f.items.complex.image!==f.items['complex-control'].image)throw Error('Readable/complex progress policy changed '+theme+'/'+level+' '+JSON.stringify([f.items.readable.ink,source.items.readable.ink,f.items.complex.image,f.items['complex-control'].image]));
      await page.evaluate("document.querySelector('[data-audit-id=partial]').classList.toggle('resample');scrollTo(0,10);scrollTo(0,0)");
      await settled(read,g=>g.items.partial.ink===f.items.partial.ink,theme+' progress resampling');
      results.push({case:'thin-semantic-progress',theme,level,passed:true});
    }
  });
  await runCase('translucent-validation-gradient', async () => {
    const url=server.base+'/fixtures/diagnostics/infojobs-validation.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'translucent validation gradient');
    const read=()=>page.evaluate("(()=>({body:getComputedStyle(document.body).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.color,fill:s.webkitTextFillColor,background:s.backgroundColor,image:s.backgroundImage,width:s.borderTopWidth,edge:s.borderTopColor,edgeStyle:s.borderTopStyle,box:[r.width,r.height],text:e.querySelector('p')&&getComputedStyle(e.querySelector('p')).webkitTextFillColor}]})),close:getComputedStyle(document.querySelector('.ij-CloseButton path')).fill}))()");
    const source=await read();
    const backgrounds=f=>[...f.items.card.image.matchAll(/(?:color|rgba?)\([^()]*\)/g)].map(([v])=>composite(color(v),color(f.body)));
    if(backgrounds(source).length!==2||!source.items.card.image.includes('/ 0.08'))throw Error('Validation source alpha gradient changed');
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);
      const expectedBody={chromium:'rgb(18, 18, 18)',soft:'rgb(48, 55, 69)',contrast:'rgb(17, 21, 29)'}[theme];
      const f=await settled(read,f=>f.body===expectedBody&&backgrounds(f).every(bg=>['title','description'].every(id=>contrast(color(f.items[id].fill),bg)>=4.5)),theme+' translucent gradient text');
      const bgs=backgrounds(f),actionBgs=bgs.map(bg=>composite(color(f.items.action.background),bg));
      for(const id of ['title','description'])if(color(f.items[id].background)[3]!==0)throw Error('Gradient label gained a backing');
      if(actionBgs.some(bg=>contrast(color(f.items['action-label'].fill),bg)<4.5)||bgs.some(bg=>contrast(color(f.close),bg)<4.5))throw Error('Translucent gradient control ink is unreadable');
      if(f.items.card.image!==source.items.card.image||f.items.action.edgeStyle!=='dashed'||f.items.action.width!==source.items.action.width)throw Error('Validation card source drawing changed');
      if(actionBgs.some(bg=>contrast(color(f.items.action.edge),bg)<3))throw Error('Selected dashed action edge remains dark');
      if(contrast(color(f.items.light.text),[255,255,255,1])<7)throw Error('Known bright backing got a light label '+theme+'/'+level+' '+JSON.stringify(f.items.light));
      for(const id of Object.keys(source.items))if(JSON.stringify(f.items[id].box)!==JSON.stringify(source.items[id].box))throw Error('Gradient repair changed geometry: '+theme+'/'+level+' '+id+' '+JSON.stringify([source.items[id].box,f.items[id].box]));
      for(const id of ['unknown','layered'])if(f.items[id].image!==source.items[id].image)throw Error('Unknown/layered gradient paint changed');
      if(contrast(color(f.items.tag.edge),color(f.body))<3)throw Error('Neutral source-light tag border stays dark');
      const stable=JSON.stringify([f.items.title.fill,f.items.description.fill,f.items['action-label'].fill]);
      await page.evaluate("document.querySelector('[data-audit-id=card]').classList.toggle('resample');scrollTo(0,20);scrollTo(0,0)");
      await settled(read,g=>JSON.stringify([g.items.title.fill,g.items.description.fill,g.items['action-label'].fill])===stable,theme+' gradient resampling');
      results.push({case:'translucent-validation-gradient',theme,level,textContrast:Math.min(...bgs.map(bg=>contrast(color(f.items.description.fill),bg))),passed:true});
    }
  });
  await runCase('navigation-hover-selection-underline', async () => {
    const url=server.base+'/fixtures/diagnostics/navigation-underlines.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'navigation wrapper underline');
    await page.evaluate("document.body.style.zoom='1.25'");
    const read=()=>page.evaluate("(()=>({background:getComputedStyle(document.querySelector('nav')).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{ink:s.borderBottomColor,width:s.borderBottomWidth,shadow:s.boxShadow,box:[r.width,r.height],x:r.x+r.width/2,y:r.y+r.height/2}]}))}))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast']){let off;
      for(const level of ['off','very-low','low','medium','high','maximum']){
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});await browser.rule(url,theme,level);
        const rest=await settled(read,f=>color(f.background)[0]<128&&contrast(color(f.items.current.ink),color(f.background))>=4.5,theme+'/'+level+' navigation current ink');
        if(color(rest.items.hover.ink)[3]!==0||rest.items.hover.shadow!=='none')throw Error('Navigation transparent resting side became visible');
        const {x,y}=rest.items.hover;await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
        const hovered=await settled(read,f=>contrast(color(f.items.hover.ink),color(f.background))>=4.5,theme+'/'+level+' wrapper hover ink');
        for(const id of ['hover','current','own']){
          if(hovered.items[id].width!==source.items[id].width||JSON.stringify(hovered.items[id].box)!==JSON.stringify(source.items[id].box))throw Error('Navigation underline changed layout');
          if(level==='off'&&hovered.items[id].shadow!=='none')throw Error('Off added a navigation shadow');
          if(off&&hovered.items[id].ink!==off.items[id].ink)throw Error('Navigation emphasis washed out semantic blue');
          if(level==='maximum'&&!hovered.items[id].shadow.includes('inset'))throw Error('Navigation emphasis did not extend underline');
        }
        if(level==='off')off=hovered;
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
        await settled(read,f=>color(f.items.hover.ink)[3]===0&&f.items.hover.shadow==='none',theme+' underline hover cleared');
        results.push({case:'navigation-hover-selection-underline',theme,level,passed:true});
      }
    }
  });
  await runCase('navigation-rest-hover-separation', async () => {
    const url=server.base+'/fixtures/diagnostics/navigation-surfaces.html';
    await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'navigation surfaces');
    const read=()=>page.evaluate("(()=>({canvas:getComputedStyle(document.body).backgroundColor,nav:getComputedStyle(document.querySelector('nav')).backgroundColor,items:Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{fill:s.backgroundColor,ink:s.color,border:s.borderBottomColor,width:s.borderBottomWidth,box:[r.width,r.height],x:r.x+r.width/2,y:r.y+r.height/2}]}))}))()");
    const source=await read(),ids=['home','reviews','selected','icon','account','transparent'];
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
      await browser.rule(url,theme,level);
      const rest=await settled(read,f=>Math.max(...color(f.canvas).slice(0,3))<128&&ids.every(id=>color(f.items[id].fill)[3]===0||contrast(color(f.items[id].fill),color(f.nav))<1.08),theme+' resting navigation');
      if(contrast(color(rest.items.action.fill),color(rest.canvas))<1.5)throw Error('Navigation repair flattened an independent action');
      for(const id of ids)if(JSON.stringify(rest.items[id].box)!==JSON.stringify(source.items[id].box)||rest.items[id].width!==source.items[id].width)throw Error('Navigation geometry changed: '+id);
      for(const id of ['home','icon','account']){
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:rest.items[id].x,y:rest.items[id].y});
        await settled(read,f=>f.items[id].fill!==rest.items[id].fill,theme+' '+id+' hover appears');
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
        await settled(read,f=>f.items[id].fill===rest.items[id].fill,theme+' '+id+' hover clears');
      }
      await page.evaluate("document.querySelector('[data-audit-id=home]').focus();scrollTo(0,20);scrollTo(0,0);document.activeElement.blur()");
      await settled(read,f=>ids.every(id=>f.items[id].fill===rest.items[id].fill),theme+' navigation after focus/scroll');
      results.push({case:'navigation-rest-hover-separation',theme,level,passed:true});
    }
  });
  await runCase('unlinked-inline-loading-wordmark', async () => {
    const url=server.base+'/fixtures/diagnostics/loading-wordmark.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'loading wordmark');
    const read=()=>page.evaluate("(()=>{const e=document.querySelector('[data-audit-id=wordmark]'),r=e.getBoundingClientRect(),p=e.querySelector('path'),bar=document.querySelector('#preloader');return{ink:getComputedStyle(p).fill,path:p.getAttribute('d'),box:[r.width,r.height],background:getComputedStyle(document.body).backgroundColor,progress:[bar.outerHTML,getComputedStyle(bar.querySelector('#loading-line-main')).animationName],animated:[...document.querySelectorAll('[data-audit-id=animated],[data-audit-id=css-animated]')].map(e=>e.outerHTML),mixed:[...document.querySelector('[data-audit-id=mixed]').querySelectorAll('path')].map(p=>getComputedStyle(p).fill)}})()");const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>contrast(color(f.ink),color(f.background))>=6.9,theme+' unlinked inline wordmark');
      if(f.path!==source.path||JSON.stringify(f.box)!==JSON.stringify(source.box)||JSON.stringify(f.progress)!==JSON.stringify(source.progress)||JSON.stringify(f.animated)!==JSON.stringify(source.animated)||JSON.stringify(f.mixed)!==JSON.stringify(source.mixed))throw Error('Loading vector geometry, progress animation or palette changed');
      results.push({case:'unlinked-inline-loading-wordmark',theme,level,ratio:contrast(color(f.ink),color(f.background)),passed:true});
    }
  });
  await runCase('verified-opacity-only-artwork', async () => {
    const url=server.base+'/fixtures/diagnostics/opacity-artwork.html';
    await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'opacity artwork');
    const read=()=>page.evaluate("(()=>Object.fromEntries([...document.images].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{src:e.getAttribute('src'),filter:s.filter,content:s.content,box:[r.width,r.height],own:s.backgroundColor,background:getComputedStyle(document.body).backgroundColor}]})))()");
    const source=await sourcePaint(read,'opacity artwork');
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);
      const f=await settled(read,f=>f.pulse.filter!=='none'&&f.static.filter!=='none'&&f['static-mixed'].own==='rgb(255, 255, 255)'&&f.pulse.background===({chromium:'rgb(18, 18, 18)',soft:'rgb(48, 55, 69)',contrast:'rgb(17, 21, 29)'})[theme],theme+' opacity-only glyph tint and static mixed backing');
      if(f['static-mixed'].filter!=='none'||f['static-mixed'].own!=='rgb(255, 255, 255)'||color(f.pulse.own)?.[3]!==0||color(f.static.own)?.[3]!==0)throw Error('Mixed artwork backing leaked into uniform glyph tint: '+JSON.stringify({theme,level,f}));
      if(f.static.filter!==f.pulse.filter)throw Error('Equivalent static/opacity source inks received different opaque tints: '+JSON.stringify({theme,level,static:f.static.filter,pulse:f.pulse.filter}));
      for(const[id,paint]of Object.entries(f)){
        if(paint.src!==source[id].src||JSON.stringify(paint.box)!==JSON.stringify(source[id].box)||paint.content!=='normal')throw Error('Opacity image resource/geometry/animation replaced: '+id);
        if(!['static','pulse'].includes(id)&&paint.filter!=='none')throw Error('Unsupported animation or readable ink tinted: '+id);
      }
      const ink=await page.evaluate("(()=>{const e=document.querySelector('[data-audit-id=static]'),c=document.createElement('canvas');c.width=160;c.height=56;const x=c.getContext('2d');x.filter=getComputedStyle(e).filter;x.drawImage(e,0,0);return [...x.getImageData(20,20,1,1).data].slice(0,3).concat(1)})()");
      if(contrast(ink,color(f.pulse.background))<7||contrast(composite([...ink.slice(0,3),.8],color(f.pulse.background)),color(f.pulse.background))<4.5)throw Error('Opacity-extreme glyph contrast insufficient: '+JSON.stringify({theme,ink,background:f.pulse.background,ratio:contrast(ink,color(f.pulse.background)),dim:contrast(composite([...ink.slice(0,3),.8],color(f.pulse.background)),color(f.pulse.background)),filter:f.pulse.filter}));
      if(level==='off'){
        const clip=await page.evaluate("(()=>{const r=document.querySelector('[data-audit-id=pulse]').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()");
        const pixels=[];
        for(let i=0;i<7;i++){
          await page.evaluate("document.querySelector('.images').classList.toggle('resample');scrollTo(0,0)");
          const current=await read();if(current['static-mixed'].own!=='rgb(255, 255, 255)'||current.static.filter!==f.static.filter||current.pulse.filter!==f.pulse.filter)throw Error('Animated/static artwork repair flickered during resampling');
          const{data}=await page.send('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
          pixels.push(await page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return [...x.getImageData(20,20,1,1).data].slice(0,3).concat(1)})()`));
          // Samples intentionally span the 2s source cycle to verify real
          // animation, not a fixed replacement image with a plausible filter.
          await page.evaluate('new Promise(r=>setTimeout(r,280))');
        }
        await writeFile(path.join(directory,'opacity-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
        if(new Set(pixels.map(p=>p.join(','))).size<2||pixels.some(p=>contrast(p,color(f.pulse.background))<4.4))throw Error('Opacity animation froze or lost visible-state contrast: '+JSON.stringify({theme,pixels,background:f.pulse.background,filter:f.pulse.filter}));
      }
      results.push({case:'verified-opacity-only-artwork',theme,level,passed:true});
    }
  });
  await runCase('source-separated-dark-panel', async () => {
    const url=server.base+'/fixtures/diagnostics/dark-source-panel.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'dark source panel');
    const read=()=>page.evaluate("(()=>Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();let p=e.parentElement,bg;while(p){bg=getComputedStyle(p).backgroundColor;if(bg.startsWith('rgb('))break;p=p.parentElement}return[e.dataset.auditId,{background:s.backgroundColor,parent:bg,box:[r.width,r.height],border:s.borderBottomWidth,outline:s.outlineStyle,shadow:s.boxShadow}]})))()");
    const source=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>contrast(color(f.positive.background),color(f.positive.parent))>=1.2,theme+' source-separated dark panel');
      for(const[id,p]of Object.entries(f))if(JSON.stringify(p.box)!==JSON.stringify(source[id].box)||p.border!==source[id].border)throw Error('Dark panel geometry changed');
      if(level==='off'&&(f.positive.outline!=='none'||f.positive.shadow!=='none'))throw Error('Dark panel acquired an Off frame');
      if(theme==='chromium'&&f['dark-parent'].background!==source['dark-parent'].background)throw Error('Dark-parent preservation changed');
      if(theme==='chromium'&&f.flat.background!==source.flat.background)throw Error('Unpadded band lifted');
      results.push({case:'source-separated-dark-panel',theme,level,ratio:contrast(color(f.positive.background),color(f.positive.parent)),passed:true});
    }
  });
  await runCase('scroll-default-link-stability', async () => {
    const url=server.base+'/fixtures/scroll-banner.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.querySelectorAll('article').length===240"),'scroll link case');
    await page.evaluate("document.querySelector('article').insertAdjacentHTML('beforeend','<a data-audit-id=authored-link href=\"#content\" style=\"color:#236abe\">Authored blue link</a><span style=\"color-scheme:dark\"><a data-audit-id=authored-scheme href=\"#content\">Authored dark scheme</a></span>')");
    const boxes=await page.evaluate("[...document.querySelectorAll('[data-audit-id=scroll-link],[data-audit-id=authored-link],[data-audit-id=authored-scheme]')].map(e=>{const r=e.getBoundingClientRect();return[r.width,r.height]})");
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);
      await until(()=>page.evaluate("document.querySelector('[data-audit-id=scroll-link]').hasAttribute('data-native-dark-mode-paint')"),'scroll link paint');
      await settled(()=>page.evaluate("({body:getComputedStyle(document.body).backgroundColor,links:[...document.querySelectorAll('[data-audit-id=scroll-link],[data-audit-id=authored-link],[data-audit-id=authored-scheme]')].map(e=>({marker:e.getAttribute('data-native-dark-mode-paint'),ink:getComputedStyle(e).color,fill:getComputedStyle(e).webkitTextFillColor}))})"),f=>f.body===({chromium:'rgb(18, 18, 18)',soft:'rgb(48, 55, 69)',contrast:'rgb(17, 21, 29)'})[theme]&&(theme==='chromium'?f.links[0].marker?.startsWith('chromium-'):f.links[0].marker?.startsWith('link')),theme+' incoming link renderer ready');
      const frames=await page.evaluate("new Promise(resolve=>{const rows=[];let index=0;const es=[...document.querySelectorAll('[data-audit-id=scroll-link],[data-audit-id=authored-link],[data-audit-id=authored-scheme]')];function frame(){scrollTo(0,index%40<20?150:0);rows.push(es.map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return{color:s.color,fill:s.webkitTextFillColor,scheme:s.colorScheme,box:[r.width,r.height]}}));if(++index<120)requestAnimationFrame(frame);else resolve(rows)}requestAnimationFrame(frame)})");
      for(let n=0;n<3;n++){
        if(new Set(frames.map(f=>f[n].color+'|'+f[n].fill)).size!==1)throw Error('Scroll link ink changed between frames: '+theme+'/'+n);
        if(frames.some(f=>JSON.stringify(f[n].box)!==JSON.stringify(boxes[n])))throw Error('Scroll link geometry changed');
      }
      if(theme==='chromium'&&frames.some(f=>f[2].scheme!=='dark'))throw Error('Authored dark color-scheme was not retained');
      results.push({case:'scroll-default-link-stability',theme,level,frames:frames.length,passed:true});
    }
  });
  await runCase('nested-card-image-glyph', async () => {
    const url=server.base+'/fixtures/diagnostics/kotlin-community.html';
    await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'nested card image');
    await page.evaluate('Promise.all([...document.images].map(image=>image.decode()))');
    const read=()=>page.evaluate(`(async()=>{const out={};for(const e of document.querySelectorAll('img')){
      const s=getComputedStyle(e),r=e.getBoundingClientRect();let n=e,bg;
      while(n){const c=getComputedStyle(n).backgroundColor;if(/^rgb\\(/.test(c)){bg=c;break;}n=n.parentElement;}
      const c=document.createElement('canvas');c.width=e.naturalWidth;c.height=e.naturalHeight;const x=c.getContext('2d');x.filter=s.filter;x.drawImage(e,0,0);
      const a=x.getImageData(0,0,c.width,c.height).data,inks=[];for(let i=0;i<a.length;i+=4)if(a[i+3]>=224)inks.push([...a.slice(i,i+3),1]);
      out[e.dataset.auditId]={src:e.getAttribute('src'),box:[r.width,r.height],filter:s.filter,content:s.content,background:bg,own:s.backgroundColor,inks};
    }return out})()`);
    const source=await sourcePaint(read,'nested card image source');
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);
      const f=await settled(read,f=>f.reported.filter!=='none'&&f.reported.inks.length&&f.reported.inks.every(i=>i.slice(0,3).every(v=>v>=248)&&contrast(i,color(f.reported.background))>=6.9)&&['white','large','unlabeled','unlinked','deep'].every(id=>f[id].filter!=='none'&&f[id].inks.length),theme+' '+level+' all neutral glyphs adapted');
      for(const id of Object.keys(source)){
        if(f[id].src!==source[id].src||JSON.stringify(f[id].box)!==JSON.stringify(source[id].box)||f[id].content!=='normal'||color(f[id].own)?.[3]!==0)throw Error('Nested glyph resource, geometry or backing changed: '+id);
        if(!['reported','white','large','unlabeled','unlinked','deep'].includes(id)&&f[id].filter!==source[id].filter)throw Error('Nested glyph tint leaked to preservation control: '+id);
      }
      for(const id of ['large','unlabeled','unlinked','deep'])if(f[id].filter==='none'||f[id].inks.some(i=>contrast(i,color(f[id].background))<6.9))throw Error('Verified neutral silhouette stayed dark: '+theme+'/'+level+'/'+id+' '+JSON.stringify({filter:f[id].filter,background:f[id].background,inks:[...new Set(f[id].inks.map(ink=>ink.join(',')))]}));
      if(f.white.filter==='none'||f.white.inks.some(i=>contrast(i,color(f.white.background))<6.9))throw Error('Originally white image wrapper lost glyph contrast');
      if(f.multicolor.inks.some((ink,i)=>JSON.stringify(ink)!==JSON.stringify(source.multicolor.inks[i])))throw Error('Nested multicolor palette changed');
      await page.evaluate("document.querySelector('[data-audit-id=card]').classList.toggle('resample');scrollTo(0,100);scrollTo(0,0)");
      // Observe a real backdrop transition rather than assuming a fixed number
      // of milliseconds is enough for the mutation/resource batch to finish.
      await page.evaluate("document.querySelector('[data-audit-id=reported]').parentElement.style.setProperty('background-color','#fff','important')");
      await until(async()=>{const a=await read();return a.reported.filter==='none';},theme+' nested bright backing restores source glyph');
      await page.evaluate("document.querySelector('[data-audit-id=reported]').parentElement.style.removeProperty('background-color')");
      await until(async()=>{const a=await read();return a.reported.filter===f.reported.filter;},theme+' nested dark backing restores glyph contrast');
      const again=await read();if(again.reported.filter!==f.reported.filter||again.reported.background!==f.reported.background)throw Error('Nested glyph resampling instability');
      results.push({case:'nested-card-image-glyph',theme,level,contrast:Math.min(...f.reported.inks.map(i=>contrast(i,color(f.reported.background)))),passed:true});
    }
    await browser.rule(url,'source');
    await until(async()=>{const f=await read();return f.reported.filter==='none'&&f.reported.background===source.reported.background;},'nested image source restored');
  });
  await runCase('background-wordmarks', async () => {
    const url=server.base+'/fixtures/diagnostics/background-wordmarks.html';
    await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'CSS wordmarks');
    const read=()=>page.evaluate("(()=>Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const r=e.getBoundingClientRect();return[e.dataset.auditId,{box:[r.width,r.height],marker:e.getAttribute('data-native-dark-mode-paint'),layers:['','::before','::after'].map(p=>{const s=getComputedStyle(e,p);return{background:s.backgroundColor,image:s.backgroundImage,filter:s.filter,opacity:s.opacity,display:s.display,width:s.width,height:s.height,position:s.backgroundPosition,size:s.backgroundSize,repeat:s.backgroundRepeat}})}]})))()");
    const pixels=async()=>{
      const clip=await page.evaluate("(()=>{const r=document.querySelector('[data-audit-id=reported]').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()");
      const {data}=await page.send('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
      return page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return [...x.getImageData(0,0,c.width,c.height).data]})()`);
    };
    // Source screenshot waits for the CSS resource, not just document.readyState.
    await page.evaluate("(async()=>{const s=getComputedStyle(document.querySelector('[data-audit-id=reported]'),'::before'),i=new Image();i.src=JSON.parse(s.backgroundImage.slice(4,-1));await i.decode()})()");
    const original=await read(),baseline=await pixels();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','very-low','low','medium','high','maximum']){
      await browser.rule(url,theme,level);
      // Captions increase the gallery height. Exercise each target in view;
      // offscreen lazy paint is not a failed resource classification.
      for(const id of ['fade','dark','hero']){
        await page.evaluate(`document.querySelector('[data-audit-id=${id}]').scrollIntoView({block:'center'})`);
        await until(async()=>color((await read())[id].layers[1].background)?.[0]===255,theme+' visible wordmark '+id);
      }
      await page.evaluate('scrollTo(0,0)');

      const f=await settled(read,f=>color(f.reported.layers[1].background)?.[0]>=240&&color(f.own.layers[0].background)?.[0]===255&&['unlinked','repeat','crop','hero','fade','dark'].every(id=>color(f[id].layers[1].background)?.[0]===255&&(theme==='chromium'?f[id].marker?.startsWith('chromium-'):f[id].marker?.includes('paint-'))),theme+' settled CSS artwork backings').catch(async e=>{throw Error(e.message+' '+JSON.stringify(Object.fromEntries(Object.entries(await read()).map(([id,f])=>[id,{marker:f.marker,bg:f.layers[1].background,opacity:f.layers[0].opacity}]))));});
      for(const id of Object.keys(original)){
        if(JSON.stringify(f[id].box)!==JSON.stringify(original[id].box))throw Error('CSS artwork host geometry changed: '+id);
        for(let i=0;i<3;i++)for(const property of ['image','filter','opacity','display','width','height','position','size','repeat'])if(f[id].layers[i][property]!==original[id].layers[i][property])throw Error('CSS artwork source/geometry altered: '+id+'/'+property);
      }
      for(const id of ['readable','opaque','animated'])if(color(f[id].layers[1].background)?.[3]!==0)throw Error('CSS artwork backing leaked to preservation control: '+id);
      for(const id of ['unlinked','repeat','crop','hero','fade','dark'])if(color(f[id].layers[1].background)?.[0]!==255)throw Error('Static CSS artwork lost its necessary backing: '+JSON.stringify({id,theme,level,paint:f[id]}));
      if(color(f.white.layers[1].background)?.[0]!==255||f.reported.layers[2].display!=='none')throw Error('Authored backing or hidden layer lost');
      if(level==='off'){
        const frames=await page.evaluate("new Promise(done=>{const ids=['reported','own','unlinked','repeat','crop','hero'],es=ids.map(id=>document.querySelector('[data-audit-id='+id+']')),rows=[];let i=0;function frame(){document.querySelector('.row').classList.toggle('resample');rows.push(es.map(e=>getComputedStyle(e,e.dataset.auditId==='own'?'':'::before').backgroundColor));if(++i<30)requestAnimationFrame(frame);else done(rows)}requestAnimationFrame(frame)})");
        if(frames.some(row=>row.some(bg=>!color(bg)||color(bg)[3]!==1||color(bg)[0]<240)))throw Error('CSS wordmark backing flickered during class resampling: '+theme);
      }
      // Flattening a fractional-alpha ancestor can shift antialiased channels by
      // up to three 8-bit levels. Resource strings and geometry remain exact.
      if(level==='off'||level==='maximum')await until(async()=>{const a=await pixels();return a.every((v,i)=>Math.abs(v-baseline[i])<=3);},theme+' unchanged mixed-artwork pixels').catch(async e=>{const a=await pixels();await writeFile(path.join(directory,'wordmark-pixel-debug.json'),JSON.stringify({baseline,actual:a,facts:await read()}));throw e;});
      results.push({case:'background-wordmarks',theme,level,passed:true});
    }
  });
  await runCase('compact-external-glyphs', async () => {
    const url = server.base + '/fixtures/diagnostics/compact-external-glyphs.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"), 'external fixture artwork decoded');
    const positives = ['category', 'search', 'extension', 'radar', 'coupons', 'feedback', 'collection', 'flask'];
    const negatives = ['disabled', 'mixed', 'unpaired'];
    const surfaces = ['search-frame', 'disabled-frame', 'lab-text', 'dark-source', 'eyebrow-backdrop',
      'eyebrow', 'eyebrow-dot', 'eyebrow-matching'];
    const read = () => page.evaluate(`Object.fromEntries(
      ${JSON.stringify([...positives, ...negatives, ...surfaces])}.map(id => {
        const node = document.getElementById(id), s = getComputedStyle(node), r = node.getBoundingClientRect();
        return [id, { box: [r.x, r.y, r.width, r.height], src: node.currentSrc, content: s.content,
          filter: s.filter, color: s.color, background: s.backgroundColor, border: s.borderTopColor,
          width: s.borderTopWidth, outline: s.outlineStyle, image: s.backgroundImage }];
      }))`);
    const screenshot = async () =>
      decodeScreenshotPng(Buffer.from((await page.send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
    const source = await read();
    const sourcePixels = await screenshot();
    let previousBorder;
    for (const theme of ['chromium', 'soft', 'contrast']) for (const level of ['off', 'maximum']) {
      await browser.rule(url, theme, level);
      const facts = await settled(read, f => positives.every(id => f[id].filter !== 'none'), theme + ' ' + level + ' verified glyphs')
        .catch(async error => { throw Error(error.message+' '+JSON.stringify(await read())); });
      const pixels = await screenshot();
      const sample = (shot, x, y) => [...shot.pixels.subarray((y*shot.width+x)*4, (y*shot.width+x)*4+3), 1];
      const canvas = sample(pixels, 1, 1);
      if (sample(sourcePixels, 1, 1)[0] < 250 || canvas[0] >= 65 ||
          contrast(color(facts['lab-text'].color), canvas) < 7) throw Error('Lab canvas or text did not adapt');
      if (theme === 'chromium') {
        const [darkX,darkY,darkWidth] = facts['dark-source'].box;
        const [sourceX,sourceY,sourceWidth] = source['dark-source'].box;
        if (String(sample(pixels, Math.floor(darkX+darkWidth)-3, Math.ceil(darkY)+2)) !==
            String(sample(sourcePixels, Math.floor(sourceX+sourceWidth)-3, Math.ceil(sourceY)+2)))
          throw Error('Authored dark Lab backdrop changed');
        const badge = facts.eyebrow, parent = facts['eyebrow-backdrop'], dot = facts['eyebrow-dot'];
        const sourceRatio = contrast(color(source.eyebrow.background), color(source['eyebrow-backdrop'].background));
        const repairedRatio = contrast(color(badge.background), color(parent.background));
        if (repairedRatio < sourceRatio || repairedRatio > sourceRatio+.08 || facts['eyebrow-matching'].background !== parent.background ||
            dot.image !== source['eyebrow-dot'].image || String(dot.box.slice(2)) !== '8,8' ||
            String(badge.box.slice(2)) !== String(source.eyebrow.box.slice(2))) throw Error('Label fill, geometry or accent changed incorrectly');
      }
      for (const id of [...positives, ...negatives]) {
        const f = facts[id], authored = source[id];
        if (f.src !== authored.src || f.content !== authored.content ||
            JSON.stringify(f.box.slice(2)) !== JSON.stringify(authored.box.slice(2))) throw Error('Image identity or geometry changed: '+id);
        if (negatives.includes(id)) {
          if (f.filter !== authored.filter) throw Error('Preservation control changed: '+id);
          continue;
        }
        const [x,y,w,h] = f.box, backdrop = sample(pixels, Math.ceil(x), Math.ceil(y));
        let inkContrast = 0;
        for (let row = Math.ceil(y); row < Math.floor(y+h); row++) {
          for (let column = Math.ceil(x); column < Math.floor(x+w); column++) {
            inkContrast = Math.max(inkContrast, contrast(sample(pixels, column, row), backdrop));
          }
        }
        if (inkContrast < 6) throw Error('Displayed icon contrast below target: '+id+' ('+inkContrast+')');
      }
      const frame = facts['search-frame'], [x,y,w] = frame.box;
      const center = Math.round(x+w/2), top = Math.floor(y);
      const inset = sample(pixels, center, top+3);
      const borderContrast = Math.max(contrast(sample(pixels, center, top), inset),
        contrast(sample(pixels, center, top+1), inset));
      const disabled = facts['disabled-frame'];
      if (frame.width !== '1px' || disabled.width !== source['disabled-frame'].width ||
          disabled.border === frame.border || (theme === 'chromium' && disabled.border !== source['disabled-frame'].border) ||
          borderContrast < 2.8 || (level === 'maximum' && borderContrast <= previousBorder)) {
        throw Error('Dialog frame failed contrast, separator, or preservation check: '+JSON.stringify({theme,level,borderContrast,previousBorder,frame}));
      }
      previousBorder = borderContrast;
      await page.evaluate("document.querySelector('#search-frame').focus()");
      if ((await read())['search-frame'].outline !== 'solid') throw Error('Dialog keyboard outline lost');
      await page.evaluate("document.querySelector('#search-frame').blur(); document.querySelector('#category-host').classList.toggle('resample')");
      await settled(read, f => positives.every(id => f[id].filter === facts[id].filter), theme+' glyphs after resample');
      results.push({case:'compact-external-glyphs',theme,level,borderContrast,passed:true});
    }
    await browser.rule(url, 'source');
    await settled(read, f => positives.every(id => f[id].filter === 'none') &&
      f['search-frame'].border === source['search-frame'].border, 'restored source artwork and frame');
  });
  await runCase('voicechanger-accent-gradient', async () => {
    const url = server.base + '/fixtures/diagnostics/voicechanger-accent-gradient.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('promo'))"), 'tinted promotion source');
    const read = () => page.evaluate(`(() => {
      const readNode = id => {
        const node = document.getElementById(id);
        const style = getComputedStyle(node), box = node.getBoundingClientRect();
        return {image: style.backgroundImage, fill: style.backgroundColor, ink: style.webkitTextFillColor,
          box: [box.x,box.y,box.width,box.height], borderWidth: style.borderTopWidth};
      };
      return Object.fromEntries(['promo','name','description','action','control'].map(id=>[id,readNode(id)]));
    })()`);
    const capture = async facts => {
      const {data} = await page.send('Page.captureScreenshot', {format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const pixel = ([x,y,w,h], nearX, nearY) => {
        const offset = (Math.floor(y+h*nearY)*width+Math.floor(x+w*nearX))*4;
        return [...pixels.subarray(offset,offset+3)];
      };
      return {warm:pixel(facts.promo.box,.03,.08),neutral:pixel(facts.promo.box,.97,.9),
        action:pixel(facts.action.box,.5,.16)};
    };
    const source = await sourcePaint(read, 'tinted promotion');
    const original = await capture(source);
    const tint = 'oklab(0.769006 0.0640422 0.176756 / 0.12)';
    assert.ok(source.promo.image.includes(tint) && source.promo.image.includes('lab(100 0 0)'));
    assert.deepEqual(original.neutral,[255,255,255]);
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts = await settled(read, f => !f.promo.image.includes('lab(100 0 0)') && f.name.ink.startsWith('rgb('),
        `${theme}/${level} tinted promotion`);
      const actual = await capture(facts);
      assert.ok(facts.promo.image.includes(tint),'Subtle tint and alpha must be retained');
      assert.equal(facts.control.image,source.control.image,'Strong colored gradient must be retained');
      assert.equal(facts.promo.borderWidth,source.promo.borderWidth);
      for (const id of ['promo','action']) assert.deepEqual(facts[id].box,source[id].box);
      assert.ok(Math.max(...actual.warm,...actual.neutral)<100,'Card pixels must be dark');
      assert.ok(actual.warm[0]>actual.neutral[0]+10,'Amber corner must remain distinct');
      for (const id of ['name','description']) for (const pixel of [actual.warm,actual.neutral]) {
        assert.ok(contrast(color(facts[id].ink),[...pixel,1])>=4.5,
          `${theme}/${level}: ${id} ink ${facts[id].ink} must contrast with card pixel ${pixel}`);
      }
      assert.deepEqual(actual.action,original.action,'Amber action fill must be retained');
      assert.equal(facts.action.ink,source.action.ink);
      results.push({case:'voicechanger-accent-gradient',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read, 'restored tinted promotion'),source);
  });
  await runCase('voicechooser-oklab', async () => {
    const url = server.base + '/fixtures/diagnostics/voicechooser-oklab.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.getElementById('art')?.complete"), 'voicechooser source artwork');
    const read = () => page.evaluate(`Object.fromEntries(
      ['bar','view','panel','list','row-one','row-two','art','authored-dark'].map(id=>{
        const e=document.getElementById(id), s=getComputedStyle(e), r=e.getBoundingClientRect();
        return [id,{box:[r.x,r.y,r.width,r.height],bg:s.backgroundColor,color:s.color,
          blur:s.backdropFilter,filter:s.filter,src:e.currentSrc}];
      }))`);
    const capture = async () => decodeScreenshotPng(Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    const at = (image,[x,y,w]) => {
      const offset = (Math.round(y+10)*image.width+Math.round(x+w-18))*4;
      return [...image.pixels.subarray(offset,offset+3),1];
    };
    const baseline = await read(), source = await capture();
    const surfaces = {bar:.8,view:.5,panel:.7,list:.9,'row-two':.7};
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts = await settled(read, f => Object.entries(surfaces).every(([id,alpha]) => color(f[id].bg)?.[3]===alpha),
        theme+' '+level+' OKLab surfaces with authored alpha');
      const image = await capture();
      for (const id of Object.keys(surfaces)) {
        const backing = at(image,facts[id].box);
        if (at(source,baseline[id].box)[0] < 200 || backing[0] > (theme === 'soft' ? 90 : 70) || contrast(color(facts[id].color),backing) < 7 ||
            String(facts[id].box) !== String(baseline[id].box) || facts[id].blur !== baseline[id].blur) {
          throw Error('Translucent surface contrast, blur or geometry regressed: '+id);
        }
      }
      if (facts.art.src !== baseline.art.src || facts.art.filter !== 'none' ||
          String(at(image,facts['authored-dark'].box)) === String(at(image,facts.panel.box)) ||
          (theme === 'chromium' && (facts['authored-dark'].bg !== baseline['authored-dark'].bg ||
            facts['row-one'].bg !== baseline['row-one'].bg)) ||
          (theme !== 'chromium' && (color(facts['authored-dark'].bg)?.[3] !== .8 ||
            color(facts['row-one'].bg)?.[3] !== .75 ||
            contrast(at(image,facts['row-one'].box), at(image,facts['row-two'].box)) < 1.25)) ||
          String(at(image,facts['row-one'].box)) === String(at(image,facts['row-two'].box)))
        throw Error('Authored dark fill, selected tint or multicolor artwork lost');
      await page.evaluate(`document.getElementById('row-one').setAttribute('aria-selected','false');
        document.getElementById('row-two').setAttribute('aria-selected','true');`);
      await settled(read, f => f['row-one'].bg===facts['row-two'].bg && f['row-two'].bg===facts['row-one'].bg,
        level+' selected and idle paint swap');
      await page.evaluate(`document.getElementById('row-one').setAttribute('aria-selected','true');
        document.getElementById('row-two').setAttribute('aria-selected','false');`);
      results.push({case:'voicechooser-oklab',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    await settled(read, f => Object.keys(surfaces).every(id=>f[id].bg===baseline[id].bg), 'OKLab source restored');
  });
  await runCase('tintype-sticky-header', async () => {
    const stickyHeaderCase = 'tintype-sticky-header';
    const url = server.base + '/fixtures/diagnostics/tintype-sticky-header.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.readyState==='complete'&&Boolean(document.getElementById('preserved'))"), 'Tintype header ready');
    const read = () => page.evaluate(`(() => {
      const at = id => document.getElementById(id), style = id => getComputedStyle(at(id));
      const box = e => { const {x,y,width,height}=e.getBoundingClientRect(); return [x,y,width,height]; };
      const bar = style('bar'), svg = at('brand').querySelector('svg'), ink = getComputedStyle(svg);
      return {fill:bar.backgroundColor, localFill:style('local-bar').backgroundColor,
        blur:bar.backdropFilter, layout:[bar.position,bar.top,...box(at('bar'))],
        wordmark:style('wordmark').webkitTextFillColor, stroke:ink.stroke, strokeWidth:ink.strokeWidth, iconBox:box(svg),
        about:style('about').webkitTextFillColor, aboutBox:box(at('about')), hovered:at('about').matches(':hover'),
        control:style('preserved').backgroundColor, scroll:scrollY};
    })()`);
    const pixel = async (x,y) => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      const shot = decodeScreenshotPng(Buffer.from(data,'base64'));
      const offset = (y*shot.width+x)*4;
      return [...shot.pixels.subarray(offset,offset+3),1];
    };
    const source = await sourcePaint(read, 'Tintype header');
    if (source.fill !== 'oklab(0.999994 0.0000455678 0.0000200868 / 0.85)' ||
        source.blur !== 'blur(12px)' || source.layout[0] !== 'sticky' || source.layout[5] !== 56 ||
        source.stroke !== 'rgb(20, 20, 19)' || source.wordmark !== source.stroke ||
        source.about !== 'rgb(107, 106, 100)' || source.localFill !== source.fill || (await pixel(25,20))[0] !== 255) {
      throw Error('Tintype sticky header source changed: '+JSON.stringify(source));
    }
    const sourceControl = await pixel(410,100);
    const readable = async facts => {
      const backing = await pixel(25,20);
      return backing[0] < 45 && [facts.stroke,facts.wordmark,facts.about].every(ink=>contrast(color(ink),backing)>=4.5);
    };
    const move = (x,y) => page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    const [x,y] = source.aboutBox;
    const scroll = y => page.evaluate('scrollTo(0,'+y+')');
    for (const level of ['off','maximum']) {
      await browser.rule(url,'chromium',level);
      const sameHeader = f => f.fill==='rgba(27, 27, 27, 0.85)' &&
        f.localFill==='rgba(18, 18, 18, 0.85)' && f.blur===source.blur &&
        String(f.layout)===String(source.layout) && String(f.iconBox)===String(source.iconBox) &&
        f.strokeWidth===source.strokeWidth && f.control===source.control;
      const atTop = await settled(read, f=>sameHeader(f) && f.scroll===0, level+' Tintype header at top');
      const [headerPixel] = await pixel(25,20), [canvasPixel] = await pixel(25,70);
      if (headerPixel-canvasPixel < 7 || headerPixel-canvasPixel > 10 ||
          String(await pixel(410,100))!==String(sourceControl) || !await readable(atTop)) {
        throw Error('Tintype top contrast or saturated control changed');
      }
      await scroll(470);
      const scrolled = await settled(read, f=>sameHeader(f) && f.scroll===470, level+' Tintype header after scroll');
      if (!await readable(scrolled)) throw Error('Tintype sticky header lost contrast on scroll');
      await move(x+8,y+10);
      const hovered = await settled(read, f=>sameHeader(f) && f.hovered && f.about!==scrolled.about, level+' Tintype hover');
      if (!await readable(hovered)) throw Error('Tintype link lost contrast on hover');
      await move(1,1);
      await scroll(0);
      await settled(read, f=>sameHeader(f) && !f.hovered && f.scroll===0 && f.about===atTop.about, level+' Tintype leaves hover');
      results.push({case:stickyHeaderCase,theme:'chromium',level,passed:true});
    }
    for (const theme of ['soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url, theme, level);
      const sameHeader = f => color(f.fill)?.[3] === .85 && color(f.localFill)?.[3] === .85 &&
        f.fill !== f.localFill && f.blur === source.blur && String(f.layout) === String(source.layout) &&
        String(f.iconBox) === String(source.iconBox) && f.strokeWidth === source.strokeWidth;
      const top = await settled(read, f => sameHeader(f) && f.scroll === 0, theme+' separated sticky header');
      const backing = await pixel(25,20);
      if (contrast(backing, await pixel(25,70)) < 1.3 ||
          [top.stroke,top.wordmark,top.about].some(ink => contrast(color(ink),backing) < 4.5))
        throw Error('Tintype palette header boundary or ink contrast regressed');
      await scroll(470);
      const scrolled = await settled(read, f => sameHeader(f) && f.scroll === 470, theme+' header after scroll');
      const scrolledBacking = await pixel(25,20);
      if ([scrolled.stroke,scrolled.wordmark,scrolled.about].some(ink => contrast(color(ink),scrolledBacking) < 4.5))
        throw Error('Tintype palette header lost contrast on scroll');
      await scroll(0);
      await settled(read, f => sameHeader(f) && f.scroll === 0, theme+' header back at top');
      results.push({case:'tintype-sticky-header',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    const restored = await sourcePaint(read, 'restored Tintype header');
    if (JSON.stringify(restored)!==JSON.stringify(source) || (await pixel(25,20))[0]!==255) throw Error('Tintype source did not restore');
  });
  await runCase('widget-icon-contrast', async () => {
    const url=server.base+'/fixtures/diagnostics/widget-icon-contrast.html';
    await browser.rule(url,'source'); await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'widget icon assets loaded');
    const read=()=>page.evaluate(`Object.fromEntries(
      ['card-icon','card-path','card-badge','whisper','female','female-tile','mixed-webp','colored-veil','disabled-whisper','mixed-art','unreadable','readable','lightning','dark-backdrop',
       'folder-label','plain-nav','raster-nav','visible-raster','nav-logo-control','font-action','font-action-glyph','without-glyph','kilo-control','kilo-stroke','kilo-label','kilo-independent'].map(id=>{
        const e=document.getElementById(id), s=getComputedStyle(e);
        const {x,y,width,height}=e.getBoundingClientRect();
        return [id,{box:[x,y,width,height],stroke:s.stroke,src:e.currentSrc,natural:e.naturalWidth,
          filter:s.filter,bg:s.backgroundColor,color:s.color,ink:s.webkitTextFillColor,image:s.backgroundImage,
          before:getComputedStyle(e,'::before').webkitTextFillColor,outline:s.outlineStyle}];
      }))`);
    const source=await read();
    if (source.whisper.natural!==1920 || String(source.whisper.box.slice(2))!=='20,20' ||
        source.female.natural!==64 || String(source.female.box.slice(2))!=='20,20' ||
        !source['female-tile'].image.includes('oklab(') || !source['card-path'].stroke.startsWith('lab(') ||
        source['kilo-control'].bg!=='rgb(8, 202, 74)' ||
        source['kilo-stroke'].stroke!==source['kilo-label'].color || source['kilo-independent'].stroke===source['kilo-label'].color)
      throw Error('Widget fixture no longer retains the reported source paint');
    for(const theme of ['chromium','soft','contrast']) for(const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts=await settled(read,f=>f.whisper.filter!=='none' && f.female.filter!=='none' &&
        f.readable.filter!=='none' && f.lightning.filter!=='none' &&
        f['card-path'].stroke!==source['card-path'].stroke && f['raster-nav'].filter!=='none',
        theme+' '+level+' widget icons')
        .catch(async error=>{throw Error(error.message+' '+JSON.stringify(await read()));});
      const {data}=await page.send('Page.captureScreenshot',{format:'png'});
      const image=decodeScreenshotPng(Buffer.from(data,'base64'));
      const pixel=(x,y)=>{
        const offset=(y*image.width+x)*4;
        return [...image.pixels.subarray(offset,offset+3),1];
      };
      const tile=facts['female-tile'];
      const [tileX,tileY]=tile.box;
      if (!tile.image.includes('linear-gradient(') || !tile.image.includes('0.9') || !tile.image.includes('0.5') ||
          contrast(pixel(Math.ceil(tileX)+6,Math.ceil(tileY)+20), [255,255,255,1]) < 4.5 ||
          facts['colored-veil'].image!==source['colored-veil'].image)
        throw Error('Neutral gradient opacity or colored gradient preservation changed');
      const readableIcons = ['card-icon','whisper','female','readable','lightning','raster-nav'];
      for(const id of readableIcons) {
        const [x,y,w,h]=facts[id].box;
        const backing=pixel(Math.ceil(x)+1,Math.ceil(y)+1);
        let ratio=0;
        for(let row=Math.ceil(y);row<Math.floor(y+h);row++){
          for(let col=Math.ceil(x);col<Math.floor(x+w);col++)ratio=Math.max(ratio,contrast(pixel(col,row),backing));
        }
        if(ratio<4.5 || facts[id].src!==source[id].src || facts[id].image!==source[id].image ||
            String(facts[id].box.slice(2))!==String(source[id].box.slice(2)))
          throw Error('Displayed widget icon contrast, identity or dimensions regressed: '+id+' ('+ratio+')');
      }
      for(const id of ['disabled-whisper','mixed-art','mixed-webp','unreadable','dark-backdrop','visible-raster','nav-logo-control']){
        if(facts[id].filter!==source[id].filter || facts[id].bg!==source[id].bg)
          throw Error('Widget image preservation control changed: '+id);
      }
      if(theme==='chromium' && facts['folder-label'].color!==facts['plain-nav'].color)
        throw Error('Equivalent navigation labels have different ink');
      {
        const matchedLink = f => f['kilo-stroke'].stroke === f['kilo-label'].ink &&
          contrast(color(f['kilo-label'].ink), color(f['kilo-control'].bg)) >= 4.5;
        if (!matchedLink(facts) || facts['kilo-independent'].stroke !== source['kilo-independent'].stroke ||
            facts['kilo-control'].bg !== source['kilo-control'].bg ||
            String(facts['kilo-control'].box.slice(2)) !== String(source['kilo-control'].box.slice(2)))
          throw Error('Nested SVG and label colors diverged: '+JSON.stringify([facts['kilo-stroke'],facts['kilo-label']]));
        const [kx,ky,kw,kh] = facts['kilo-control'].box;
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:kx+kw/2,y:ky+kh/2});
        await settled(read,matchedLink,'hovered nested SVG and label');
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
        await page.evaluate("document.querySelector('#kilo-control').focus()");
        await settled(read,f=>f['kilo-control'].outline==='solid' && matchedLink(f),'focused nested SVG and label');
        await page.evaluate("document.querySelector('#kilo-control').blur()");
        const action=facts['font-action'], glyph=facts['font-action-glyph'];
        if(action.ink!==glyph.before || contrast(color(action.ink),color(action.bg))<4.5 ||
            (theme==='chromium' && facts['without-glyph'].bg!==source['without-glyph'].bg) ||
            String(glyph.box.slice(2))!==String(source['font-action-glyph'].box.slice(2))){
          throw Error('Generated action glyph or preservation contrast changed: '+JSON.stringify({action,glyph}));
        }
        const [x,y,w,h]=action.box;
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+w/2,y:y+h/2});
        await settled(read,f=>f['font-action-glyph'].before===f['font-action'].ink &&
          contrast(color(f['font-action'].ink),color(f['font-action'].bg))>=4.5, 'hovered action glyph and label');
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
        await page.evaluate("document.querySelector('#font-action').focus()");
        await settled(read,f=>f['font-action'].outline==='solid' &&
          f['font-action-glyph'].before===f['font-action'].ink,'focused action glyph and label');
        await page.evaluate("document.querySelector('#font-action').blur()");
      }
      results.push({case:'widget-icon-contrast',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    await settled(read,f=>f.whisper.filter==='none' && f.female.filter==='none' && f.readable.filter==='none' &&
      f['female-tile'].image===source['female-tile'].image && f['colored-veil'].image===source['colored-veil'].image &&
      f['card-path'].stroke===source['card-path'].stroke && f['raster-nav'].filter==='none' &&
      f['font-action'].bg===source['font-action'].bg, 'widget icon source restored');
  });
  await runCase('instagram-help-sprites', async () => {
    const url = server.base + '/fixtures/diagnostics/instagram-help-sprites.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate',{url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('compass'))"), 'sprite fixture');
    const targets = ['compass','key','abuse','phone','account','security','privacy','policies','other'];
    const controls = ['disabled','denied','colored','readable'];
    const read = () => page.evaluate(`(() => Object.fromEntries([...document.querySelectorAll('nav i')].map(node => {
      const style = getComputedStyle(node), box = node.getBoundingClientRect();
      return [node.id,{image:style.backgroundImage,geometry:[box.x,box.y,box.width,box.height],
        filter:style.filter,offset:style.backgroundPosition,size:style.backgroundSize}];
    })))()`);
    const readContrast = async entry => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const [x,y,w,h] = entry.geometry.map(Math.floor);
      const at = (col,row) => [...pixels.subarray((row*width+col)*4,(row*width+col)*4+3),1];
      const backing = at(x-4,y);
      let peak = 1, visibleInk = 0;
      for (let dy=0;dy<h;dy++) for (let dx=0;dx<w;dx++) {
        const ratio = contrast(at(x+dx,y+dy),backing);
        peak = Math.max(peak,ratio);
        if (ratio>=3) visibleInk++;
      }
      return {peak,visibleInk};
    };
    const source = await sourcePaint(read,'filtered navigation sprite');
    assert.equal(source.compass.offset,'0px -2924px');
    assert.equal(source.compass.size,'auto');
    assert.ok((await readContrast(source.compass)).visibleInk>30,'Original sprite must paint on the source page');
    const adapted = facts => targets.every(id => facts[id].filter.startsWith(source[id].filter+' '));
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts = await settled(read,adapted,`${theme}/${level} filtered sprites`).catch(async error => {
        const failing = await read();
        const skipped = targets.filter(id => failing[id].filter === source[id].filter);
        throw new Error(`${error.message}. Unchanged: ${skipped.join(', ')}`,{cause:error});
      });
      for (const id of controls) assert.deepEqual(facts[id],source[id],id);
      for (const id of targets) {
        assert.deepEqual({...facts[id],filter:source[id].filter},source[id]);
        const pixels = await readContrast(facts[id]);
        assert.ok(pixels.peak>=7 && pixels.visibleInk>30,`${id} must be readable: ${JSON.stringify(pixels)}`);
      }
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:200,y:facts.compass.geometry[1]+12});
      const hover = await settled(read,adapted,'hovered sprite');
      assert.ok((await readContrast(hover.compass)).peak>=7);
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:500,y:0});
      await page.evaluate("document.querySelector('#key').closest('[role=button]').focus()");
      const focus = await settled(read,adapted,'focused sprite');
      assert.ok((await readContrast(focus.key)).peak>=7);
      await page.evaluate('document.activeElement.blur()');
      results.push({case:'instagram-help-sprites',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'restored sprite'),source);
  });
  await runCase('mail-row-generated-actions', async () => {
    const url = server.base + '/fixtures/diagnostics/mail-row-generated-actions.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('row'))"), 'mail row fixture');
    const read = () => page.evaluate(`(() => Object.fromEntries([...document.querySelectorAll('li')].map(node => {
      const {x,y,width,height} = node.getBoundingClientRect();
      const before = getComputedStyle(node, '::before'), after = getComputedStyle(node, '::after');
      return [node.id,{box:[x,y,width,height],mask:before.maskImage,ink:before.backgroundColor,
        image:after.backgroundImage,filter:after.filter,edge:after.borderTopColor}];
    })))()`);
    const ratios = async facts => {
      const {data} = await page.send('Page.captureScreenshot', {format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const rgb = (x,y) => [...pixels.subarray((y*width+x)*4,(y*width+x)*4+3),1];
      return ['archive','delete'].map(id => {
        const [x,y] = facts[id].box.map(Math.floor);
        return contrast(rgb(x+18,y+14),rgb(x+5,y+18));
      });
    };
    const source = await sourcePaint(read, 'source mail row controls');
    assert.ok((await ratios(source)).every(ratio => ratio >= 7), 'Authored dark glyphs contrast against the light row');
    const adapted = facts => facts.archive.ink !== source.archive.ink &&
      (facts.delete.image !== source.delete.image || facts.delete.filter !== source.delete.filter);
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url, theme, level);
      const facts = await settled(read, adapted, `${theme}/${level} row actions`);
      for (const id of ['disabled','decoration','outside']) {
        assert.equal(facts[id].ink, source[id].ink, id);
        assert.equal(facts[id].mask, source[id].mask, id);
      }
      assert.deepEqual(facts.archive.box, source.archive.box);
      assert.deepEqual(facts.delete.box, source.delete.box);
      assert.equal(facts.archive.mask, source.archive.mask);
      assert.equal(facts.archive.edge, source.archive.edge);
      assert.ok((await ratios(facts)).every(ratio => ratio >= 3), 'Resting glyph contrast');
      await page.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:facts.archive.box[0]+18,y:facts.archive.box[1]+18});
      assert.ok((await ratios(await settled(read, adapted, 'hovered row actions'))).every(ratio => ratio >= 3), 'Hovered glyph contrast');
      await page.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:900,y:0});
      await page.evaluate("document.getElementById('row').focus()");
      assert.ok((await ratios(await settled(read, adapted, 'focused row actions'))).every(ratio => ratio >= 3), 'Focused glyph contrast');
      await page.evaluate('document.activeElement.blur()');
      results.push({case:'mail-row-generated-actions',theme,level,passed:true});
    }
    await browser.rule(url, 'source');
    assert.deepEqual(await sourcePaint(read, 'restored mail row controls'), source);
  });
  await runCase('mail-sidebar-label-ink', async () => {
    const url = server.base + '/fixtures/diagnostics/mail-sidebar-label-ink.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('clipped'))"), 'sidebar label fixture');
    const read = () => page.evaluate(`(() => Object.fromEntries([...document.querySelectorAll('.tag')].map(node => {
      const {x,y,width,height} = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return [node.id,{box:[x,y,width,height],mask:style.maskImage,shape:style.clipPath,ink:style.backgroundColor}];
    })))()`);
    const ratios = async facts => {
      const {data} = await page.send('Page.captureScreenshot', {format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const rgb = (x,y) => [...pixels.subarray((y*width+x)*4,(y*width+x)*4+3),1];
      return ['clipped','masked'].map(id => {
        const [x,y] = facts[id].box.map(Math.floor);
        assert.deepEqual(rgb(x+1,y+1),rgb(x-2,y+1),`${id} keeps transparent corners`);
        return contrast(rgb(x+9,y+10),rgb(x+1,y+1));
      });
    };
    const original = await sourcePaint(read,'authored sidebar label fill');
    assert.equal(original.clipped.ink,'rgb(255, 255, 255)');
    assert.equal(original.masked.ink,original.clipped.ink);
    assert.deepEqual(original.clipped.box.slice(2),[20,20]);
    assert.ok((await ratios(original)).every(ratio=>ratio>=7));
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts = await settled(read,f=>f.tile.ink!==original.tile.ink,`${theme}/${level} sidebar darkening`);
      for (const id of ['clipped','masked','colored']) assert.deepEqual(facts[id],original[id],id);
      assert.notEqual(facts.decoration.ink,original.decoration.ink);
      assert.ok((await ratios(facts)).every(ratio=>ratio>=4.5));
      const [x,y] = facts.clipped.box;
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+10,y:y+10});
      await page.evaluate("document.querySelector('a').focus()");
      assert.ok((await ratios(await read())).every(ratio=>ratio>=4.5));
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:900,y:0});
      await page.evaluate('document.activeElement.blur()');
      results.push({case:'mail-sidebar-label-ink',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'restored sidebar labels'),original);
  });
  await runCase('lidl-inline-mask', async () => {
    const url = server.base + '/fixtures/diagnostics/lidl-inline-mask.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('delivery'))"), 'inline mask fixture');
    const read = () => page.evaluate(`(() => Object.fromEntries([...document.querySelectorAll('p > span')].map(node => {
      const {x,y,width,height} = node.getBoundingClientRect(), style = getComputedStyle(node);
      return [node.id,{box:[x,y,width,height],mask:style.maskImage,size:style.maskSize,ink:style.backgroundColor}];
    })))()`);
    const glyphContrast = async entry => {
      const {data} = await page.send('Page.captureScreenshot', {format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const [x,y,w,h] = entry.box.map(Math.floor);
      const rgb = (x,y) => [...pixels.subarray((y*width+x)*4,(y*width+x)*4+3),1];
      const backing = rgb(x-4,y);
      let peak = 1;
      for (let dy=0;dy<h;dy++) for (let dx=0;dx<w;dx++) peak = Math.max(peak,contrast(rgb(x+dx,y+dy),backing));
      return peak;
    };
    const source = await sourcePaint(read, 'Lidl authored mask');
    assert.equal(source.delivery.size,'20px 20px');
    assert.deepEqual(source.delivery.box.slice(2),[20,20]);
    assert.equal(source.delivery.ink,'rgb(30, 33, 36)');
    assert.ok(await glyphContrast(source.delivery) >= 7, 'Original SVG renders against the light background');
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url, theme, level);
      const facts = await settled(read, facts => color(facts.delivery.ink)[0] >= 128, `${theme}/${level} inline glyph ink`);
      for (const id of ['delivery','disabled','artwork']) {
        assert.deepEqual({...facts[id],ink:source[id].ink},source[id]);
      }
      assert.ok(color(facts.disabled.ink)[0] < 128 && color(facts.artwork.ink)[0] < 128, 'No glyph brightening on disabled or large masks');
      assert.ok(await glyphContrast(facts.delivery) >= 4.5, 'Rendered SVG glyph contrast');
      results.push({case:'lidl-inline-mask',theme,level,passed:true});
    }
    await browser.rule(url, 'source');
    assert.deepEqual(await sourcePaint(read, 'Lidl restored mask'), source);
  });
  await runCase('lidl-product-controls', async () => {
    const url = server.base + '/fixtures/diagnostics/lidl-product-controls.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('status'))"), 'Lidl product fixtures');
    const read = () => page.evaluate(`(() => {
      const readBox = node => {const {x,y,width,height}=node.getBoundingClientRect();return [x,y,width,height]};
      const frame = document.getElementById('stepper'), style = getComputedStyle(frame);
      const glyphs = Object.fromEntries(['hanger','plus','minus','outside'].map(id=>{
        const node=document.getElementById(id), svg=node.querySelector('svg')||node;
        const button=svg.closest('button');
        return [id,{box:readBox(svg),path:svg.querySelector('path').getAttribute('d'),
          fill:getComputedStyle(svg.querySelector('path')).fill,filter:getComputedStyle(svg).filter,
          disabled:button?.disabled??null,opacity:button?getComputedStyle(button).opacity:null}];
      }));
      return {box:readBox(frame),border:style.borderTopColor,width:style.borderTopWidth,radius:style.borderTopLeftRadius,
        fill:style.backgroundColor,status:getComputedStyle(document.getElementById('status')).borderTopColor,
        focus:getComputedStyle(frame,'::before').borderTopColor,glyphs};
    })()`);
    const captured = async facts => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const at = (x,y) => [...pixels.subarray((y*width+x)*4,(y*width+x)*4+3),1];
      return Object.fromEntries(['hanger','plus','minus'].map(id=>{
        const [x,y,w,h]=facts.glyphs[id].box.map(Math.floor), backing=at(x,y);
        let peak=1;
        for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++)peak=Math.max(peak,contrast(at(x+dx,y+dy),backing));
        return [id,peak];
      }));
    };
    const source = await sourcePaint(read, 'Lidl source controls');
    assert.equal(source.border,'rgb(140, 150, 161)');
    assert.equal(source.glyphs.plus.fill,'rgb(99, 109, 121)');
    assert.deepEqual(source.glyphs.plus.box.slice(2),[22,22]);
    assert.equal(source.glyphs.plus.opacity,'0.5');
    assert.ok((await captured(source)).hanger>=7);
    const frameContrast = facts => contrast(color(facts.border),color(facts.fill));
    for (const theme of ['chromium','soft','contrast']) {
      let off;
      for (const level of ['off','maximum']) {
        await browser.rule(url,theme,level);
        const facts = await settled(read,facts=>facts.glyphs.plus.fill!==source.glyphs.plus.fill &&
          facts.glyphs.minus.fill!==source.glyphs.minus.fill && frameContrast(facts)>=2.45,`${theme}/${level} quantity paint`);
        if (level==='off') off=frameContrast(facts);
        else assert.ok(frameContrast(facts)>off+.25);
        assert.deepEqual(facts.box,source.box);
        assert.equal(facts.width,source.width);
        assert.equal(facts.radius,source.radius);
        assert.equal(facts.focus,source.focus);
        const [red,green,blue]=color(facts.status);
        assert.ok(red>green+60&&red>blue+60,'Colored status border retains its polarity');
        assert.deepEqual(facts.glyphs.outside,source.glyphs.outside);
        for(const id of ['hanger','plus','minus']) {
          const glyph=facts.glyphs[id],original=source.glyphs[id];
          assert.deepEqual({...glyph,fill:original.fill,filter:original.filter},original,id);
        }
        for (const id of ['plus','minus']) {
          const glyph=facts.glyphs[id], backing=color(facts.fill);
          const ink=[...color(glyph.fill).slice(0,3),Number(glyph.opacity)];
          assert.ok(contrast(composite(ink,backing),backing)>=3.4,id+' composited disabled ink');
        }
        // The 22px-wide minus is a single 1.1 CSS-pixel stroke. A fractional
        // line position can split its coverage between two device rows.
        const ratios=await captured(facts);
        assert.ok(ratios.hanger>=4.5 && ratios.plus>=2.6 && ratios.minus>=1.8,JSON.stringify({theme,level,ratios}));
        await page.evaluate("document.getElementById('quantity').disabled=false; document.getElementById('quantity').focus()");
        await until(()=>page.evaluate("getComputedStyle(document.getElementById('stepper'),'::before').borderTopColor==='rgb(0, 80, 170)'"),'authored focus frame');
        await page.evaluate("document.getElementById('quantity').blur(); document.getElementById('quantity').disabled=true");
        results.push({case:'lidl-product-controls',theme,level,passed:true});
      }
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'Lidl restored controls'),source);
  });
  await runCase('docs-copy-menu-sprite', async () => {
    const url = server.base + '/fixtures/diagnostics/docs-copy-menu-sprite.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('copy'))"), 'copy icon fixture');
    const read = () => page.evaluate(`(() => Object.fromEntries(['copy','language','outside'].map(id=>{
      const host=document.querySelector('#'+id+' .docs-icon'), child=host.firstElementChild, css=getComputedStyle(child);
      const {x,y,width,height}=host.getBoundingClientRect();
      return [id,{box:[x,y,width,height],position:getComputedStyle(host).position,filter:getComputedStyle(host).filter,
        opacity:css.opacity,content:css.content,mask:css.maskImage,left:css.left,top:css.top}];
    })))()`);
    const glyphContrast = async entry => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const [x,y,w,h]=entry.box.map(Math.floor);
      const at = (col,row) => [...pixels.subarray((row*width+col)*4,(row*width+col)*4+3),1];
      const backing=at(x-2,y);
      let peak=1;
      for (let dy=0;dy<h;dy++) for(let dx=0;dx<w;dx++) peak=Math.max(peak,contrast(at(x+dx,y+dy),backing));
      return peak;
    };
    const source=await sourcePaint(read,'Docs copy source');
    assert.deepEqual(source.copy.box.slice(2),[21,21]);
    assert.equal(source.copy.left,'-1052px');
    assert.equal(source.language.left,'-3406px');
    assert.equal(source.copy.position,'absolute');
    assert.ok(await glyphContrast(source.copy)>=4.5,'The original crop draws a dark glyph on the light menu');
    for (const theme of ['chromium','soft','contrast']) for(const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts=await settled(read,facts=>['copy','language'].every(id=>facts[id].filter!=='none'),`${theme}/${level} menu glyph crops`);
      assert.deepEqual(facts.outside,source.outside);
      for (const id of ['copy','language']) {
        assert.deepEqual({...facts[id],filter:source[id].filter},source[id]);
        assert.ok(await glyphContrast(facts[id])>=4.5,id+' rendered menu glyph');
        await page.evaluate(`document.getElementById('${id}').focus()`);
        const focused=await settled(read,facts=>facts[id].mask!=='none' && facts[id].filter==='none',id+' authored highlight mask');
        assert.equal(focused[id].left,source[id].left);
        assert.ok(await glyphContrast(focused[id])>=3,id+' highlighted menu glyph');
        await page.evaluate(`document.getElementById('${id}').blur()`);
      }
      assert.equal(await page.evaluate("document.getElementById('language').getAttribute('aria-expanded')"),'false');
      results.push({case:'docs-copy-menu-sprite',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'Docs restored original crop'),source);
  });
  await runCase('mail-row-selection-icons', async () => {
    const url = server.base + '/fixtures/diagnostics/mail-row-selection-icons.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    await until(()=>page.evaluate("document.readyState==='complete' && document.querySelector('#star img')?.naturalWidth===1"),'mail row source');
    const read = () => page.evaluate(`(() => Object.fromEntries(['checkbox','star','image-star','opaque','disabled','selected'].map(id=>{
      const host=document.getElementById(id), node=host.querySelector('.box')||host;
      const style=getComputedStyle(node), pseudo=getComputedStyle(node,'::before'), {x,y,width,height}=node.getBoundingClientRect();
      const paint=host.matches('.image-star')?getComputedStyle(host.firstElementChild):pseudo;
      return [id,{box:[x,y,width,height],border:parseFloat(style.borderTopWidth)>0?style.borderTopColor:null,width:style.borderTopWidth,
        opacity:getComputedStyle(host).opacity,pseudoOpacity:paint.opacity,filter:paint.filter,image:paint.backgroundImage,
        state:host.getAttribute('aria-checked')??host.getAttribute('aria-pressed'),
        source:host.querySelector('img')?.src??null}];
    })))()`);
    const glyphs = async facts => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const at = (col,row) => [...pixels.subarray((row*width+col)*4,(row*width+col)*4+3),1];
      return Object.fromEntries(['checkbox','star','image-star','opaque','selected'].map(id=>{
        const [x,y,w,h]=facts[id].box.map(Math.floor), backing=at(x-2,y);
        let peak=1, warm=0;
        for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++){
          const pixel=at(x+dx,y+dy);
          peak=Math.max(peak,contrast(pixel,backing));
          if(pixel[0]>pixel[2]+30)warm++;
        }
        return [id,{peak,warm}];
      }));
    };
    const source=await sourcePaint(read,'mail checkbox and star');
    const original=await glyphs(source);
    assert.ok(original.checkbox.peak<2 && original.star.peak<2 && original['image-star'].peak<2 &&
      original.opaque.peak>4 && original.selected.warm>20);
    const adapted = facts => facts.checkbox.border!==source.checkbox.border &&
      facts.star.filter!=='none' && facts['image-star'].filter!=='none';
    for (const theme of ['chromium','soft','contrast']) for(const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts=await settled(read,adapted,`${theme}/${level} row selection glyphs`);
      assert.deepEqual(facts.selected,source.selected);
      assert.deepEqual(facts.opaque,source.opaque);
      assert.equal(facts.disabled.box[2],source.disabled.box[2]);
      for (const id of ['checkbox','star','image-star']) {
        assert.deepEqual({...facts[id],border:source[id].border,filter:source[id].filter},source[id],id);
      }
      const pixels=await glyphs(facts);
      assert.ok(pixels.checkbox.peak>=2.7 && pixels.star.peak>=3 && pixels['image-star'].peak>=3 && pixels.selected.warm>20,
        JSON.stringify({theme,level,pixels,checkbox:facts.checkbox}));
      const toggle = "['checkbox','star','image-star'].forEach(id=>document.getElementById(id).click())";
      await page.evaluate(toggle);
      const selected=await settled(read,facts=>facts.checkbox.state==='true' &&
        ['star','image-star'].every(id=>facts[id].state==='true' && facts[id].filter==='none'),'checked and starred state');
      const marked=await glyphs(selected);
      assert.ok(marked.star.warm>20 && marked['image-star'].warm>20);
      await page.evaluate(toggle);
      await settled(read,adapted,'restored neutral row controls');
      results.push({case:'mail-row-selection-icons',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'restored authored row selection'),source);
  });
  await runCase('mail-navigation-icons', async () => {
    const url = server.base + '/fixtures/diagnostics/mail-navigation-icons.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.getElementById('older')?.firstElementChild.nextElementSibling.naturalWidth===1"),'mail navigation images');
    const rowActions = ['archive','delete','unread','snooze'];
    const positive = ['newer','older','overflow','select',...rowActions];
    const read = () => page.evaluate(`(() => Object.fromEntries(${JSON.stringify([...positive,'opaque','decorative','disabled-action'])}.map(id=>{
      const control = document.getElementById(id), image=control.matches('li') ? control : control.querySelector('img,.overflow-glyph');
      const s=getComputedStyle(image);
      const {x,y,width,height}=image.getBoundingClientRect();
      return [id,{box:[x,y,width,height],opacity:s.opacity,filter:s.filter,image:s.backgroundImage,
        position:s.backgroundPosition,size:s.backgroundSize,disabled:control.getAttribute('aria-disabled')}];
    })))()`);
    const pixels = async facts => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const at = (col,row) => [...pixels.subarray((row*width+col)*4,(row*width+col)*4+3),1];
      return positive.map(id=>{
        const [x,y,w,h]=facts[id].box.map(Math.floor), backing=at(x+w-1,y);
        let peak=1;
        for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++)peak=Math.max(peak,contrast(at(x+dx,y+dy),backing));
        return peak;
      });
    };
    const revealRow = async () => {
      const [x,y] = await page.evaluate("(() => { const r=document.getElementById('mail-row').getBoundingClientRect(); return [r.x+15,r.y+15]; })()");
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
      await until(async ()=>(await read()).archive.box[2]===20,'hover reveals mail row glyphs');
    };
    await revealRow();
    const original = await sourcePaint(read,'original pager sprites');
    assert.ok(original.newer.image.includes('mail-chevron-left.png'));
    assert.ok(original.older.image.includes('mail-chevron-right.png'));
    assert.equal(original.newer.opacity,'0.43');
    assert.deepEqual(original.newer.box.slice(2),[20,20]);
    assert.ok(original.overflow.image.includes('mail-overflow.png'));
    assert.deepEqual(original.overflow.box.slice(2),[20,20]);
    assert.ok(original.select.image.includes('mail-arrow_drop_down.png'));
    for (const id of rowActions) assert.deepEqual(original[id].box.slice(2),[20,20]);
    assert.ok((await pixels(original)).every(ratio=>ratio<1.6));
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:900,y:0});
      await browser.rule(url,theme,level);
      await revealRow();
      const adapted = f=>positive.every(id=>f[id].filter!=='none');
      const facts=await settled(read,adapted,`${theme}/${level} pager and toolbar glyphs`);
      for (const id of positive) assert.deepEqual({...facts[id],filter:'none',opacity:original[id].opacity},original[id]);
      for (const id of ['opaque','decorative','disabled-action']) assert.deepEqual(facts[id],original[id]);
      assert.ok(Number(facts.newer.opacity) >= 0.43 && Number(facts.older.opacity) > Number(facts.newer.opacity));
      const [disabled,enabled,...otherIcons]=await pixels(facts);
      assert.ok(disabled>=2.4 && enabled>=2.8 && enabled>disabled,JSON.stringify({theme,level,disabled,enabled}));
      assert.ok(otherIcons.every(ratio=>ratio>=3),JSON.stringify({theme,level,otherIcons}));
      await page.evaluate("document.getElementById('mail-row').focus()");
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:900,y:0});
      const focusedRow = await settled(read,adapted,'keyboard-focused row actions');
      assert.ok((await pixels(focusedRow)).slice(-rowActions.length).every(ratio=>ratio>=3));
      const [x,y]=facts.overflow.box;
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+10,y:y+10});
      await page.evaluate("document.getElementById('overflow').focus()");
      assert.ok((await pixels(await settled(read,f=>f.overflow.filter!=='none','hovered and focused overflow')))[2]>=3);
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:900,y:0});
      await page.evaluate('document.activeElement.blur()');
      results.push({case:'mail-navigation-icons',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    await revealRow();
    assert.deepEqual(await sourcePaint(read,'restored pager icons'),original);
  });

  await runCase('mail-scroll-toolbar', async () => {
    const url = server.base + '/fixtures/diagnostics/mail-scroll-toolbar.html';
    await page.send('Emulation.setDeviceMetricsOverride',{width:1720,height:600,deviceScaleFactor:1,mobile:false});
    try {
      await browser.rule(url,'source');
      await page.send('Page.navigate',{url});
      await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes' && location.pathname.endsWith('/mail-scroll-toolbar.html')"),
        'mail scroll toolbar fixture');
      const read = () => page.evaluate(`(() => {
        const toolbar = document.getElementById('toolbar');
        const layer = getComputedStyle(toolbar,'::after');
        return {scrolled:toolbar.classList.contains('scrolled'), hostWidth:toolbar.clientWidth,
          hostHeight:toolbar.clientHeight, layerWidth:layer.width, layerHeight:layer.height,
          position:layer.position, zIndex:layer.zIndex, opacity:layer.opacity, fill:layer.backgroundColor,
          control:getComputedStyle(document.getElementById('comparison'),'::after').backgroundColor};
      })()`);
      const scroll = async top => {
        await page.evaluate(`document.querySelector('main').scrollTop = ${top}`);
        await until(async ()=>(await read()).scrolled===Boolean(top),'toolbar scroll state');
      };
      const pixel = async () => {
        const {data} = await page.send('Page.captureScreenshot',{format:'png'});
        const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
        const offset = (24*width+400)*4;
        return [...pixels.subarray(offset,offset+3)];
      };
      await scroll(120);
      const source = await sourcePaint(read,'original scrolled toolbar');
      const white = 'rgba(255, 255, 255, 0.8)';
      assert.deepEqual(source,{scrolled:true,hostWidth:1688,hostHeight:48,layerWidth:'1720px',
        layerHeight:'48px',position:'absolute',zIndex:'-1',opacity:'1',fill:white,control:white});
      const originalPixel = await pixel();
      assert.ok(originalPixel.every(channel=>channel>=210),JSON.stringify(originalPixel));
      for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
        await scroll(0);
        await browser.rule(url,theme,level);
        await scroll(120);
        const scrolled = await settled(read,f=>f.scrolled && f.fill!==white,`${theme}/${level} scrolled toolbar backing`);
        assert.deepEqual({...scrolled,fill:white},source);
        const ink = color(scrolled.fill);
        assert.equal(ink[3],.8);
        assert.ok(ink.slice(0,3).every(channel=>channel<100));
        const themedPixel = await pixel();
        assert.ok(themedPixel.every(channel=>channel<100),JSON.stringify(themedPixel));
        await scroll(0);
        await settled(read,f=>!f.scrolled && f.fill==='rgba(0, 0, 0, 0)','clear toolbar backing at rest');
        await scroll(120);
        assert.deepEqual(await settled(read,f=>f.fill===scrolled.fill,'repeated toolbar scroll'),scrolled);
        results.push({case:'mail-scroll-toolbar',theme,level,originalPixel,themedPixel,passed:true});
      }
      await browser.rule(url,'source');
      assert.deepEqual(await sourcePaint(read,'restored toolbar backing'),source);
    } finally {
      await page.send('Emulation.setDeviceMetricsOverride',{width:1000,height:1000,deviceScaleFactor:1,mobile:false});
    }
  });

  await runCase('mail-mark-all-read-icon', async () => {
    const url = server.base + '/fixtures/diagnostics/mail-mark-all-read-icon.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', {url});
    const ids = ['envelope', 'disabled', 'decoration'];
    const read = () => page.evaluate(`(() => Object.fromEntries(${JSON.stringify(ids)}.map(id=>{
      const element = document.getElementById(id);
      const style = getComputedStyle(element);
      const {x,y,width,height} = element.getBoundingClientRect();
      return [id,{box:[x,y,width,height],filter:style.filter,opacity:style.opacity,
        image:style.backgroundImage,size:style.backgroundSize,position:style.backgroundPosition,
        repeat:style.backgroundRepeat,backing:style.backgroundColor}];
    })))()`);
    const setOpen = async open => {
      await page.evaluate(`document.querySelector('details').open = ${open}`);
      await until(async ()=>(await read()).envelope.box[2]===(open?20:0), 'overflow menu opening state');
    };
    const pixelContrast = async facts => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const at = (col,row) => [...pixels.subarray((row*width+col)*4,(row*width+col)*4+3),1];
      return ids.map(id=>{
        const [x,y,w,h] = facts[id].box.map(Math.floor);
        const backing = at(x,y);
        let peak = 1;
        for (let dy=0;dy<h;dy++) for (let dx=0;dx<w;dx++) peak = Math.max(peak,contrast(at(x+dx,y+dy),backing));
        return peak;
      });
    };
    await setOpen(true);
    await page.evaluate(`(async () => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.src = getComputedStyle(document.getElementById('envelope')).backgroundImage.slice(5,-2);
      await image.decode();
      if (image.naturalWidth!==20 || image.naturalHeight!==20) throw Error('Wrong source envelope dimensions');
    })()`);
    const original = await sourcePaint(read,'original menu backgrounds');
    assert.deepEqual(original.envelope.box.slice(2),[20,20]);
    assert.equal(original.envelope.size,'20px auto');
    assert.equal(original.envelope.position,'50% 50%');
    assert.equal(original.envelope.repeat,'no-repeat');
    assert.equal(original.envelope.opacity,'1');
    assert.equal(original.envelope.backing,'rgba(0, 0, 0, 0)');
    assert.ok(original.envelope.image.includes('mail-drafts.png'));
    const sourceRatios = await pixelContrast(original);
    assert.ok(sourceRatios.every(ratio=>ratio>1.3 && ratio<2.5),JSON.stringify(sourceRatios));
    const adapted = facts => facts.envelope.filter!=='none';
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await setOpen(false);
      await browser.rule(url,theme,level);
      await setOpen(true);
      const facts = await settled(read,adapted,`${theme}/${level} enabled menu envelope`);
      assert.deepEqual({...facts.envelope,filter:'none'},original.envelope);
      for (const id of ['disabled','decoration']) assert.deepEqual(facts[id],original[id]);
      const [enabled, disabled, decoration] = await pixelContrast(facts);
      assert.ok(enabled>=4.5 && disabled<2.5 && decoration<2.5,JSON.stringify({theme,level,enabled,disabled,decoration}));
      const [x,y] = facts.envelope.box;
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+10,y:y+10});
      await page.evaluate("document.getElementById('envelope').closest('[role=menuitem]').focus()");
      assert.deepEqual(await settled(read,adapted,'hovered and focused envelope'),facts);
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:900,y:0});
      await page.evaluate('document.activeElement.blur()');
      results.push({case:'mail-mark-all-read-icon',theme,level,enabled,disabled,decoration,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'restored menu backgrounds'),original);
  });
  await runCase('mail-footer-contrast', async () => {
    const url = server.base + '/fixtures/diagnostics/mail-footer-contrast.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('footer'))"),'footer fixture');
    const read = () => page.evaluate(`(() => {
      const readNode = id => {
        const node=document.getElementById(id), style=getComputedStyle(node), box=node.getBoundingClientRect();
        return {box:[box.x,box.y,box.width,box.height],ink:style.webkitTextFillColor,
          fill:style.backgroundColor,image:style.backgroundImage};
      };
      return Object.fromEntries(['veil','footer','storage','terms','activity','details','photo-label','opaque-label'].map(id=>[id,readNode(id)]));
    })()`);
    const text = ['storage','terms','activity','details'];
    const original = await sourcePaint(read,'original footer');
    assert.ok(original.footer.image.includes('/cors/diagnostics/site-assets/mail-footer-blank.png'));
    assert.equal(original.veil.fill,'rgba(255, 255, 255, 0.8)');
    assert.ok(text.every(id=>original[id].ink==='rgb(95, 99, 104)'));
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts = await settled(read,f=>{
        const layer = color(f.veil.fill);
        const brightest = composite(layer,[255,255,255,1]);
        return contrast([255,255,255,1],brightest)>=4.5 &&
          text.every(id => contrast(color(f[id].ink),brightest)>=4.5);
      },`${theme}/${level} footer above wallpaper`);
      assert.equal(facts.footer.image,original.footer.image);
      for (const id of text) assert.deepEqual(facts[id].box,original[id].box);
      if (theme==='chromium') {
        assert.equal(facts.veil.fill,'rgba(18, 18, 18, 0.8)');
        assert.equal(facts['photo-label'].ink,original['photo-label'].ink,'Unverified image retains its own ink');
      }
      results.push({case:'mail-footer-contrast',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'restored footer'),original);
    const blocked = url + '?blocked';
    await browser.rule(blocked,'chromium');
    await page.send('Page.navigate',{url:blocked});
    await until(()=>page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('footer'))"),'footer without CORS');
    await settled(read,f=>{
      if (!f.footer.image.includes('/fixtures/diagnostics/site-assets/mail-footer-blank.png') ||
          f.veil.fill!=='rgba(18, 18, 18, 0.8)') return false;
      const brightest=composite(color(f.veil.fill),[255,255,255,1]);
      return ['storage','activity','details'].every(id=>contrast(color(f[id].ink),brightest)>=4.5);
    },'footer text outside the image can be repaired even when pixels are unavailable');
  });
  await runCase('android-header-contrast', async () => {
    const url = server.base + '/fixtures/diagnostics/android-header-contrast.html';
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    try {
      await browser.rule(url, 'source');
      await page.send('Page.navigate', { url });
      await until(() => page.evaluate("document.documentElement?.dataset.fixtureReady === 'yes'"), 'Android wordmarks and Material Icons loaded');
      const read = () => page.evaluate(`(() => {
        const readElement = id => {
          const node = document.getElementById(id);
          const style = getComputedStyle(node), before = getComputedStyle(node, '::before');
          const { x, y, width, height } = node.getBoundingClientRect();
          return { box: [x,y,width,height], content: style.content, src: node.currentSrc, bg: style.backgroundColor,
            glyph: before.webkitTextFillColor, ligature: before.content, outline: style.outlineStyle,
            expanded: node.getAttribute('aria-expanded') };
        };
        return Object.fromEntries(['android-header','android-wordmark','android-menu-button','android-disabled-button',
          'android-content-picture'].map(id => [id.replace('android-',''), readElement(id)]));
      })()`);
      const source = await read();
      const authoredBox = element => String(element.box.slice(2));
      if (!source.wordmark.src.endsWith('android-developers-light.png') || authoredBox(source.wordmark) !== '137,32' ||
          authoredBox(source['menu-button']) !== '54,48' || source['menu-button'].glyph !== 'rgb(95, 99, 104)' ||
          source['menu-button'].ligature !== '"arrow_drop_down"') throw Error('Android source fixture geometry or paint changed');
      const readable = facts => contrast(color(facts['menu-button'].glyph), color(facts.header.bg)) >= 4.5;
      for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
        await browser.rule(url, theme, level);
        const facts = await settled(read, f => readable(f) && f.wordmark.content.includes('android-developers-dark.png'),
          theme + ' ' + level + ' Android header').catch(async error => { throw Error(error.message + ' ' + JSON.stringify(await read())); });
        const [x,y,w,h] = facts.wordmark.box;
        const {data} = await page.send('Page.captureScreenshot', { format: 'png' });
        const screenshot = decodeScreenshotPng(Buffer.from(data, 'base64'));
        const pixel = (col,row) => screenshot.pixels.subarray((row * screenshot.width + col) * 4, (row * screenshot.width + col) * 4 + 3);
        let green = 0, bright = 0;
        for (let row = Math.ceil(y); row < Math.floor(y+h); row++) for (let col = Math.ceil(x); col < Math.floor(x+w); col++) {
          const [r,g,b] = pixel(col,row);
          if (col < x + 40 && g > r + 25 && g > b + 15) green++;
          if (col > x + 44 && Math.min(r,g,b) > 175) bright++;
        }
        if (green < 20 || bright < 20 || facts.wordmark.src !== source.wordmark.src ||
            authoredBox(facts.wordmark) !== authoredBox(source.wordmark) ||
            authoredBox(facts['menu-button']) !== authoredBox(source['menu-button']) ||
            facts['menu-button'].ligature !== source['menu-button'].ligature ||
            facts['disabled-button'].glyph !== source['disabled-button'].glyph ||
            facts['content-picture'].content !== source['content-picture'].content) {
          throw Error('Android wordmark pixels or menu preservation changed: ' + JSON.stringify({ green, bright, facts }));
        }
        await page.evaluate("document.querySelector('#android-menu-button').focus()");
        await settled(read, f => readable(f) && f['menu-button'].outline === 'solid', 'focused Android menu icon');
        const [mx,my,mw,mh] = facts['menu-button'].box;
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx+mw/2, y: my+mh/2 });
        await page.evaluate("document.querySelector('#android-menu-button').click()");
        await settled(read, f => readable(f) && f['menu-button'].expanded === 'true', 'expanded hovered Android menu icon');
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await page.evaluate("document.querySelector('#android-menu-button').click(); document.querySelector('#android-menu-button').blur()");
        results.push({case:'android-header-contrast',theme,level,passed:true});
      }
      await browser.rule(url, 'source');
      await settled(read, f => f.wordmark.content === source.wordmark.content &&
        f['menu-button'].glyph === source['menu-button'].glyph, 'Android source restored');
    } finally {
      await page.send('Emulation.setEmulatedMedia', { features: [] });
    }
  });
  await runCase('fixed-artwork-hero', async () => {
    const url=server.base+'/fixtures/diagnostics/fixed-artwork-hero.html';
    await browser.rule(url,'source'); await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'hero artwork loaded');
    const read=()=>page.evaluate(`Object.fromEntries(['art','poster','heading','rail-icon','rail-stroke','chip','chip-icon','colored-chip','blocked-chip',
      'sidebar-button','mark-clip','sidebar-mark','colored-mark'].map(id=>{
      const e=document.getElementById(id),s=getComputedStyle(e),r=e.getBoundingClientRect();
      return [id,{box:[r.x,r.y,r.width,r.height],filter:s.filter,image:s.backgroundImage, ink:s.stroke,
        color:s.color,bg:s.backgroundColor,src:e.currentSrc,natural:e.naturalWidth,opacity:s.opacity}];
    }))`);
    const capture=async()=>decodeScreenshotPng(Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    const pixel=(image,x,y)=>{
      const offset=(y*image.width+x)*4;
      return [...image.pixels.subarray(offset,offset+3),1];
    };
    const source=await read(), pixels=await capture();
    for(const theme of ['soft','contrast','chromium']) for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);
      const hasOverlay=f=>f.art.image.startsWith('linear-gradient(') && f.art.image.endsWith(source.art.image);
      const facts=await settled(read,f=>hasOverlay(f) && f['rail-stroke'].ink!==source['rail-stroke'].ink &&
        f['chip-icon'].filter!=='none' && f['sidebar-mark'].filter!=='none',
        theme+' '+level+' isolated artwork and rail paint');
      const image=await capture(), [x,y,w,h]=facts['rail-icon'].box;
      const backdrop=pixel(image,Math.round(x)-2,Math.round(y+h/2));
      let ratio=0;
      for(let row=Math.ceil(y);row<Math.floor(y+h);row++){
        for(let col=Math.ceil(x);col<Math.floor(x+w);col++)ratio=Math.max(ratio,contrast(pixel(image,col,row),backdrop));
      }
      const [px,py]=facts.poster.box, [sx,sy]=source.poster.box;
      const posterPixel=pixel(image,Math.round(px)+40,Math.round(py)+40);
      const sourcePosterPixel=pixel(pixels,Math.round(sx)+40,Math.round(sy)+40);
      const mark=facts['sidebar-mark'], clip=facts['mark-clip'], [mx,my,mw,mh]=clip.box;
      const markBacking=pixel(image,Math.floor(mx)-2,Math.round(my+mh/2));
      let markRatio=0;
      for(let row=Math.ceil(my);row<Math.floor(my+mh);row++){
        for(let col=Math.ceil(mx);col<Math.floor(mx+mw);col++)markRatio=Math.max(markRatio,contrast(pixel(image,col,row),markBacking));
      }
      if(markRatio<4.2 || mark.src!==source['sidebar-mark'].src || mark.natural!==1080 ||
          String(mark.box.slice(2))!==String(source['sidebar-mark'].box.slice(2)) ||
          String(clip.box.slice(2))!==String(source['mark-clip'].box.slice(2)) ||
          facts['colored-mark'].filter!==source['colored-mark'].filter)
        throw Error('Clipped sidebar mark contrast or preservation changed: '+JSON.stringify({markRatio,mark,clip}));
      const icon=facts['chip-icon'], [ix,iy,iw,ih]=icon.box;
      let chipContrast=0;
      for(let row=Math.ceil(iy);row<Math.floor(iy+ih);row++){
        for(let col=Math.ceil(ix);col<Math.floor(ix+iw);col++) {
          chipContrast=Math.max(chipContrast,contrast(pixel(image,col,row),color(facts.chip.bg)));
        }
      }
      if(chipContrast<4.5 || icon.natural!==256 || icon.bg!==source['chip-icon'].bg ||
          icon.src!==source['chip-icon'].src || String(icon.box.slice(2))!=='16,16' ||
          facts['colored-chip'].filter!==source['colored-chip'].filter || facts['blocked-chip'].filter!==source['blocked-chip'].filter){
        throw Error('Verified chip contrast or preservation changed: '+JSON.stringify({chipContrast,icon,facts}));
      }
      if(ratio<4.5 || Math.max(...backdrop.slice(0,3))>116 || facts.poster.filter!=='none' ||
          posterPixel.some((channel,index)=>Math.abs(channel-sourcePosterPixel[index])>2) ||
          facts.poster.src!==source.poster.src || facts.art.filter!==source.art.filter ||
          String(facts.poster.box.slice(2))!==String(source.poster.box.slice(2)) ||
          facts.art.box[0]!==0 || facts.art.box[1]!==0 || facts.art.box[3]!==source.art.box[3] ||
          facts.art.box[2]<image.width*.95)
        throw Error('Fixed hero artwork or foreground pixel contrast changed: '+
          JSON.stringify({ratio,backdrop,posterPixel,sourcePosterPixel,source,facts}));
      results.push({case:'fixed-artwork-hero',theme,level,passed:true});
    }
    const [bx,by,bw,bh]=(await read())['sidebar-button'].box;
    await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:bx+bw/2,y:by+bh/2});
    await settled(read,f=>f['sidebar-button'].opacity==='0.8' && f['sidebar-mark'].filter!=='none','clipped mark hover fade');
    await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
    await page.evaluate(`(async()=>{
      const icon=document.querySelector('#chip-icon');
      icon.src=document.querySelector('#blocked-chip').currentSrc;
      await icon.decode();
      return true;
    })()`);
    await settled(read,f=>f['chip-icon'].src===source['blocked-chip'].src && f['chip-icon'].filter==='none',
      'chip replacement with unavailable proof preserves source ink');
    await page.evaluate(`(async()=>{
      const icon=document.querySelector('#chip-icon');
      icon.src=${JSON.stringify(source['chip-icon'].src)};
      await icon.decode();
      return true;
    })()`);
    await settled(read,f=>f['chip-icon'].src===source['chip-icon'].src && f['chip-icon'].filter!=='none',
      'verified chip replacement recolors after loading');
    await browser.rule(url,'source');
    await settled(read,f=>f.art.image===source.art.image && f['rail-stroke'].ink===source['rail-stroke'].ink &&
      f['chip-icon'].filter===source['chip-icon'].filter && f['sidebar-mark'].filter===source['sidebar-mark'].filter,
      'artwork and rail source restored');
  });
  await runCase('side-illustration', async () => {
    const id = 'side-illustration';
    const url = server.base + '/fixtures/diagnostics/side-illustration.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"), 'side artwork loaded');
    const read = () => page.evaluate(`(() => {
      const facts = id => {
        const host = document.getElementById(id), layer = getComputedStyle(host, '::after');
        const column = host.querySelector('.column').getBoundingClientRect(), box = host.getBoundingClientRect();
        return { filter: layer.filter, image: layer.backgroundImage, size: layer.backgroundSize,
          geometry: [layer.left, layer.width, layer.height, column.right, box.top],
          x: Math.round(box.left + parseFloat(layer.left) + 222), y: Math.round(box.top + 80) };
      };
      return { side: facts('side'), overlap: facts('overlap'),
        canvas: getComputedStyle(document.body).backgroundColor };
    })()`);
    const capturePixels = async facts => {
      const png = await page.send('Page.captureScreenshot', { format: 'png' });
      const image = decodeScreenshotPng(Buffer.from(png.data, 'base64'));
      return ['side', 'overlap'].map(key => {
        const { x, y } = facts[key], offset = (y * image.width + x) * 4;
        return [...image.pixels.subarray(offset, offset + 3)];
      });
    };
    const source = await sourcePaint(read, id), originalPixels = await capturePixels(source);
    if (originalPixels.some(rgb => rgb[1] < 180 || rgb[2] > 150) ||
        source.side.geometry[3] >= parseFloat(source.side.geometry[0]) ||
        source.overlap.geometry[3] <= parseFloat(source.overlap.geometry[0])) {
      throw Error('Original illustration sample or separation control is missing: ' + JSON.stringify({ source, originalPixels }));
    }
    for (const theme of ['chromium', 'soft', 'contrast']) for (const level of ['off', 'maximum']) {
      await browser.rule(url, theme, level);
      const painted = await settled(read, f => color(f.canvas)?.[0] < 128 &&
        f.overlap.filter === 'brightness(0.18)', theme + ' side artwork and overlapping text');
      const [side, overlap] = await capturePixels(painted);
      if (painted.side.filter !== 'none' || side.some((channel, index) => Math.abs(channel - originalPixels[0][index]) > 2) ||
          overlap[1] >= originalPixels[1][1] / 3) {
        throw Error('Illustration or overlapping backdrop changed unexpectedly: ' +
          JSON.stringify({ theme, level, originalPixels, side, overlap, painted }));
      }
      for (const key of ['side', 'overlap']) {
        for (const property of ['image', 'size', 'geometry']) {
          if (JSON.stringify(painted[key][property]) !== JSON.stringify(source[key][property]))
            throw Error('Side artwork source or geometry changed: ' + key + '/' + property);
        }
      }
      results.push({ case: 'side-illustration', theme, level, passed: true });
    }
    await browser.rule(url, 'chromium', 'off');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1000, deviceScaleFactor: 1, mobile: false });
    try {
      await settled(read, f => f.side.filter === 'brightness(0.18)' &&
        f.side.geometry[3] > parseFloat(f.side.geometry[0]), 'side artwork becomes a backdrop on resize');
    } finally {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
    }
    await settled(read, f => f.side.filter === 'none' &&
      f.side.geometry[3] < parseFloat(f.side.geometry[0]), 'side artwork preserved after widening');
    await browser.rule(url, 'source');
    await settled(read, f => f.canvas === source.canvas && f.overlap.filter === 'none', 'side artwork source restored');
  });
  await runCase('primeit-job-card', async () => {
    const url = server.base + '/fixtures/diagnostics/primeit-job-card.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"), 'job card source');
    const read = () => page.evaluate(`(() => {
      const style = id => getComputedStyle(document.getElementById(id)), card = style('job'),
        head = style('job-header'), rect = document.getElementById('job-header').getBoundingClientRect();
      return { card: card.backgroundColor, head: head.backgroundColor, title: style('job-title').color,
        inks: ['marker','info','arrow'].map(id=>style(id).fill),
        control: style('control-icon').fill, badge: style('job-badge').backgroundColor,
        box: [rect.x,rect.y,rect.width,rect.height] };
    })()`);
    const move = (x, y) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    const source = await sourcePaint(read, 'job card');
    const [x,y,w,h] = source.box;
    const hover = () => move(x+w/2,y+h/2);
    const leave = () => move(1,1);
    if (source.card !== 'rgb(255, 255, 255)' || source.head !== 'rgba(0, 0, 0, 0)' ||
        source.inks.some(ink => ink !== 'rgb(60, 69, 60)')) throw Error('Job card source ink changed');
    await hover();
    await settled(read, f => f.head === 'rgb(253, 253, 253)' && f.inks[2] === 'rgb(84, 229, 13)', 'authored card hover');
    await leave();
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url, theme, level);
      const maxSurfaceRed = theme === 'chromium' ? 50 : 80;
      const readable = (f, backing) => f.inks.every(ink=>contrast(color(ink),color(backing)) >= 4.5) &&
        contrast(color(f.title),color(backing)) >= 4.5 && f.control === source.control;
      const rest = await settled(read, f => color(f.card)?.[0]<maxSurfaceRed && f.head===source.head && readable(f,f.card), 'job card rest '+theme+' '+level)
        .catch(async error => { throw Error(error.message + ': ' + JSON.stringify(await read())); });
      for (let cycle=0; cycle<2; cycle++) {
        await hover();
        const f = await settled(read, f => color(f.head)?.[3]===1 && color(f.head)[0]<maxSurfaceRed &&
          contrast(color(f.head),color(theme === 'chromium' ? f.card : rest.card))>=1.10 &&
          readable(f,f.head), 'job card hover '+theme+' '+level)
          .catch(async error => { throw Error(error.message + ': ' + JSON.stringify(await read())); });
        const [r,g,b] = color(f.inks[2]);
        const accentGap = theme === 'chromium' ? 60 : 30;
        if (g < 180 || g <= r+accentGap || g <= b+accentGap || f.badge !== source.badge ||
            String(f.box.slice(2)) !== String(source.box.slice(2))) {
          throw Error('Job card hover accent or geometry changed: '+JSON.stringify({theme,level,hover:f,source:source.box}));
        }
        await leave();
        await settled(read, f => f.head===source.head && readable(f,f.card), 'job card leaves hover '+level);
      }
      results.push({case:'primeit-job-card',theme,level,passed:true});
    }
    await browser.rule(url, 'source');
    await settled(read, f => f.card === source.card && String(f.inks) === String(source.inks), 'restored job card');
  });
  await runCase('primeit-intranet-canvas', async () => {
    const base = server.base + '/fixtures/diagnostics/primeit-intranet-canvas.html';
    const green = 'rgb(98, 232, 30)', toned = 'rgb(47, 82, 30)', clear = 'rgba(0, 0, 0, 0)';
    const themes = ['chromium', 'soft', 'contrast'];
    const levels = ['off', 'maximum'];
    const read = () => page.evaluate(`(() => {
      const style = id => getComputedStyle(document.getElementById(id));
      const root = getComputedStyle(document.documentElement), body = getComputedStyle(document.body);
      const scrim = style('scrim'), bounds = document.body.getBoundingClientRect();
      const box = id => { const {x,y,width,height}=document.getElementById(id).getBoundingClientRect(); return [x,y,width,height]; };
      return { root: root.backgroundColor, body: body.backgroundColor, width: bounds.width / innerWidth,
        height: bounds.height / innerHeight, button: style('submit').backgroundColor,
        accent: style('accent').backgroundColor, scrim: [scrim.backgroundColor, scrim.backgroundImage, scrim.opacity],
        panelImage: style('panel').backgroundImage, panelFill: style('panel').backgroundColor, panelBox: box('panel'),
        inks: ['heading','recovery'].map(id=>style(id).webkitTextFillColor),
        referenceImage: style('reference').backgroundImage, referenceBox: box('reference') };
    })()`);
    const checkPixels = async (facts, canvas = [], scrim = [170,170,170]) => {
      const {data} = await page.send('Page.captureScreenshot', {format:'png'});
      const {pixels,width,height} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const check = (x, y, expected, id) => {
        const offset = (Math.floor(y)*width+Math.floor(x))*4;
        const actual = [...pixels.subarray(offset,offset+3)];
        assertEvidence(actual.every((channel,i)=>Math.abs(channel-expected[i])<=2),
          id, { x, y, rgb:expected }, { x, y, rgb:actual });
      };
      const [[x,y],[rx,ry]] = [facts.panelBox,facts.referenceBox];
      check(x+8,y+10,color(facts.panelFill).slice(0,3),'login-dialog-fill-pixel');
      check(rx+8,ry+44,[243,210,169],'login-dialog-preserved-stripe-pixel');
      if (canvas.length) {
        const [inside, outside] = canvas.map(fill =>
          color(fill).slice(0,3).map((channel,j)=>Math.round(.7*channel+.3*scrim[j])));
        for (const fraction of [.26,.5,.75,.95]) {
          check(width * .04, height * fraction, fraction < facts.height ? inside : outside, 'login-canvas-composited-pixel');
          check(width * .97, height * fraction, outside, 'login-canvas-composited-pixel');
        }
      }
    };
    for (const variant of ['body','root','separate']) {
      const url = base + '?canvas=' + variant;
      const inRoot = variant === 'root', separate = variant === 'separate';
      await browser.rule(url,'source');
      await page.send('Page.navigate',{url});
      await until(() => page.evaluate(`document.readyState==='complete'&&document.documentElement.dataset.canvas==='${variant}'`), 'login canvas '+variant);
      const source = await sourcePaint(read, 'login canvas '+variant);
      const preserved = facts => facts.width===source.width && facts.height===source.height &&
        String(facts.panelBox)===String(source.panelBox) && facts.referenceImage===source.referenceImage;
      const unchanged = facts => preserved(facts) && facts.accent===green && facts.button==='rgb(71, 167, 22)' &&
        String(facts.scrim)===String(source.scrim);
      if (source.root!==(inRoot?green:separate?'rgb(32, 32, 32)':clear) ||
          source.body!==(inRoot?clear:green) || source.width!==.9 || source.height!==.9 ||
          source.scrim[0]!=='rgb(170, 170, 170)' || source.scrim[2]!=='0.3' ||
          !source.scrim[1].includes('primeit-intranet-overlay.png') ||
          !source.panelImage.includes('primeit-intranet-dialog.png') || source.panelFill!=='rgb(255, 255, 255)' ||
          !source.referenceImage.includes('login-striped-dialog-control.png') || !unchanged(source)) {
        throw Error('Login canvas source or overlay changed: '+JSON.stringify(source));
      }
      await checkPixels(source,[green,separate?source.root:green]);
      for (const theme of themes) {
        for (const level of levels) {
          await browser.rule(url,theme,level);
          const facts = await settled(read, f => preserved(f) && f.panelImage==='none' && color(f.panelFill)?.[0]<60 &&
            f.inks.every(ink=>contrast(color(ink),color(f.panelFill))>=4.5) &&
            (theme==='chromium' ? unchanged(f) && (inRoot ? f.root===toned && f.body===clear :
              separate ? f.body===green && color(f.root)?.[0]<50 : f.body===toned) :
              f.scrim[1]==='none' && f.scrim[2]==='0.3' && (variant==='body' ? f.root===clear : f.root!==clear)),
          'adapted login dialog '+variant+' '+theme+' '+level).catch(async error => {
            throw new Error(error.message + ': ' + JSON.stringify(await read()), {cause:error});
          });
          if (theme==='chromium') await checkPixels(facts,[separate?green:toned,separate?facts.root:toned]);
          else await checkPixels(facts,[facts.body,variant==='body'?facts.body:facts.root],color(facts.scrim[0]));
        }
      }
      await browser.rule(url,'source');
      const restored = await sourcePaint(read, 'restored login canvas '+variant);
      if (JSON.stringify(restored)!==JSON.stringify(source)) throw Error('Login canvas source did not restore');
      await checkPixels(restored,[green,separate?source.root:green]);
    }
    const distinct = base + '?overlay=distinct';
    await browser.rule(distinct,'source');
    await page.send('Page.navigate',{url:distinct});
    await until(() => page.evaluate("document.readyState==='complete'&&document.documentElement.dataset.overlay==='distinct'"), 'nonredundant overlay');
    const sourceOverlay = await sourcePaint(read, 'nonredundant overlay source');
    for (const theme of ['soft','contrast']) {
      await browser.rule(distinct,theme);
      const facts = await settled(read, f => f.root===clear && f.panelImage==='none', 'nonredundant overlay '+theme);
      assert.equal(facts.scrim[1],sourceOverlay.scrim[1],'Overlay image with a distinct fill must stay');
      assert.equal(facts.scrim[2],sourceOverlay.scrim[2]);
    }
    for (const theme of themes) for (const level of levels) results.push({case:'primeit-intranet-canvas',theme,level,passed:true});
  });
  await runCase('booth-repeating-banner', async () => {
    const url = server.base + '/fixtures/diagnostics/booth-repeating-banner.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate',{url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('banner'))"), 'repeating banner fixture');
    const read = () => page.evaluate(`(() => {
      const readNode = id => {
        const node = document.getElementById(id);
        const s = getComputedStyle(node), r = node.getBoundingClientRect();
        return { box:[r.x,r.y,r.width,r.height], image:s.backgroundImage, fill:s.backgroundColor,
          blend:s.backgroundBlendMode, repeat:s.backgroundRepeat, size:s.backgroundSize, ink:s.color };
      };
      return Object.fromEntries(['banner','board','action','single','compact'].map(id=>[id,readNode(id)]));
    })()`);
    const capture = async facts => {
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const pattern = ({box:[x,y]}) => Array.from({length:22}, (_,i) => {
        const index = (Math.floor(y+23)*width+Math.floor(x+14)+i)*4;
        return [...pixels.subarray(index,index+3)];
      });
      return Object.fromEntries(['banner','single','compact'].map(id => [id, pattern(facts[id])]));
    };
    const source = await sourcePaint(read,'repeating banner');
    assert.ok(source.banner.image.endsWith('booth-yellow-stripe.png")'));
    assert.equal(source.banner.fill,'rgba(0, 0, 0, 0)');
    assert.equal(source.banner.repeat,'repeat');
    assert.equal(source.banner.size,'auto');
    const sourcePixels = await capture(source);
    assert.ok(new Set(sourcePixels.banner.map(String)).size >= 2,'Source stripe must be visible');
    for (const level of ['off','maximum']) {
      await browser.rule(url,'chromium',level);
      const on = await settled(read,f=>f.board.fill==='rgb(18, 18, 18)' && f.banner.blend==='multiply','automatic banner attenuation');
      const onPixels = await capture(on);
      assert.equal(on.banner.image,source.banner.image);
      assert.equal(on.banner.repeat,source.banner.repeat);
      assert.equal(on.banner.size,source.banner.size);
      assert.deepEqual(on.banner.box,source.banner.box);
      assert.deepEqual(on.board.box,source.board.box);
      assert.deepEqual(on.action.box,source.action.box);
      assert.equal(on.action.fill,source.action.fill);
      assert.deepEqual(onPixels.single,sourcePixels.single);
      assert.deepEqual(onPixels.compact,sourcePixels.compact);
      const peak = Math.max(...onPixels.banner.flat());
      assert.ok(peak >= 70 && peak <= 80,'The banner dims with a moderate multiplier');
      assert.ok(new Set(onPixels.banner.map(String)).size>=2,'The dimmed stripe must remain visible');
      results.push({case:'booth-repeating-banner',theme:'chromium',level,passed:true});
    }
    for (const theme of ['soft','contrast']) {
      await browser.rule(url,theme);
      const alternate = await settled(read,f=>f.board.fill!==source.board.fill && f.banner.blend==='normal',theme+' keeps the original texture');
      assert.deepEqual(await capture(alternate),sourcePixels);
    }
    await browser.rule(url,'source');
    const restored = await sourcePaint(read,'restored repeating banner');
    assert.deepEqual(restored,source);
    assert.deepEqual(await capture(restored),sourcePixels);
  });
  await runCase('aliexpress-wordmark', async () => {
    const url = server.base + '/fixtures/diagnostics/aliexpress-wordmark.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate',{url});
    await until(() => page.evaluate("document.readyState==='complete' && Boolean(document.getElementById('logo'))"), 'source wordmark');
    const read = () => page.evaluate(`(() => Object.fromEntries(['logo','denied','visible'].map(id => {
      const node = document.getElementById(id), style = getComputedStyle(node), box = node.getBoundingClientRect();
      return [id,{image:style.backgroundImage,geometry:[box.x,box.y,box.width,box.height],
        size:style.backgroundSize,position:style.backgroundPosition,indent:style.textIndent,filter:style.filter}];
    })))()`);
    const source = await sourcePaint(read, 'direct wordmark');
    const measure = async () => page.evaluate(String.raw`(async () => {
      const node = document.getElementById('logo');
      const paint = value => /^url\("([^"]+)"\)$/.exec(value)[1];
      const decode = async url => {
        const image = new Image();
        if (!url.startsWith('data:')) image.crossOrigin = 'anonymous';
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        return {size:[canvas.width,canvas.height], pixels:ctx.getImageData(0,0,canvas.width,canvas.height).data};
      };
      const original = await decode(paint(node.style.backgroundImage));
      const applied = await decode(paint(getComputedStyle(node).backgroundImage));
      let lightened = 0, changedAlpha = 0, yellowDelta = 0, yellow = 0;
      for (let i=0;i<original.pixels.length;i+=4) {
        const [r,g,b,a] = original.pixels.subarray(i,i+4);
        const [nr,ng,nb,na] = applied.pixels.subarray(i,i+4);
        if (a !== na) changedAlpha++;
        if (a===255 && r>=150 && g>=100 && b<100) {
          yellow++;
          yellowDelta = Math.max(yellowDelta,Math.abs(r-nr),Math.abs(g-ng),Math.abs(b-nb));
        }
        if (a===255 && Math.max(r,g,b)<=50 && Math.min(nr,ng,nb)>=220) lightened++;
      }
      return {sourceSize:original.size,appliedSize:applied.size,lightened,changedAlpha,yellowDelta,yellow};
    })()`);
    for (const theme of ['chromium','soft','contrast']) for (const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      const facts = await settled(read,f=>f.logo.image.startsWith('url("data:image/png;'),`${theme}/${level} direct wordmark`);
      assert.deepEqual({...facts.logo,image:source.logo.image},source.logo);
      assert.deepEqual(facts.denied,source.denied);
      assert.deepEqual(facts.visible,source.visible);
      const measured = await measure();
      assert.deepEqual(measured.appliedSize,measured.sourceSize);
      assert.ok(measured.lightened>1000 && measured.yellow>100,JSON.stringify(measured));
      assert.equal(measured.changedAlpha,0);
      assert.ok(measured.yellowDelta<=2,JSON.stringify(measured));
      const {data} = await page.send('Page.captureScreenshot',{format:'png'});
      const {pixels,width} = decodeScreenshotPng(Buffer.from(data,'base64'));
      const [x,y,w,h] = facts.logo.geometry;
      let bright = 0;
      for (let row = y; row < y+h; row++) for (let column = x; column < x+w; column++) {
        const index = (Math.floor(row)*width+Math.floor(column))*4;
        if (Math.min(...pixels.subarray(index,index+3))>=220) bright++;
      }
      assert.ok(bright>150,'Rendered pixels must show the lightened lettering');
      results.push({case:'aliexpress-wordmark',theme,level,passed:true});
    }
    await browser.rule(url,'source');
    assert.deepEqual(await sourcePaint(read,'restored direct wordmark'),source);
  });
  await runCase('headed-compact-image-glyph', async () => {
    const url=server.base+'/fixtures/diagnostics/spring-card-glyph.html';
    await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'headed card glyph');
    await page.evaluate('Promise.all([...document.images].map(i=>i.decode()))');
    const read=()=>page.evaluate(`(async()=>{const out={};for(const id of ['headset','plain-label','backed-negative','unlabeled-negative']){
      const e=document.querySelector('[data-audit-id='+id+']'),s=getComputedStyle(e),r=e.getBoundingClientRect(),p=getComputedStyle(e.parentElement);
      const image=new Image();image.src=s.content.startsWith('url(')?JSON.parse(s.content.slice(4,-1)):e.currentSrc;await image.decode();
      const svg=new DOMParser().parseFromString(decodeURIComponent(image.src.slice(image.src.indexOf(',')+1)),'image/svg+xml');
      const c=document.createElement('canvas');c.width=e.naturalWidth;c.height=e.naturalHeight;const x=c.getContext('2d');x.filter=s.filter;x.drawImage(image,0,0);
      const a=x.getImageData(0,0,c.width,c.height).data,inks=[];for(let i=0;i<a.length;i+=4)if(a[i+3]>=224)inks.push([...a.slice(i,i+3),1]);
      out[id]={src:e.getAttribute('src'),box:[r.width,r.height],filter:s.filter,content:s.content,background:p.backgroundColor,inks,
        geometry:[svg.documentElement.getAttribute('viewBox'),...[...svg.querySelectorAll('path')].map(e=>e.getAttribute('d'))]};}return out;})()`);
    const source=await read();
    for(const theme of ['chromium','soft','contrast']) for(const level of ['off','maximum']) {
      await browser.rule(url,theme,level);
      // Each image completes its own verification/adaptation. The first
      // positive becoming ready is not readiness of the equivalent second one.
      const facts=await settled(read,f=>['headset','plain-label'].every(id=>f[id].content.startsWith('url(')),theme+' '+level+' equivalent image glyphs stable'),glyph=facts.headset;
      if(JSON.stringify(facts['plain-label'].inks)!==JSON.stringify(glyph.inks))throw Error('Equivalent heading/plain label glyph inks differ: '+theme+'/'+level+' '+JSON.stringify(Object.fromEntries(['headset','plain-label'].map(id=>[id,{filter:facts[id].filter,background:facts[id].background,adapted:facts[id].content.startsWith('url('),inks:[...new Set(facts[id].inks.map(ink=>ink.join(',')))]}]))));
      if(!glyph.inks.length||glyph.inks.some(ink=>contrast(ink,color(glyph.background))<7||ink[2]-ink[0]<80)) throw Error('Card glyph lost contrast or blue chroma: '+theme);
      if(theme==='chromium'&&glyph.inks.some(ink=>ink.slice(0,3).some((v,i)=>Math.abs(v-[127,188,240][i])>1))) throw Error('Simple blue SVG lost its native-derived ink');
      for(const id of Object.keys(facts)) {
        if(facts[id].src!==source[id].src||JSON.stringify(facts[id].box)!==JSON.stringify(source[id].box)||JSON.stringify(facts[id].geometry)!==JSON.stringify(source[id].geometry)) throw Error('Card glyph resource or geometry changed: '+id);
        if(!['headset','plain-label'].includes(id)&&(facts[id].filter!=='none'||facts[id].content!=='normal')) throw Error('Card glyph preservation control tinted: '+id);
      }
      await page.evaluate("scrollTo(0,100);scrollTo(0,0);document.querySelector('[data-audit-id=badge]').classList.toggle('resample')");
      await page.evaluate('new Promise(r=>setTimeout(r,200))');
      const again=await read();if(again.headset.content!==glyph.content||again.headset.filter!==glyph.filter||again.headset.background!==glyph.background) throw Error('Card glyph resampling changed paint');
      if(level==='maximum') {
        await page.evaluate("document.querySelector('[data-audit-id=badge]').style.setProperty('background-color','#fff','important')");
        await until(async()=>{const f=await read();return f.headset.content==='normal'&&f.headset.filter==='none';},theme+' bright backing restores source ink');
        await page.evaluate("document.querySelector('[data-audit-id=badge]').style.removeProperty('background-color')");
        await until(async()=>{const f=await read();return f.headset.content.startsWith('url(');},theme+' dark backing restores adapted ink');
      }
      results.push({case:'headed-compact-image-glyph',theme,level,contrast:Math.min(...glyph.inks.map(ink=>contrast(ink,color(glyph.background)))),passed:true});
    }
  });
  await runCase('linked-course-boundary-and-mixed-logo', async () => {
    const url = server.base + '/fixtures/diagnostics/spring-controls.html';
    await browser.rule(url, 'source'); await page.send('Page.navigate', { url });
    await until(() => page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"), 'reported course controls');
    await page.evaluate('document.documentElement.style.zoom=1.25');
    await page.evaluate('Promise.all([...document.images].map(i=>i.decode()))');
    const read = () => page.evaluate(`(()=>Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{
      const s=getComputedStyle(e),r=e.getBoundingClientRect();let n=e,bg;
      while(n){const c=getComputedStyle(n).backgroundColor;if(/^rgb\\(/.test(c)){bg=c;break;}n=n.parentElement;}
      const img=e.querySelector('img');return[e.dataset.auditId,{background:bg,own:s.backgroundColor,edge:s.borderTopColor,
        widths:['Top','Right','Bottom','Left'].map(x=>s['border'+x+'Width']),box:[r.width,r.height],color:s.color,
        filter:s.filter,content:s.content,outline:[s.outlineStyle,s.outlineWidth],glyphs:[...e.querySelectorAll('svg path,path')].map(p=>[getComputedStyle(p).fill,p.getAttribute('d')]),transitions:[s.transitionProperty,s.transitionDuration],src:e.getAttribute('src')??img?.getAttribute('src'),
        imageFilter:img?getComputedStyle(img).filter:null,imageContent:img?getComputedStyle(img).content:null}];})))()`);
    const original=await read();
    await page.evaluate("document.querySelector('[data-audit-id=focus-negative]').focus()");
    const originalOutline=(await read())['focus-negative'].outline;
    await page.evaluate('document.activeElement.blur()');
    for(const theme of ['chromium','soft','contrast']) {
      let previous=[0,0];
      for(const level of ['off','very-low','low','medium','high','maximum']) {
        await browser.rule(url,theme,level);
        await until(async()=>{const f=await read();return color(f.logo.background)?.[0]>240&&
          ['course-divider','filter'].every((id,i)=>{const ratio=contrast(color(f[id].edge),color(f[id].background));
            return level==='off'?ratio<2:ratio>previous[i]+.05;})&&
          color(f.register.background)?.[0]<60&&f.filter.imageFilter!=='none';},theme+'/'+level+' reported control paint')
          .catch(async error=>{throw Error(error.message+' '+JSON.stringify(await read()));});
        const facts=await read();
        for(const id of Object.keys(original)) {
          if(JSON.stringify(facts[id].box)!==JSON.stringify(original[id].box)||
            JSON.stringify(facts[id].widths)!==JSON.stringify(original[id].widths)) throw Error('Reported control geometry: '+theme+'/'+level+'/'+id);
        }
        for(const [i,id] of ['course-divider','filter'].entries()) {
          const ratio=contrast(color(facts[id].edge),color(facts[id].background));
          const sourceRatio=contrast(color(original[id].edge),color(original[id].background));
          if(level==='off'&&(ratio<sourceRatio||ratio>sourceRatio*1.3)||level!=='off'&&ratio<previous[i]+.05)
            throw Error('Source-relative course boundary: '+theme+'/'+level+'/'+id+' '+ratio);
          previous[i]=ratio;
        }
        if(contrast(color(facts.register.color),color(facts.register.background))<(theme==='contrast'?7:4.5)||
          color(facts.register.background).slice(0,3).some(v=>v>70)) throw Error('Outlined action fill/text: '+theme);
        if(facts.logo.filter!=='none'||facts.logo.content!=='normal'||facts.brand.own!=='rgba(0, 0, 0, 0)'||
          facts.logo.src!==original.logo.src||facts.menu.src!==original.menu.src||facts.menu.imageFilter!=='none'||facts.menu.imageContent!=='normal')
          throw Error('Logo/menu drawing or surrounding link changed: '+theme);
        if(color(facts['transparent-negative'].edge)?.[3]!==0) throw Error('Reserved border became painted');
        for(const id of ['metadata-0','metadata-1']) {
          if(facts[id].glyphs.length!==1||contrast(color(facts[id].glyphs[0][0]),color(facts[id].background))<7||
            facts[id].glyphs[0][1]!==original[id].glyphs[0][1]) throw Error('Large-viewBox metadata glyph: '+theme+'/'+id);
        }
        if(JSON.stringify(facts['unlabeled-glyph'].glyphs)!==JSON.stringify(original['unlabeled-glyph'].glyphs)) throw Error('Unlabeled drawing was treated as a metadata icon');
        if(level==='off') {
          const inks=await page.evaluate(`(async()=>{const e=document.querySelector('[data-audit-id=filter] img'),s=getComputedStyle(e),c=document.createElement('canvas');
            c.width=e.naturalWidth;c.height=e.naturalHeight;const x=c.getContext('2d');x.filter=s.filter;x.drawImage(e,0,0);
            const p=x.getImageData(0,0,c.width,c.height).data,a=[];for(let i=0;i<p.length;i+=4)if(p[i+3]>=224)a.push([...p.slice(i,i+3),1]);return a;})()`);
          if(!inks.length||inks.some(ink=>contrast(ink,color(facts.filter.background))<7)) throw Error('Image-only filter glyph lacks pixel contrast: '+theme);
        }
        if(theme==='chromium'&&level==='off'&&facts['dark-negative'].edge!==original['dark-negative'].edge)
          throw Error('An already-dark edge was attenuated: '+JSON.stringify({actual:facts['dark-negative'],source:original['dark-negative']}));
        // These controls have the public 150ms border-color transition. A
        // source resample must not capture the previous themed transition ink.
        const [properties,durations]=facts.filter.transitions.map(list=>list.split(', '));
        const guard=properties.lastIndexOf('border-top-color');
        if(guard<0||parseFloat(durations[guard%durations.length])!==0) throw Error('Missing border sampling transition guard: '+theme);
        // Scroll/resample the same facts; a cached ancestor must retain authored
        // border sides rather than using its already adapted foreground policy.
        await page.evaluate("scrollBy(0,10);scrollTo(0,0);document.querySelector('[data-audit-id=filter]').classList.toggle('resample')");
        await page.evaluate('new Promise(r=>setTimeout(r,220))');
        const again=await read();
        if(again['course-divider'].edge!==facts['course-divider'].edge||again.filter.edge!==facts.filter.edge||again.logo.background!==facts.logo.background)
          throw Error('Reported control resampling changed paint: '+theme+'/'+level);
        await page.evaluate("document.querySelector('[data-audit-id=filter]').focus()");
        const focused=await read();
        if(focused.filter.edge!==facts.filter.edge) throw Error('Focus restored the pale source filter boundary: '+theme+'/'+level);
        await page.evaluate("document.querySelector('[data-audit-id=focus-negative]').focus()");
        const focusNegative=await read();
        if(JSON.stringify(focusNegative['focus-negative'].outline)!==JSON.stringify(originalOutline)||originalOutline[0]!=='solid') throw Error('Authored keyboard outline lost: '+JSON.stringify({theme,level,source:originalOutline,applied:focusNegative['focus-negative'].outline}));
        await page.evaluate('document.activeElement.blur()');
      }
      results.push({case:'linked-course-boundary-and-mixed-logo',theme,passed:true});
    }
    for(const theme of ['chromium','soft','contrast']) for(let cycle=0;cycle<2;cycle++) {
      await browser.rule(url,'native');
      await until(()=>page.evaluate("!document.querySelector('[data-native-dark-mode-paint]')"),'Native handoff cleared custom paint');
      await browser.rule(url,theme,'off');
      await until(async()=>{const f=await read();return color(f.filter.background)?.[0]<60&&
        contrast(color(f.filter.edge),color(f.filter.background))<2;},'Native to '+theme+' repaired frame');
      const frames=await page.evaluate(`new Promise(resolve=>{const rows=[];function frame(){const e=document.querySelector('[data-audit-id=filter]'),s=getComputedStyle(e);
        rows.push({edge:s.borderTopColor,background:s.backgroundColor,width:s.borderTopWidth});if(rows.length===24)resolve(rows);else requestAnimationFrame(frame);}frame();})`);
      if(frames.some(f=>contrast(color(f.edge),color(f.background))>=2||f.width!==original.filter.widths[0]))
        throw Error('Native handoff reintroduced a bright filter border: '+theme+' '+JSON.stringify(frames));
      results.push({case:'native-return-boundary',theme,cycle,frames,passed:true});
    }
  });
  await runCase('sprite-and-background-glyphs', async () => {
  const readIcons = () => page.evaluate(`(async()=>{
    async function ink(selector,pseudo='',spriteX=0){
      const e=document.querySelector(selector),s=getComputedStyle(e,pseudo),image=new Image();
      image.src=JSON.parse(s.backgroundImage.slice(4,-1));await image.decode();
      const c=document.createElement('canvas');c.width=c.height=32;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.filter=s.filter;
      if(selector.includes('png-')) {ctx.beginPath();ctx.rect(0,0,11,15);ctx.clip();ctx.drawImage(image,-105,-7,400,900);}
      else if(selector.includes('menu')||selector.includes('flag'))ctx.drawImage(image,-spriteX,0);else ctx.drawImage(image,0,0,24,18);
      const pixels=ctx.getImageData(0,0,32,32).data,inks=[];for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>=224)inks.push([...pixels.slice(i,i+3),1]);
      let parent=pseudo?e:e.parentElement,bg;while(parent){const v=getComputedStyle(parent);if(v.backgroundImage==='none'&&/^rgb\\(/.test(v.backgroundColor)){bg=v.backgroundColor;break;}parent=parent.parentElement;}
      const svg=image.src.startsWith('data:image/svg+xml,')?new DOMParser().parseFromString(decodeURIComponent(image.src.slice(image.src.indexOf(',')+1)),'image/svg+xml'):null;
      return {filter:s.filter,inks,background:bg,size:[e.getBoundingClientRect().width,e.getBoundingClientRect().height],transform:s.transform,geometry:svg?[svg.documentElement.getAttribute('viewBox'),...[...svg.querySelectorAll('path')].map(p=>p.getAttribute('d'))]:null};
    }
    return {menu:await ink('.menu'),flag:await ink('.flag','',32),background:await ink('.background-icon'),contact:await ink('.contact','::after'),viewbox:await ink('[data-audit-id=viewbox-arrow] i'),flipped:await ink('[data-audit-id=viewbox-flipped] i'),compact:await ink('[data-audit-id=viewbox-compact] i'),png:await ink('[data-audit-id=png-arrow] i'),visible:await ink('[data-audit-id=png-visible-label] i')};
  })()`);
  const iconsUrl = await open('icons'), originalIcons = await readIcons();
  for (const theme of ['chromium', 'soft', 'contrast']) {
    await browser.rule(iconsUrl, theme, 'off');
    await until(async () => {const f=await readIcons();return f.menu.filter !== 'none' && f.png.filter !== 'none';}, theme + ' verified sprite ink');
    const icons = await readIcons();
    await until(()=>page.evaluate("new Set([...document.querySelectorAll('[data-audit-id^=viewbox],[data-audit-id=png-arrow]')].map(e=>getComputedStyle(e).backgroundColor)).size===1"),theme+' equivalent arrow control fills');
    for (const id of ['menu', 'background', 'contact','viewbox','flipped','compact','png']) {
      const record = icons[id];
      if (!record.inks.length || record.inks.some(ink => contrast(ink, color(record.background)) < 7)) throw Error(theme + ': insufficient sampled glyph contrast: ' + id);
    }
    for(const id of ['viewbox','flipped','compact']) if(JSON.stringify(icons[id].size)!==JSON.stringify(originalIcons[id].size)||icons[id].transform!==originalIcons[id].transform||JSON.stringify(icons[id].geometry)!==JSON.stringify(originalIcons[id].geometry)) throw Error('ViewBox arrow geometry/rotation changed');
    if (JSON.stringify(icons.flag.inks) !== JSON.stringify(originalIcons.flag.inks) || icons.flag.filter !== 'none') throw Error('Multicolor sprite crop changed');
    if(icons.visible.filter!=='none'||JSON.stringify(icons.png.size)!==JSON.stringify(originalIcons.png.size)) throw Error('Sprite tint affected visible child content or glyph geometry');
    if(await page.evaluate("getComputedStyle(document.querySelector('.clipped-label')).clipPath")!=='circle(0px)') throw Error('Accessible sprite label became visible');
    if (icons.background.background === icons.contact.background &&
        JSON.stringify(icons.background.inks) !== JSON.stringify(icons.contact.inks)) throw Error('Equivalent glyphs on equal backings receive different ink');
    const palette = await page.evaluate("(()=>{const e=document.querySelector('[data-audit-id=multicolor-label]'),s=getComputedStyle(e);return{backing:s.backgroundColor,inks:[...e.querySelectorAll('path')].map(p=>getComputedStyle(p).fill),negative:[...document.querySelectorAll('[data-audit-id=multicolor-negative] path')].map(p=>getComputedStyle(p).fill)}})()");
    if (palette.inks.some(ink=>contrast(color(ink),color(palette.backing))<4.5) || palette.negative.join()!=='rgb(8, 112, 33),rgb(211, 44, 94)') throw Error('Labeled inline palette or unlabeled negative changed incorrectly: '+theme+' '+JSON.stringify(palette));
    const signature = JSON.stringify([icons.menu.filter, icons.flag.filter, icons.background.filter, icons.contact.filter]);
    for (let sample = 0; sample < 3; sample++) {
      await page.evaluate("for(const e of document.querySelectorAll('.sprite,.background-icon,.contact'))e.classList.toggle('resample-probe')");
      await page.evaluate('new Promise(r=>setTimeout(r,150))');
      const repeated = await readIcons();
      if (JSON.stringify([repeated.menu.filter, repeated.flag.filter, repeated.background.filter, repeated.contact.filter]) !== signature) throw Error('Glyph filter flickers on resampling');
    }
    results.push({ case: 'sprite-and-background-glyphs', theme, passed: true });
  }
  });
  await runCase('strong-generated-frame', async () => {
    const url=server.base+'/fixtures/generated-frames.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});await until(()=>page.evaluate("document.querySelectorAll('li').length===5"),'generated strong frame');
    const read=()=>page.evaluate("(()=>{let e=document.querySelector('li.strong'),s=getComputedStyle(e,'::before'),r=e.getBoundingClientRect();return{ink:s.borderTopColor,width:s.borderTopWidth,shadow:s.boxShadow,box:[r.width,r.height],background:getComputedStyle(document.body).backgroundColor,reserved:getComputedStyle(document.querySelector('li.reserved'),'::before').borderTopColor,transform:getComputedStyle(document.querySelector('li.arrow'),'::before').transform}})()");const original=await read();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','maximum']){
      await browser.rule(url,theme,level);const f=await settled(read,f=>contrast(color(f.ink),color(f.background))>=3&&(level==='off'?f.shadow==='none':f.shadow.includes('inset')),theme+' strong generated frame');
      if(f.width!==original.width||JSON.stringify(f.box)!==JSON.stringify(original.box)||color(f.reserved)[3]!==0||f.transform!==original.transform)throw Error('Generated frame geometry or transparency changed');
      results.push({case:'strong-generated-frame',theme,level,passed:true});
    }
  });
  await runCase('neutral-border-levels-and-glyph-control', async () => {
  const bordersUrl = await open('borders');
  const readBorders = () => page.evaluate("(()=>{const out={};for(const id of ['matching-chip','fractional-edge','transparent-edge','generated-edge','compact-social','shadow-card','near-white-card','authored-dark-frame','authored-strong-frame','selected-card','linked-heading-card','matching-blue-fill']){const e=document.querySelector('[data-audit-id='+id+']'),s=getComputedStyle(e),p=getComputedStyle(e,'::after'),r=e.getBoundingClientRect();let n=e,bg;while(n){const t=getComputedStyle(n);if(/^rgb\\(/.test(t.backgroundColor)){bg=t.backgroundColor;break;}n=n.parentElement;}out[id]={box:[r.width,r.height],width:s.borderTopWidth,edge:s.borderTopColor,background:bg,shadow:s.boxShadow,outline:s.outlineStyle,afterWidth:p.borderTopWidth,after:p.borderTopColor};}return out})()");
  const sourceBorders = await readBorders();
  const selectedPixels = async () => {
    const clip=await page.evaluate("(()=>{const r=document.querySelector('[data-audit-id=linked-heading-card]').getBoundingClientRect();return{x:r.left+scrollX,y:r.top+scrollY+r.height/2,width:6,height:1,scale:1}})()");
    const {data}=await page.send('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
    return page.evaluate(`(async()=>{const i=new Image();i.src=${JSON.stringify('data:image/png;base64,') }+${JSON.stringify(data)};await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return Array.from(x.getImageData(0,0,c.width,1).data)})()`);
  };
  for (const theme of ['chromium','soft','contrast']) {
    let previous = [0,0,0], previousDark = [0,0], selectedInk = ['', ''], selectedSpread = [0,0];
    let offStrokePixels=0;
    for (const level of ['off','very-low','low','medium','high','maximum']) {
      await browser.rule(bordersUrl,theme,level);
      await until(async()=>{
        const f=await readBorders(),ratios=['matching-chip','fractional-edge','generated-edge'].map(id=>contrast(color(id==='generated-edge'?f[id].after:f[id].edge),color(f[id].background)));
        if(Object.values(f).some(v=>color(v.background).slice(0,3).reduce((a,b)=>a+b,0)>300)||
            f['shadow-card'].background!==f['near-white-card'].background||
            (level!=='off'&&!f['compact-social'].shadow.includes('inset'))) return false;
        return level==='off'?ratios[0]<1.8&&ratios[1]<3&&ratios[2]<2:ratios.every((v,i)=>v+.05>=previous[i])&&ratios.some((v,i)=>v>previous[i]+.02);
      },theme+'/'+level+' border paint');
      const facts=await readBorders();
      for(const id of Object.keys(facts)) if(JSON.stringify(facts[id].box)!==JSON.stringify(sourceBorders[id].box)||facts[id].width!==sourceBorders[id].width||facts[id].afterWidth!==sourceBorders[id].afterWidth) throw Error('Border geometry changed: '+theme+'/'+level+'/'+id);
      for(const [index,id] of ['selected-card','linked-heading-card'].entries()) {
        const ink=color(facts[id].edge);
        const ratio=contrast(ink,color(facts[id].background));
        if(ratio<4.5||ink[2]<=ink[0]||ink[2]<ink[1]) throw Error('Colored card edge lacks contrast or loses blue hue: '+theme+'/'+level+' '+JSON.stringify(facts[id]));
        if(level==='off') selectedInk[index]=facts[id].edge;
        if(facts[id].edge!==selectedInk[index]) throw Error('Selected edge changed its Off ink: '+theme+'/'+level);
        if(facts[id].outline!=='none') throw Error('Selected border received a covering outline: '+theme+'/'+level);
        if(level==='off') {
          if(facts[id].shadow!==sourceBorders[id].shadow) throw Error('Off selected shadow changed');
        } else {
          const match=/^(rgba?\([^)]*\)) 0px 0px 0px ([\d.]+)px inset, /.exec(facts[id].shadow);
          if(!match||match[1]!==facts[id].edge||Number(match[2])<=selectedSpread[index]||
              !facts[id].shadow.endsWith(', '+sourceBorders[id].shadow)) throw Error('Selection stroke extension lost its ink, level or source shadow: '+theme+'/'+level+' '+facts[id].shadow);
          selectedSpread[index]=Number(match[2]);
        }
      }
      if(level==='off'||level==='maximum') {
        const pixels=await selectedPixels(),ink=color(facts['linked-heading-card'].edge);
        let count=0;for(let n=0;n<pixels.length;n+=4) if(ink.slice(0,3).every((v,i)=>Math.abs(v-pixels[n+i])<=2)) count++;
        if(level==='off') offStrokePixels=count;
        else if(count<=offStrokePixels) throw Error('Selected frame did not visibly grow in its original ink: '+theme+' '+offStrokePixels+' -> '+count);
      }
      if(facts['matching-blue-fill'].edge!==(theme==='chromium'?sourceBorders['matching-blue-fill'].edge:theme==='soft'?'rgb(146, 158, 175)':'rgb(194, 204, 220)')) throw Error('Matching colored button fill was given an artificial frame: '+theme+'/'+level+' '+JSON.stringify(facts['matching-blue-fill']));
      if(color(facts['transparent-edge'].edge)?.[3]!==0) throw Error('Transparent reservation became visible');
      const ratios=['matching-chip','fractional-edge','generated-edge'].map(id=>contrast(color(id==='generated-edge'?facts[id].after:facts[id].edge),color(facts[id].background)));
      if(level==='off'&&(ratios[0]>1.8||ratios[1]>3||ratios[2]>2)) throw Error('Off border amplified: '+theme+' '+JSON.stringify(ratios));
      if(ratios.some((v,i)=>v+.05<previous[i])) throw Error('Border emphasis decreased: '+theme+'/'+level+' '+JSON.stringify(ratios));
      previous=ratios;
      if(theme==='chromium') {
        const ids=['authored-dark-frame','authored-strong-frame'];
        const darkRatios=ids.map(id=>contrast(color(facts[id].edge),color(facts[id].background)));
        if(level==='off'&&ids.some(id=>facts[id].edge!==sourceBorders[id].edge||facts[id].background!==sourceBorders[id].background)) throw Error('Already dark source frame was attenuated');
        if(darkRatios.some((value,i)=>value+.02<previousDark[i])) throw Error('Dark source emphasis decreased: '+level+' '+JSON.stringify(darkRatios));
        if(level==='very-low'&&darkRatios.some((value,i)=>value<previousDark[i]+.2)) throw Error('Very low must increase the authored dark frame');
        previousDark=darkRatios;
      }
      if(level!=='off'&&!facts['compact-social'].shadow.includes('inset')) throw Error('Accessible single-glyph control ignores emphasis');
      if(facts['shadow-card'].background!==facts['near-white-card'].background) throw Error('Equivalent source card surfaces diverged: '+theme+'/'+level+' '+JSON.stringify([facts['shadow-card'],facts['near-white-card']]));
    }
    results.push({case:'neutral-border-levels-and-glyph-control',theme,passed:true});
  }
  });
  await runCase('static-versus-animated-artwork', async () => {
  const imagesUrl = await open('images');
  for (const theme of ['chromium', 'soft', 'contrast']) {
    await browser.rule(imagesUrl, theme, 'off');
    await until(() => page.evaluate("getComputedStyle(document.querySelector('[data-audit-id=static-gif]')).filter!=='none'"), theme + ' static GIF');
    await page.evaluate("document.querySelector('[data-audit-id=wordmark]').scrollIntoView({block:'center'})");
    await until(()=>page.evaluate("getComputedStyle(document.querySelector('[data-audit-id=wordmark]').parentElement).backgroundColor==='rgb(255, 255, 255)'"),theme+' visible wordmark backing');
    await page.evaluate("document.querySelector('[data-audit-id=wordmark-backing]').scrollIntoView({block:'center'})");
    await until(() => page.evaluate("getComputedStyle(document.querySelector('[data-audit-id=wordmark-backing]')).backgroundColor==='rgb(255, 255, 255)'"), 'padded artwork backing');
    const imageFacts = await page.evaluate("(()=>{const s=id=>getComputedStyle(document.querySelector('[data-audit-id='+id+']'));return{animatedFilter:s('animated-gif').filter,animatedBackground:s('animated-gif').backgroundColor,multiPngFilter:s('multicolor-png').filter,multiGifFilter:s('multicolor-gif').filter,wordmark:s('wordmark').backgroundColor,wordmarkParent:getComputedStyle(document.querySelector('[data-audit-id=wordmark]').parentElement).backgroundColor}})()");
    if (imageFacts.animatedFilter !== 'none' || imageFacts.multiPngFilter !== 'none' || imageFacts.multiGifFilter !== 'none') throw Error('Animated or multicolor negative was tinted');
    if (imageFacts.animatedBackground !== 'rgb(247, 247, 247)' || (imageFacts.wordmark !== 'rgb(255, 255, 255)' && imageFacts.wordmarkParent !== 'rgb(255, 255, 255)')) throw Error('Original artwork backing lost: '+theme+' '+JSON.stringify(imageFacts));
    await page.evaluate("document.querySelector('[data-audit-id=bare-static-gif]').scrollIntoView({block:'center'})");
    await until(() => page.evaluate("getComputedStyle(document.querySelector('[data-audit-id=bare-static-gif]')).filter!=='none'"), theme + ' captioned static GIF');
    await until(() => page.evaluate("getComputedStyle(document.querySelector('[data-audit-id=bare-wordmark]')).backgroundColor==='rgb(255, 255, 255)'"), theme + ' captioned wordmark backing');
    const bare = await page.evaluate("(()=>{const s=getComputedStyle(document.querySelector('[data-audit-id=bare-animated-gif]'));return{filter:s.filter,background:s.backgroundColor}})()");
    if (bare.filter !== 'none' || bare.background !== 'rgb(255, 255, 255)') throw Error('Captioned animated artwork lost its original backing or was tinted');
    results.push({ case: 'static-versus-animated-artwork', theme, passed: true });
  }
  });
  await runCase('gradient-and-picture-labels', async () => {
  const surfacesUrl = await open('surfaces');
  const readLabels = () => page.evaluate(`(()=>{
    return [...document.querySelectorAll('.photo-card>strong,.photo-card>span')].map(e=>{
      const s=getComputedStyle(e),r=e.getBoundingClientRect(),link=getComputedStyle(e.closest('a'));
      const decoration=s.textDecorationLine==='none'?link:s;
      return {shadow:s.textShadow,decoration:decoration.textDecorationLine,thickness:decoration.textDecorationThickness,
        offset:decoration.textUnderlineOffset,linkDecoration:link.textDecorationLine,linkThickness:link.textDecorationThickness,
        stroke:s.webkitTextStrokeWidth,size:[r.width,r.height]};
    });
  })()`);
  const sourceLabels = await readLabels();
  for (const theme of ['chromium', 'soft', 'contrast']) {
    await browser.rule(surfacesUrl, theme, 'off'); await page.evaluate('new Promise(r=>setTimeout(r,300))');
    const facts = await page.evaluate(`(()=>{
      const panel=document.querySelector('.decorative-panel'),image=getComputedStyle(panel).backgroundImage;
      const encoded=/^url\\("data:image\\/svg\\+xml,(.*)"\\)$/.exec(image)?.[1];
      const xml=encoded&&new DOMParser().parseFromString(decodeURIComponent(encoded),'image/svg+xml');
      const h=panel.querySelector('h3'),labels=[...document.querySelectorAll('.photo-card>strong,.photo-card>span')].map(e=>{const s=getComputedStyle(e);return{id:e.closest('a').dataset.auditId,ink:s.webkitTextFillColor,backing:s.backgroundColor,shadow:s.textShadow}});
      return{ink:getComputedStyle(h).webkitTextFillColor,stops:xml?[...xml.querySelectorAll('stop')].map(e=>e.getAttribute('stop-color')):[],labels};
    })()`);
    if (!facts.stops.length || facts.stops.some(stop => contrast(color(facts.ink), color(stop)) < (theme === 'contrast' ? 7 : 4.5))) throw Error('Pale SVG heading contrast: ' + theme + ' ' + JSON.stringify(facts));
    // Selecting foreground ink must not add a rectangle, letter/underline
    // outline or extra geometry. Existing authored shadows stay unchanged.
    for (const label of facts.labels) {
      const backing=color(label.backing),ink=color(label.ink);
      if (!ink || backing?.[3]!==0) throw Error('Flow label received a solid backing');
      const expectedLight = label.id !== 'bright-image-text';
      if (expectedLight ? ink.slice(0,3).some(v=>v<245) : ink.slice(0,3).some(v=>v>30)) {
        throw Error('Picture text polarity failed: '+theme+' '+JSON.stringify(label));
      }
    }
    const appliedLabels = await readLabels();
    if (JSON.stringify(appliedLabels)!==JSON.stringify(sourceLabels)) throw Error('Flow text shadow, underline, stroke or geometry changed: '+theme);
    const lineColors=await page.evaluate("[...document.querySelectorAll('.photo-card>strong,.photo-card>span')].map(e=>{const s=getComputedStyle(e),a=e.closest('a');return{id:a.dataset.auditId,ink:s.color,line:s.textDecorationColor}})");
    const expectedLines={'image-text-colored-line':'rgb(109, 178, 234)','bright-image-text':'rgb(0, 102, 153)','dark-image-text':'rgb(177, 209, 244)'};
    if(lineColors.some(v=>v.line!==(expectedLines[v.id]||v.ink))) throw Error('Underline lost adaptive source color or preservation control: '+theme+' '+JSON.stringify(lineColors));

    await page.evaluate("document.querySelector('[data-audit-id=image-text]').scrollIntoView({block:'center'})");
    await page.evaluate("document.querySelector('[data-audit-id=image-text]').focus()");
    if (JSON.stringify(await readLabels())!==JSON.stringify(sourceLabels)) throw Error('Focus changed text decoration geometry');
    await page.evaluate("document.activeElement.blur()");
    for (const selector of ['[data-audit-id=image-text-shadow]','[data-audit-id=image-text-colored-line]']) {
      const hoverBox=await page.evaluate(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...hoverBox});
      await until(()=>page.evaluate(`getComputedStyle(document.querySelector('${selector}')).textDecorationLine==='none'&&[...document.querySelector('${selector}').children].every(e=>getComputedStyle(e).textDecorationLine==='none')`),'source hover underline removal');
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});
      await until(()=>page.evaluate(`getComputedStyle(document.querySelector('${selector}>strong')).textDecorationLine==='underline'`),'source hover underline restoration');
    }
    const inkFrames=await page.evaluate(`(async()=>{
      const frames=[];
      for(let i=0;i<24;i++){
        document.body.classList.toggle('resample-probe');scrollTo(0,i%2?24:0);
        await new Promise(requestAnimationFrame);
        frames.push([...document.querySelectorAll('.photo-card>strong,.photo-card>span')].map(e=>{const s=getComputedStyle(e);return[s.webkitTextFillColor,s.textDecorationColor]}));
      }
      scrollTo(0,0);return frames;
    })()`);
    if(new Set(inkFrames.map(frame=>JSON.stringify(frame))).size!==1) throw Error('Picture text polarity flickered during resampling: '+theme);
    await writeFile(path.join(directory,'flow-text-'+theme+'.json'),JSON.stringify({labels:facts.labels,lineColors,stableFrames:inkFrames.length},null,2));
    await writeFile(path.join(directory,'flow-text-'+theme+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    results.push({ case: 'gradient-and-picture-labels', theme, passed: true });
  }
  });
  await runCase('verified-svg-scroll-state-stability', async () => {
  const statesUrl = await open('states');
  for(const theme of ['chromium','soft','contrast']) {
    await browser.rule(statesUrl,theme,'off');
    await until(()=>page.evaluate("[...document.querySelectorAll('.icon-state-card img')].every(e=>getComputedStyle(e).filter!=='none')"),theme+' verified SVG state probes');
    const steady=await page.evaluate("(async()=>{const out=[];for(let i=0;i<24;i++){document.body.classList.toggle('resample-probe');scrollTo(0,i%2?20:0);await new Promise(requestAnimationFrame);out.push([...document.querySelectorAll('.icon-state-card')].map(e=>({background:getComputedStyle(e).backgroundColor,filter:getComputedStyle(e.querySelector('img')).filter})));}return out})()");
    for(let index=0;index<2;index++) if(new Set(steady.map(pair=>JSON.stringify(pair[index]))).size!==1) throw Error('SVG ink flickered on an unchanged backdrop: '+theme);
    const frames=await page.evaluate(`(async()=>{
      const out=[];let previous=getComputedStyle(document.querySelector('.icon-state-card')).backgroundColor;
      for(let phase=0;phase<4;phase++) {
        document.body.classList.toggle('scroll-probe',phase%2===0);scrollTo(0,phase%2?0:20);
        let changed=false;
        for(let frame=0;frame<120;frame++) {
          await new Promise(requestAnimationFrame);
          const pair=[...document.querySelectorAll('.icon-state-card')].map(e=>({background:getComputedStyle(e).backgroundColor,filter:getComputedStyle(e.querySelector('img')).filter}));
          out.push(pair);
          if(pair[0].background!==previous){previous=pair[0].background;changed=true;break;}
        }
        if(!changed) throw Error('Changed-backing phase did not settle');
      }
      document.body.classList.remove('scroll-probe');scrollTo(0,0);return out;
    })()`);
    await writeFile(path.join(directory,'svg-scroll-'+theme+'.json'),JSON.stringify(frames,null,2));
    if(frames.some(pair=>pair.some(c=>c.filter==='none'))) throw Error('Verified SVG filter flashed: '+theme);
    await until(()=>page.evaluate("(()=>{const cards=[...document.querySelectorAll('.icon-state-card')].map(e=>getComputedStyle(e).backgroundColor);return cards[0]===cards[1]})()"),theme+' settled equivalent card surfaces');
    if(new Set(frames.map(pair=>pair[0].background)).size<2) throw Error('Scroll probe did not exercise a changed backing');
    results.push({case:'verified-svg-scroll-state-stability',theme,passed:true,frames:frames.length,filterStates:[...new Set(frames.map(pair=>pair[0].filter))]});
  }
  await browser.rule(statesUrl,'source');
  const original = await page.evaluate("(()=>{const e=document.querySelector('.track .shadow-card'),r=e.getBoundingClientRect();return{size:[r.width,r.height],shadow:getComputedStyle(e).boxShadow}})()");
  for (const theme of ['chromium', 'soft', 'contrast']) {
    const shadows = [];
    for (const level of ['off', 'maximum']) {
      await browser.rule(statesUrl, theme, level); await page.evaluate('new Promise(r=>setTimeout(r,250))');
      const facts = await page.evaluate("(()=>{const e=document.querySelector('.track .shadow-card'),s=getComputedStyle(e),r=e.getBoundingClientRect();return{size:[r.width,r.height],shadow:s.boxShadow}})()");
      if (facts.size.some((v, i) => Math.abs(v - original.size[i]) > .05)) throw Error('Slide card geometry changed');
      if (!facts.shadow.includes('255, 255, 255')) throw Error('Card outer shadow did not adapt: ' + theme + '/' + level + ' ' + JSON.stringify(facts));
      if (level === 'maximum' && !facts.shadow.includes('inset')) throw Error('Short slide ignores border emphasis');
      shadows.push(facts.shadow);
    }
    if (shadows[0] === shadows[1]) throw Error('Card border levels have no effect');
    results.push({ case: 'short-shadow-card-emphasis', theme, passed: true });
  }
  });
  await runCase('contact-positives-and-conservative-negatives', async () => {
  const contactUrl = server.base + '/fixtures/contact-glyphs.html';
  await browser.rule(contactUrl, 'source'); await page.send('Page.navigate', { url: contactUrl });
  await until(() => page.evaluate("document.readyState==='complete'&&!!document.querySelector('#media')"), 'contact controls');
  const readContact = () => page.evaluate(`(()=>{
    const result={};
    for(const id of ['paragraph','nested','direct','readable','multicolor','large','pattern','media','unlabeled','threecolor','complex']) {
      const e=document.getElementById(id),s=getComputedStyle(e),rect=e.getBoundingClientRect();let p=e,bg;
      while(p){const v=getComputedStyle(p);if(/^rgb\\(/.test(v.backgroundColor)){bg=v.backgroundColor;break;}p=p.parentElement;}
      const data=/^url\\("data:image\\/svg\\+xml,(.*)"\\)$/.exec(s.backgroundImage)?.[1];
      const xml=data&&new DOMParser().parseFromString(decodeURIComponent(data),'image/svg+xml');
      result[id]={image:s.backgroundImage,background:bg,ink:s.webkitTextFillColor,repeat:s.backgroundRepeat,
        size:s.backgroundSize,position:s.backgroundPosition,box:[rect.width,rect.height],
        geometry:xml?[...xml.querySelectorAll('path')].map(n=>n.getAttribute('d')):[],
        paints:xml?[...xml.querySelectorAll('path')].map(n=>n.getAttribute('fill')??xml.documentElement.getAttribute('fill')).filter(c=>c&&c!=='none'):[]};
    }return result;
  })()`);
  const hue = ink => {
    const [r,g,b]=color(ink).slice(0,3).map(v=>v/255),max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;
    return !d ? NaN : ((max===r?(g-b)/d:max===g?(b-r)/d+2:(r-g)/d+4)*60+360)%360;
  };
  const contactSource = await readContact();
  for (const theme of ['chromium', 'soft', 'contrast']) {
    await browser.rule(contactUrl, theme, 'off'); await page.evaluate('new Promise(r=>setTimeout(r,200))');
    const facts = await readContact();
    await until(()=>page.evaluate("getComputedStyle(document.querySelector('#media img')).content.includes('data:image/svg+xml,')"),'labeled compact SVG image');
    for (const id of ['paragraph', 'nested', 'direct', 'media']) if (!facts[id].paints.length || facts[id].paints.some(ink => contrast(color(ink), color(facts[id].background)) < 10)) throw Error('Compact contact glyph contrast: ' + theme + '/' + id);
    for (const id of ['readable', 'large', 'unlabeled', 'complex']) if (facts[id].image !== contactSource[id].image) throw Error('Contact negative modified: ' + id);
    for (const id of ['multicolor','threecolor','pattern']) {
      const current=facts[id],source=contactSource[id];
      if (!current.paints.length || current.paints.some(ink=>contrast(color(ink),color(current.background))<(id==='pattern'?7:4.5))) throw Error('Labeled palette/tile contrast: '+theme+'/'+id);
      if (JSON.stringify([current.geometry,current.repeat,current.size,current.position,current.box])!==JSON.stringify([source.geometry,source.repeat,source.size,source.position,source.box])) throw Error('Glyph geometry or repetition changed: '+id);
      if (contrast(color(current.ink),color(current.background))<4.5) throw Error('Label lost contrast beside adapted drawing');
    }
    for (let i=0;i<2;i++) {
      const delta=Math.abs(hue(facts.multicolor.paints[i])-hue(contactSource.multicolor.paints[i]));
      if (!Number.isFinite(delta) || Math.min(delta,360-delta)>25) throw Error('Two-ink hue was lost');
    }
    const child=await page.evaluate("(()=>{const e=document.querySelector('#media img'),s=getComputedStyle(e);const encoded=/^url\\(\"data:image\\/svg\\+xml,(.*)\"\\)$/.exec(s.content)?.[1];const xml=encoded&&new DOMParser().parseFromString(decodeURIComponent(encoded),'image/svg+xml');return{source:e.getAttribute('src'),filter:s.filter,inks:xml?[...xml.querySelectorAll('path')].map(p=>p.getAttribute('fill')):[],geometry:xml?[...xml.querySelectorAll('path')].map(p=>p.getAttribute('d')):[]}})()");
    if (child.filter!=='none'||child.source!=='multicolor-artwork.svg'||child.inks.length!==3||child.inks.some(ink=>contrast(color(ink),color(facts.media.background))<4.5)) throw Error('Small labeled SVG lost readable palette or source');
    results.push({ case: 'contact-positives-and-conservative-negatives', theme, passed: true,
      child, glyphs: Object.fromEntries(['paragraph', 'nested', 'direct', 'media', 'multicolor', 'pattern'].map(id => [id, {
        ink: facts[id].paints, background: facts[id].background,
        contrast: facts[id].paints.map(ink => contrast(color(ink), color(facts[id].background)))
      }])) });
    if (theme === 'chromium') await page.evaluate("document.querySelector('#multicolor').scrollIntoView({block:'center'})");
    if (theme === 'chromium') await writeFile(path.join(directory, 'contact-glyphs-corrected.png'),
      Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  }
  });
  await runCase('jitpack-paint', async () => {
    const url=server.base+'/fixtures/diagnostics/jitpack-paint.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'JitPack font fixture');
    const read=()=>page.evaluate("(()=>Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),p=getComputedStyle(e,'::before'),r=e.getBoundingClientRect();let n=e,b;while(n){b=getComputedStyle(n).backgroundColor;if(b!=='rgba(0, 0, 0, 0)')break;n=n.parentElement}return[e.dataset.auditId,{color:s.color,background:b,pseudo:p.color,opacity:+s.opacity,edge:s.borderBottomColor,width:s.borderBottomWidth,box:[r.width,r.height]}]})))()");
    await page.evaluate('Promise.all([...document.images].map(i=>i.decode()))');
    const source=await read();
    const gradientHistory=new Map();
    for(const theme of ['chromium','soft','contrast'])for(const level of ['off','very-low','low','medium','high','maximum']){
      await browser.rule(url,theme,level);
      await until(async()=>{const f=await read();return contrast(color(f.document.pseudo),color(f.document.background))>=4.4;},theme+' font glyph');
      const f=await read();
      for(const id of ['line','document','snow','support'])if(JSON.stringify(f[id].box)!==JSON.stringify(source[id].box))throw Error('JitPack source geometry changed: '+id);
      const snow=color(f.snow.pseudo),bg=color(f.snow.background),op=f.snow.opacity;const effective=snow.map((v,i)=>i===3?1:v*op+bg[i]*(1-op));
      if(contrast(effective,bg)<2.95||f.disabled.opacity!==.3)throw Error('Status glyph unreadable or disabled opacity changed');
      await until(async()=>{const f=await read();return contrast(color(f.support.color),color(f.support.background))>=6.95&&f['support-icon'].pseudo===f.support.color;},theme+' small support label and inherited icon');
      const supportBox=await page.evaluate("(()=>{const r=document.querySelector('[data-audit-id=support]').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...supportBox});
      await until(async()=>{const f=await read();return f.support.background==='rgb(47, 168, 125)'&&contrast(color(f.support.color),color(f.support.background))>=6.95&&f['support-icon'].pseudo===f.support.color;},theme+' support hover label/icon');
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
      await page.evaluate("(()=>{const e=document.querySelector('[data-audit-id=support]');e.style.visibility='hidden';e.style.visibility='visible';e.focus()})()");
      await until(async()=>{const f=await read();return contrast(color(f.support.color),color(f.support.background))>=6.95&&f['support-icon'].pseudo===f.support.color;},theme+' support focus and late visibility');
      await page.evaluate("document.querySelector('[data-audit-id=support]').blur()");
      if(f.line.width!==source.line.width||f.strong.width!==source.strong.width)throw Error('Horizontal width changed');
      if(level==='off'&&f.line.edge===source.line.edge)throw Error('Dark gradient edge still overly bright');
      const edgeInk=color((await read()).line.edge);
      if(Math.max(...edgeInk.slice(0,3))-Math.min(...edgeInk.slice(0,3))>24)throw Error('Neutral source frame borrowed the gradient hue');
      const gradientRatio=contrast(edgeInk,[15,52,96,1]);
      if(gradientRatio<=(gradientHistory.get(theme)??1)+.05)throw Error('Gradient frame emphasis did not increase');
      gradientHistory.set(theme,gradientRatio);
      await until(()=>page.evaluate("[...document.querySelectorAll('.partners img')].slice(0,2).every(e=>getComputedStyle(e).backgroundColor!=='rgba(0, 0, 0, 0)')"),theme+' wordmark backings');
      const logos=await page.evaluate("[...document.querySelectorAll('.partners img')].map(e=>({src:e.getAttribute('src'),backing:getComputedStyle(e).backgroundColor,filter:getComputedStyle(e).filter}))");
      if(logos.some(e=>e.filter!=='none'||!e.src.startsWith('site-assets/jitpack-')))throw Error('Mixed logo pixels/source modified');
      if(!logos.slice(0,2).every(e=>color(e.backing)[3]===1))throw Error('Dark mixed wordmark lost its required light backing');
      if(color(logos[2].backing)[3]!==0)throw Error('Readable GitLab artwork acquired an unnecessary backing');
      const row=color((await read()).partners.background);
      if(contrast([140,146,157,1],row)<contrast([140,146,157,1],color(source.partners.background)))throw Error('Original GitLab wordmark lost contrast compared with its light backing');
      results.push({case:'jitpack-paint',theme,level,logos,passed:true});
    }
  });
  await runCase('kotlin-feedback', async () => {
    const url=server.base+'/fixtures/diagnostics/kotlin-feedback.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'feedback panel');
    const read=()=>page.evaluate("(()=>Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{background:s.backgroundColor,color:s.color,shadow:s.boxShadow,widths:['Top','Right','Bottom','Left'].map(p=>s['border'+p+'Width']),outline:s.outlineStyle,outlineWidth:s.outlineWidth,outlineColor:s.outlineColor,box:[r.width,r.height],radius:s.borderRadius,canvas:getComputedStyle(document.body).backgroundColor}]})))()");
    const source=await read();
    const edge=f=>f.outline==='solid'?f.outlineColor:f.shadow.includes('inset')?f.shadow.match(/rgba?\([^)]+\)/)?.[0]:null;
    for(const theme of ['chromium','soft','contrast']){let previous=1,off;
      for(const level of ['off','very-low','low','medium','high','maximum','off']){
        await browser.rule(url,theme,level);
        await until(async()=>{const f=(await read()).reported;return contrast(color(f.background),color(f.canvas))>1.1&&(level==='off'?f.outline==='none'&&f.shadow==='none':edge(f)&&contrast(color(edge(f)),color(f.background))>previous+.05);},theme+'/'+level+' feedback frame')
          .catch(async e=>{throw Error(e.message+' '+JSON.stringify(await read()));});
        const f=await read();
        for(const id of Object.keys(source))if(JSON.stringify(f[id].box)!==JSON.stringify(source[id].box)||JSON.stringify(f[id].widths)!==JSON.stringify(source[id].widths)||f[id].radius!==source[id].radius)throw Error('Feedback geometry changed: '+id);
        if(level==='off'){
          if(f.reported.outline!=='none'||f.reported.shadow!=='none')throw Error('Off manufactured a feedback frame');
          off??=f.reported.background;
        }else previous=contrast(color(edge(f.reported)),color(f.reported.background));
        if(f.reported.background!==off)throw Error('Feedback frame preference changed its fill');
        if(contrast(color(f.reported.color),color(f.reported.background))<4.5)throw Error('Feedback label lost readability');
        for(const id of ['framed','transparent','square'])if(f[id].outline!=='none'||f[id].shadow!=='none')throw Error('Feedback edge leaked into preservation control: '+id);
        if(f.outlined.outline!==source.outlined.outline||f.outlined.outlineWidth!==source.outlined.outlineWidth||f.outlined.shadow!=='none')throw Error('Authored feedback outline lost');
        if(level==='off'){
          await page.evaluate("document.querySelector('[data-audit-id=reported]').focus()");
          await until(()=>page.evaluate("document.querySelector('[data-audit-id=reported]').matches(':focus-visible')"),'feedback focus');
          const focus=await read();if(focus.reported.outline!=='solid'||focus.reported.outlineWidth!=='2px')throw Error('Feedback focus outline lost');
          await page.evaluate('document.activeElement.blur()');
          await until(async()=>{const a=(await read()).reported;return a.outline==='none'&&a.shadow==='none';},'feedback unfocused Off');
        }
        results.push({case:'kotlin-feedback',theme,level,passed:true});
      }
    }
  });
  await runCase('neutral-action-surfaces', async () => {
    const url=server.base+'/fixtures/diagnostics/neutral-action-surfaces.html';
    await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'neutral action surfaces');
    const read=()=>page.evaluate("(()=>Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),p=getComputedStyle(e.parentElement),r=e.getBoundingClientRect();return[e.dataset.auditId,{fill:s.backgroundColor,outside:p.backgroundColor,color:s.color,shadow:s.boxShadow,border:s.borderTopWidth,radius:s.borderRadius,image:s.backgroundImage,opacity:s.opacity,outline:s.outlineStyle,box:[r.width,r.height]}]})))()");
    const source=await read(),negative=['transparent','brand','bordered','disabled','selected','picture','dark','good','same'];
    for(const theme of ['chromium','soft','contrast']){let baseline;
      for(const level of ['off','very-low','low','medium','high','maximum']){
        await browser.rule(url,theme,level);
        // The preservation controls can still have source paint after the positive controls darken.
        const f=await settled(read, f=>Math.max(...color(f.same.outside).slice(0,3))<128 &&
          ['filled','button'].every(id=>Math.max(...color(f[id].outside).slice(0,3))<128&&contrast(color(f[id].fill),color(f[id].outside))>=1.5&&(level!=='off'||f[id].shadow==='none')),theme+'/'+level+' filled action separation')
          .catch(async e=>{throw Error(e.message+' '+JSON.stringify(await read()));});
        for(const id of ['filled','button']){
          if(contrast(color(f[id].color),color(f[id].fill))<4.5)throw Error('Filled action text lost readability');
          if(level==='off'&&f[id].shadow!=='none')throw Error('Surface repair manufactured an Off frame');
          if(baseline&&f[id].fill!==baseline[id].fill)throw Error('Border preference changed action fill');
        }
        for(const id of Object.keys(source))if(JSON.stringify(f[id].box)!==JSON.stringify(source[id].box)||f[id].radius!==source[id].radius||f[id].border!==source[id].border)throw Error('Action surface changed geometry: '+id);
        if(color(f.transparent.fill)[3]!==0||f.brand.fill!==source.brand.fill||f.good.fill!==source.good.fill||f.disabled.opacity!==source.disabled.opacity)throw Error('Surface repair modified protected paint '+theme+'/'+level+' '+JSON.stringify({source,f}));
        for(const id of ['dark','same','disabled','selected','bordered'])if(contrast(color(f[id].fill),color(f[id].outside))>=1.5)throw Error('Surface repair forced a surface on preservation control: '+id);
        if(baseline&&negative.some(id=>f[id].fill!==baseline[id].fill||f[id].image!==baseline[id].image))throw Error('Negative fill changed with emphasis');
        baseline??=f;
        if(level==='off'||level==='maximum'){
          await page.evaluate("document.querySelector('[data-audit-id=filled]').focus()");
          await until(()=>page.evaluate("document.querySelector('[data-audit-id=filled]').matches(':focus-visible')"),'action keyboard focus');
          const focus=await read();if(focus.filled.outline!=='solid')throw Error('Action focus lost authored outline');
          await page.evaluate("document.activeElement.blur();scrollTo(0,100);scrollTo(0,0)");
          await until(async()=>{const again=await read();return ['filled','button'].every(id=>again[id].fill===f[id].fill);},'action surface stable after focus/scroll').catch(async e=>{throw Error(e.message+' '+theme+'/'+level+' '+JSON.stringify({before:f,after:await read()}));});
        }
        results.push({case:'neutral-action-surfaces',theme,level,contrasts:['filled','button'].map(id=>contrast(color(f[id].fill),color(f[id].outside))),passed:true});
      }
    }
  });
  await runCase('kotlin-article', async () => {
    const url=server.base+'/fixtures/diagnostics/kotlin-article.html';await browser.rule(url,'source');await page.send('Page.navigate',{url});
    await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'Kotlin article');
    await page.evaluate('Promise.all([...document.images].map(image=>image.decode()))');
    const read=()=>page.evaluate("(()=>Object.fromEntries([...document.querySelectorAll('[data-audit-id]')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return[e.dataset.auditId,{background:s.backgroundColor,shadow:s.boxShadow,filter:s.filter,box:[r.width,r.height],radius:s.borderRadius,outside:getComputedStyle(e.closest('.api-panel')??document.body).backgroundColor,canvas:getComputedStyle(document.body).backgroundColor,src:e.getAttribute('src'),shapes:[...e.querySelectorAll('path,circle')].map(n=>n.outerHTML),path:e.querySelector('path')&&getComputedStyle(e.querySelector('path')).fill}]})))()");
    const source=await sourcePaint(read,'Kotlin article source');
    for(const theme of ['chromium','soft','contrast']){let previous=[1,1];for(const level of ['off','very-low','low','medium','high','maximum']){
      await browser.rule(url,theme,level);
      const f=await settled(read,f=>{const glyph=f['edit-icon'];return ['inline-icon','unpaired','isolated-image'].every(id=>f[id].filter!=='none')&&contrast(glyph.filter==='brightness(0) invert(1)'?[255,255,255,1]:color(glyph.path),color(f.note.background))>=4.5&&['note','button'].every((id,i)=>level==='off'?f[id].shadow==='none':f[id].shadow.includes('inset')&&contrast(color(f[id].shadow.match(/rgba?\([^)]+\)/)[0]),color(f[id].background))>previous[i]+.05);},theme+'/'+level+' all Kotlin glyphs and surfaces stable').catch(async e=>{throw Error(e.message+' '+JSON.stringify(await read()));});
      const canvas=await page.evaluate("getComputedStyle(document.body).backgroundColor");
      if(contrast(color(f.button.background),composite(color(f.button.outside),color(f.button.canvas)))<1.5)throw Error('Kotlin filled action merges with canvas');
      if(contrast(color(f.note.background),color(canvas))<1.1)throw Error('Semantic note merges with canvas');
      for(const [i,id]of ['note','button'].entries()){
        if(JSON.stringify(f[id].box)!==JSON.stringify(source[id].box)||f[id].radius!==source[id].radius)throw Error('Kotlin panel geometry changed');
        if(level==='off'&&f[id].shadow!=='none')throw Error('Off added a Kotlin frame');
        if(level!=='off'){
          if(!f[id].shadow.includes('inset'))throw Error('Missing semantic/action emphasis: '+id);
          const edge=color(f[id].shadow.match(/rgba?\([^)]+\)/)[0]),ratio=contrast(edge,color(f[id].background));
          if(ratio<=previous[i]+.05)throw Error('Kotlin emphasis not monotonic');previous[i]=ratio;
        }
      }
      for(const id of ['edit-icon','inline-icon','button'])if(JSON.stringify(f[id].box)!==JSON.stringify(source[id].box)||f[id].src!==source[id].src||JSON.stringify(f[id].shapes)!==JSON.stringify(source[id].shapes))throw Error('Kotlin glyph resource or geometry changed: '+id);
      for(const id of ['unpaired','isolated-image'])if(f[id].filter==='none')throw Error('Verified standalone Kotlin glyph not adapted: '+theme+'/'+level+'/'+id+' '+JSON.stringify(f[id]));
      if(f.ordinary.shadow!=='none')throw Error('Kotlin contextual repair leaked into ordinary negative: '+theme+'/'+level+' '+JSON.stringify(f.ordinary));
      if(level==='off'||level==='maximum'){
        for(const id of ['edit-icon','inline-icon','unpaired']){
          const clip=await page.evaluate(`(()=>{const r=document.querySelector('[data-audit-id=${id}]').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`);
          const {data}=await page.send('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
          const pixels=await page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return [...x.getImageData(0,0,c.width,c.height).data]})()`);
          let readable=0;for(let n=0;n<pixels.length;n+=4)if(contrast([...pixels.slice(n,n+3),1],color(canvas))>=4.5)readable++;
          if(readable<16)throw Error('Kotlin rendered glyph lacks readable pixels: '+theme+'/'+id);
        }
        await writeFile(path.join(directory,'kotlin-'+theme+'-'+level+'.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
      }
      results.push({case:'kotlin-article',theme,level,passed:true});
    }}
  });
  await runCase('amazon-haul-backdrop', async () => {
    const url = server.base + '/fixtures/diagnostics/amazon-haul-backdrop.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("Boolean(document.getElementById('card'))"), 'Haul backdrop fixture');
    const read = () => page.evaluate(`Object.fromEntries(['canvas', 'card', 'banner'].map(id => {
      const e = document.getElementById(id), s = getComputedStyle(e), r = e.getBoundingClientRect();
      return [id, { image: s.backgroundImage, repeat: s.backgroundRepeat, size: s.backgroundSize, blend: s.backgroundBlendMode,
        filter: s.filter, rect: [r.x, r.y, r.width, r.height] }];
    }))`);
    const sample = async () => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const { pixels, width } = decodeScreenshotPng(Buffer.from(data, 'base64'));
      const gutter = [];
      for (let y = 0; y < 210; y += 3) {
        for (let x = 6; x < 180; x += 3) gutter.push(pixels[(y * width + x) * 4]);
      }
      const offset = (50 * width + Math.floor(width / 2)) * 4;
      return { peak: Math.max(...gutter), low: Math.min(...gutter), banner: [...pixels.subarray(offset, offset + 3)] };
    };
    const source = await sourcePaint(read, 'repeating backdrop');
    const original = await sample();
    assertEvidence(source.canvas.repeat === 'repeat' && source.canvas.size === '210px auto' &&
      original.peak >= 230 && original.peak - original.low >= 15, 'haul-source-gutters',
    { tileSize: '210px auto', paleVisiblePattern: true }, { facts: source.canvas, ...original });
    for (const theme of ['chromium', 'soft', 'contrast']) {
      for (const level of ['off', 'maximum']) {
        await browser.rule(url, theme, level);
        const facts = await settled(read, f => f.canvas.blend === 'multiply', theme + ' ' + level + ' pale repeating backdrop');
        assertEvidence(JSON.stringify(facts) === JSON.stringify({ ...source, canvas: { ...source.canvas, blend: 'multiply' } }),
          'haul-pattern-preservation', { sourceImageAndGeometry: true, smallPattern: true, unfilteredContent: true }, facts);
        const pixels = await sample();
        assertEvidence(pixels.peak < 90 && pixels.peak - pixels.low >= 3 &&
          pixels.banner.every((value, i) => value === original.banner[i]), 'haul-pattern-pixels',
        { darkVisiblePattern: true, banner: original.banner }, pixels);
        results.push({ case: 'amazon-haul-backdrop', theme, level, passed: true, ...pixels });
      }
    }
    await browser.rule(url, 'source');
    const restored = await sourcePaint(read, 'repeating backdrop restoration');
    assertEvidence(JSON.stringify(restored) === JSON.stringify(source), 'haul-source-restored', source, restored);
  });
  await runCase('luma-canvas-tile', async () => {
    const url = server.base + '/fixtures/diagnostics/luma-canvas-tile.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("Boolean(document.querySelector('#copy'))"), 'intrinsic tile fixture');
    const read = () => page.evaluate(`(() => {
      const body = getComputedStyle(document.body), control = document.querySelector('.swatch');
      const swatch = getComputedStyle(control), r = control.getBoundingClientRect();
      return { image: body.backgroundImage, size: body.backgroundSize, repeat: body.backgroundRepeat,
        blend: body.backgroundBlendMode, ink: getComputedStyle(document.querySelector('#copy')).color,
        swatch: { blend: swatch.backgroundBlendMode, image: swatch.backgroundImage, x: r.x, y: r.y } };
    })()`);
    const sample = async facts => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const { pixels, width } = decodeScreenshotPng(Buffer.from(data, 'base64'));
      const pixel = (x, y) => {
        const offset = (Math.round(y) * width + Math.round(x)) * 4;
        return [...pixels.subarray(offset, offset + 3), 1];
      };
      const tile = [180, 186, 192, 198, 204, 210].flatMap(y =>
        Array.from({ length: 36 }, (_, index) => pixel(18 + index, y)));
      return { peak: Math.max(...tile.map(pixel => Math.max(...pixel.slice(0, 3)))),
        pattern: new Set(tile.map(pixel => pixel.join(','))).size > 1,
        contrast: Math.min(...tile.map(pixel => contrast(color(facts.ink), pixel))),
        swatch: pixel(facts.swatch.x + 20, facts.swatch.y + 20) };
    };
    const source = await sourcePaint(read, 'intrinsic repeating tile');
    const original = await sample(source);
    assertEvidence(source.size === 'auto' && source.repeat === 'repeat' && original.peak >= 230 && original.pattern,
      'luma-canvas-source', { originalTilePhotometry: true }, { source, original });
    for (const theme of ['chromium', 'soft', 'contrast']) {
      for (const level of ['off', 'maximum']) {
        await browser.rule(url, theme, level);
        const facts = await settled(read, f => f.blend === 'multiply' && f.ink !== source.ink, theme + ' intrinsic tile and ink');
        const measured = await sample(facts);
        assertEvidence(facts.image === source.image && facts.size === source.size && facts.repeat === source.repeat &&
          facts.swatch.image === source.swatch.image && facts.swatch.blend === source.swatch.blend &&
          measured.peak < 90 && measured.pattern && measured.contrast >= 4.5 &&
          JSON.stringify(measured.swatch) === JSON.stringify(original.swatch),
        'luma-canvas-contrast', { darkPattern: true, contrast: 4.5, originalSwatchPixels: true }, { facts, measured });
        results.push({ case: 'luma-canvas-tile', theme, level, passed: true, ...measured });
      }
    }
    await browser.rule(url, 'source');
    await settled(read, f => JSON.stringify(f) === JSON.stringify(source), 'intrinsic tile restoration');
  });
  await runCase('luma-illustrated-card', async () => {
    const url = server.base + '/fixtures/diagnostics/luma-illustrated-card.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("Boolean(document.querySelector('#card p'))"), 'illustrated card fixture');
    const read = () => page.evaluate(`(() => {
      const rect = node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height];
      };
      const styles = id => {
        const element = document.getElementById(id), style = getComputedStyle(element);
        return { image: style.backgroundImage, blend: style.backgroundBlendMode, size: style.backgroundSize,
          position: style.backgroundPosition, radius: style.borderTopLeftRadius, rect: rect(element),
          labels: [...element.querySelectorAll('h3,p')].map(label => {
            const range = document.createRange();
            range.selectNodeContents(label);
            return { ink: getComputedStyle(label).color, rect: rect(range) };
          }) };
      };
      return { card: styles('card'), photo: styles('photo') };
    })()`);
    const capture = async facts => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const { pixels, width } = decodeScreenshotPng(Buffer.from(data, 'base64'));
      const pixel = (x, y) => {
        const offset = (Math.round(y) * width + Math.round(x)) * 4;
        return [...pixels.subarray(offset, offset + 3), 1];
      };
      const [x, y, w, h] = facts.card.rect;
      const painted = facts.card.labels.map(({ ink, rect: [left, top, textWidth] }) =>
        Math.min(...[.05, .25, .5, .75, .95].map(position =>
          contrast(color(ink), pixel(left + textWidth * position, top - 2)))));
      const artwork = [.86, .89, .92, .95, .98].map(position => pixel(x + w * position, y + h * .3));
      const [photoX, photoY, photoW, photoH] = facts.photo.rect;
      return { left: pixel(x + w * .035, y + h * .35), painted,
        artworkRange: Math.max(...artwork.flatMap(value => value.slice(0, 3))) - Math.min(...artwork.flatMap(value => value.slice(0, 3))),
        photo: pixel(photoX + photoW * .8, photoY + photoH * .25) };
    };
    const source = await sourcePaint(read, 'illustrated link');
    const viewport = await page.evaluate('({width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio, mobile: false})');
    const original = await capture(source);
    assertEvidence(source.card.blend === 'lighten, lighten' && source.card.image.startsWith('url(') &&
      original.left.slice(0, 3).every(value => value >= 230), 'illustrated-card-source',
    { paleLayer: true, artFirst: true }, { source, original });
    const preserved = facts => facts.card.blend === 'normal, normal' &&
      facts.card.image.startsWith('linear-gradient(') && facts.card.image.includes('.jpg') &&
      facts.card.labels.every(({ ink }, index) => ink !== source.card.labels[index].ink);
    for (const theme of ['chromium', 'soft', 'contrast']) {
      for (const level of ['off', 'maximum']) {
        await browser.rule(url, theme, level);
        const facts = await settled(read, preserved, theme + ' illustrated card');
        const painted = await capture(facts);
        assertEvidence(painted.left.slice(0, 3).every(value => value < 90) && painted.artworkRange >= 24 &&
          Math.min(...painted.painted) >= 4.5 && facts.photo.image === source.photo.image &&
          JSON.stringify(painted.photo) === JSON.stringify(original.photo) &&
          facts.card.radius === source.card.radius && facts.card.size === source.card.size &&
          facts.card.position === source.card.position && JSON.stringify(facts.card.rect) === JSON.stringify(source.card.rect),
        'illustrated-card-paint', { readableInk: true, distinctArt: true, originalGeometryAndPhoto: true }, { facts, painted });
        const [x, y] = facts.card.rect;
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 40, y: y + 20 });
        await page.evaluate("document.querySelector('#card-link').focus()");
        await settled(read, f => f.card.image === facts.card.image && f.card.blend === facts.card.blend, 'focused illustrated card');
        await page.evaluate("document.querySelector('#card-link').blur()");
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        if (level === 'off') {
          await page.send('Emulation.setDeviceMetricsOverride', { ...viewport, width: 660 });
          const narrower = await settled(read, f => preserved(f) && f.card.rect[2] < facts.card.rect[2] &&
            f.card.image !== facts.card.image, theme + ' illustrated card resizes the shaded text area');
          const narrowPixels = await capture(narrower);
          assertEvidence(Math.min(...narrowPixels.painted) >= 4.5, 'illustrated-card-resized-ink',
            { minimum: 4.5 }, { narrower, narrowPixels });
          await page.send('Emulation.setDeviceMetricsOverride', viewport);
          await settled(read, f => f.card.image === facts.card.image && f.card.rect[2] === facts.card.rect[2],
            theme + ' illustrated card restores its wide paint');
        }
        results.push({ case: 'luma-illustrated-card', theme, level, passed: true, ...painted });
      }
    }
    await browser.rule(url, 'source');
    await settled(read, f => JSON.stringify(f) === JSON.stringify(source), 'illustrated card restoration');
  });
  await runCase('amazon-signin-wordmark', async () => {
    const url = server.base + '/fixtures/diagnostics/amazon-signin-wordmark.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("Boolean(document.getElementById('art-control'))"), 'sign-in wordmark fixture');
    const read = () => page.evaluate(`Object.fromEntries(['wordmark', 'light-control', 'art-control'].map(id => {
      const element = document.getElementById(id), style = getComputedStyle(element), r = element.getBoundingClientRect();
      return [id, { image: style.backgroundImage, position: style.backgroundPosition, filter: style.filter,
        size: style.backgroundSize, rect: [r.x, r.y, r.width, r.height] }];
    }))`);
    const cropPixels = async facts => {
      const [x, y, width, height] = facts.wordmark.rect;
      const { data } = await page.send('Page.captureScreenshot', { format: 'png',
        clip: { x: Math.ceil(x), y: Math.ceil(y), width, height, scale: 1 } });
      return decodeScreenshotPng(Buffer.from(data, 'base64')).pixels;
    };
    const source = await sourcePaint(read, 'wordmark');
    assertEvidence(source.wordmark.position === '-2px -168px' && source.wordmark.size === '512px 256px',
      'wordmark-source-crop', { position: '-2px -168px', size: '512px 256px' }, source.wordmark);
    const original = await cropPixels(source), dark = [], orange = [];
    for (let index = 0; index < original.length; index += 4) {
      const [r, g, b] = original.subarray(index, index + 3);
      if (Math.max(r, g, b) < 50) dark.push(index);
      if (r > 210 && g > 75 && g < 190 && b < 30) orange.push(index);
    }
    assertEvidence(dark.length >= 16 && orange.length >= 16, 'wordmark-source-inks',
      { minimumPerInk: 16 }, { dark: dark.length, orange: orange.length });
    for (const theme of ['chromium', 'soft', 'contrast']) {
      for (const level of ['off', 'maximum']) {
        await browser.rule(url, theme, level);
        const facts = await settled(read, f => f.wordmark.image.startsWith('url("data:image/png'),
          theme + ' ' + level + ' wordmark crop');
        assertEvidence(facts.wordmark.filter === 'none' && ['light-control', 'art-control'].every(id =>
          facts[id].image === source[id].image && facts[id].position === source[id].position && facts[id].filter === 'none') &&
          JSON.stringify(facts.wordmark.rect) === JSON.stringify(source.wordmark.rect), 'wordmark-preservation',
        { sourceGeometry: true, controls: true, noWholeImageFilter: true }, facts);
        const pixels = await cropPixels(facts);
        const lifted = dark.filter(i => Math.min(...pixels.subarray(i, i + 3)) >= 190).length;
        const retained = orange.filter(i => [0, 1, 2].every(c => Math.abs(pixels[i + c] - original[i + c]) <= 2)).length;
        assertEvidence(lifted >= dark.length * .9 && retained >= orange.length * .95, 'wordmark-recolored-pixels',
          { minimumLifted: dark.length * .9, minimumRetained: orange.length * .95 }, { lifted, retained });
        results.push({ case: 'amazon-signin-wordmark', theme, level, lifted, retained, passed: true });
      }
    }
    await browser.rule(url, 'source');
    const restored = await sourcePaint(read, 'wordmark restoration');
    assertEvidence(JSON.stringify(restored) === JSON.stringify(source), 'wordmark-source-restored', source, restored);
  });
  await runCase('layered-content-contrast', async () => {
    const url = server.base + '/fixtures/diagnostics/layered-content-contrast.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("Boolean(document.querySelector('[role=tablist]'))"), 'layered content fixture');
    const read = () => page.evaluate(`(() => {
      const courses = document.querySelector('#courses');
      const tabs = [...document.querySelectorAll('[role=tab]')];
      const box = node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height];
      };
      return {
        courses: box(courses),
        artwork: getComputedStyle(courses).backgroundImage,
        control: getComputedStyle(document.querySelector('#artwork-control')).backgroundImage,
        ink: [...courses.querySelectorAll('h3,i,p')].map(node => getComputedStyle(node).color),
        tabs: tabs.map(tab => ({
          selected: tab.ariaSelected, box: box(tab), ink: getComputedStyle(tab.firstElementChild).color,
          fill: getComputedStyle(tab, '::after').backgroundColor,
          frame: getComputedStyle(tab, '::before').backgroundImage
        }))
      };
    })()`);
    const source = await sourcePaint(read, 'layered content');
    assertEvidence(source.artwork.includes('255, 255, 255, 0.9') &&
      source.tabs[0].fill === 'rgb(243, 248, 255)' && source.tabs[0].frame.startsWith('conic-gradient('),
    'layered-content-source', { paleVeil: true, generatedTabPaint: true }, source);
    for (const theme of ['chromium', 'soft', 'contrast']) {
      for (const level of ['off', 'maximum']) {
        await page.evaluate("document.querySelector('[role=tab]').click()");
        await browser.rule(url, theme, level);
        const adapted = facts => facts.artwork !== source.artwork && facts.tabs[0].fill !== source.tabs[0].fill &&
          color(facts.tabs[0].fill)?.[3] === 1;
        const facts = await settled(read, adapted, theme + ' layered content fills');
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
        const image = decodeScreenshotPng(Buffer.from(data, 'base64'));
        const pixelAt = (x, y) => {
          const offset = (Math.round(y) * image.width + Math.round(x)) * 4;
          return [...image.pixels.subarray(offset, offset + 3), 1];
        };
        const [x, y, width, height] = facts.tabs[0].box;
        const backing = pixelAt(x + 10, y + height / 2);
        const tabRatio = contrast(color(facts.tabs[0].ink), backing);
        const courseRatio = Math.min(...facts.ink.map(ink =>
          contrast(color(ink), pixelAt(facts.courses[2] / 2 - 105, 160))));
        assertEvidence(tabRatio >= 4.5 && courseRatio >= 4.5 &&
          facts.control === source.control && facts.artwork.split(', url(')[1] === source.artwork.split(', url(')[1] &&
          facts.tabs[0].frame === source.tabs[0].frame && facts.tabs[1].fill === source.tabs[1].fill &&
          JSON.stringify(facts.courses) === JSON.stringify(source.courses) &&
          JSON.stringify(facts.tabs[0].box) === JSON.stringify(source.tabs[0].box),
        'layered-content-pixels', { contrast: 4.5, unchangedArtworkAndGeometry: true }, { tabRatio, courseRatio, width, facts });
        await page.evaluate("document.querySelectorAll('[role=tab]')[1].click();document.querySelectorAll('[role=tab]')[1].focus()");
        await settled(read, after => after.tabs[0].fill === source.tabs[1].fill && after.tabs[1].fill === facts.tabs[0].fill &&
          after.tabs[1].selected === 'true', theme + ' tab selected after focus');
        results.push({ case: 'layered-content-contrast', theme, level, tabRatio, courseRatio, passed: true });
      }
    }
  });
  await runCase('wrapped-article-card', async () => {
    const url = server.base + '/fixtures/diagnostics/wrapped-article-card.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("Boolean(document.getElementById('flat'))"), 'wrapped article fixture');
    const read = () => page.evaluate(`Object.fromEntries(['canvas', 'card', 'flat'].map(id => {
      const element = document.getElementById(id), s = getComputedStyle(element), r = element.getBoundingClientRect();
      return [id, { fill: s.backgroundColor, ink: s.color, shadow: s.boxShadow, border: s.borderTop,
        radius: s.borderTopLeftRadius, box: [r.x, r.y, r.width, r.height] }];
    }))`);
    const ratio = facts => contrast(color(facts.card.fill), color(facts.canvas.fill));
    const source = await sourcePaint(read, 'wrapped article');
    assertEvidence(source.card.fill === 'rgb(255, 255, 255)' && source.card.fill === source.canvas.fill &&
      source.card.shadow !== 'none' && source.card.radius === '8px' && source.card.border.startsWith('0px none'), 'wrapped-card-source',
    { matchingWhiteFills: true, shadow: true, radius: '8px', borderWidth: 0 }, source);
    for (const theme of ['chromium', 'soft', 'contrast']) {
      let offEdge;
      for (const level of ['off', 'maximum']) {
        await browser.rule(url, theme, level);
        const facts = await settled(read, f => ratio(f) >= 1.2 && f.canvas.fill !== source.canvas.fill,
          theme + ' ' + level + ' wrapped article fill');
        assertEvidence(facts.flat.fill === facts.canvas.fill && facts.flat.shadow === 'none' &&
          facts.card.shadow.endsWith(source.card.shadow) && contrast(color(facts.card.ink), color(facts.card.fill)) >= 4.5 &&
          facts.card.radius === source.card.radius && facts.card.border.startsWith('0px none') &&
          JSON.stringify(facts.card.box) === JSON.stringify(source.card.box), 'wrapped-card-preservation',
        { flatControl: true, authoredShadow: true, readableInk: true, unchangedGeometry: true }, facts);
        const [x, y] = facts.card.box;
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
        const image = decodeScreenshotPng(Buffer.from(data, 'base64'));
        const pixel = dx => {
          const offset = ((Math.floor(y) + 24) * image.width + Math.ceil(x) + dx) * 4;
          return [...image.pixels.subarray(offset, offset + 3), 1];
        };
        const pixelRatio = contrast(pixel(12), pixel(-10));
        assertEvidence(pixelRatio >= 1.18, 'wrapped-card-pixel-step', { minimum: 1.18 }, { actual: pixelRatio });
        const edgeRatio = contrast(pixel(0), pixel(12));
        if (level === 'off') offEdge = edgeRatio;
        else assertEvidence(edgeRatio > offEdge + .1, 'wrapped-card-pixel-emphasis', { greaterThan: offEdge + .1 }, { edgeRatio });
        await page.evaluate("document.querySelector('#author').focus(); document.querySelector('#card').classList.toggle('resample')");
        await settled(read, f => f.card.fill === facts.card.fill && f.card.shadow === facts.card.shadow, theme + ' wrapped article resample');
        await page.evaluate("document.querySelector('#author').blur()");
        results.push({ case: 'wrapped-article-card', theme, level, contrast: ratio(facts), pixelRatio, edgeRatio, passed: true });
      }
    }
  });
  await runCase('recovery-form-card', async () => {
    const url = server.base + '/fixtures/diagnostics/autodetect-recovery-form.html';
    await browser.rule(url, 'source');
    await page.send('Page.navigate', { url });
    await until(() => page.evaluate("document.readyState === 'complete' && Boolean(document.getElementById('card'))"),
      'recovery form fixture');
    const read = () => page.evaluate(`(() => {
      const card = document.getElementById('card'), s = getComputedStyle(card), b = card.getBoundingClientRect();
      return { fill: s.backgroundColor, ink: s.color, shadow: s.boxShadow, radius: s.borderRadius,
        border: s.borderTopWidth, box: [b.x, b.y, b.width, b.height],
        canvas: getComputedStyle(document.getElementById('canvas')).backgroundColor };
    })()`);
    const source = await sourcePaint(read, 'recovery form');
    assert.equal(source.fill, 'rgb(255, 255, 255)');
    assert.equal(source.canvas, source.fill);
    assert.equal(source.shadow, 'rgba(0, 0, 0, 0.15) 0px 4px 12px 0px');
    assert.equal(source.radius, '8px');
    const measured = facts => contrast(color(facts.fill), color(facts.canvas));
    for (const theme of ['chromium', 'soft', 'contrast']) {
      let offEdge, offFill;
      for (const level of ['off', 'maximum']) {
        await browser.rule(url, theme, level);
        const facts = await settled(read, f => measured(f) >= 1.18 && f.shadow.endsWith(source.shadow), theme + ' elevated recovery form');
        assert.deepEqual(facts.box, source.box);
        assert.equal(facts.radius, source.radius);
        assert.equal(facts.border, source.border);
        assert.ok(contrast(color(facts.ink), color(facts.fill)) >= 4.5);
        const [x, y] = facts.box;
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
        const image = decodeScreenshotPng(Buffer.from(data, 'base64'));
        const pixel = dx => {
          const offset = ((Math.floor(y) + 18) * image.width + Math.ceil(x) + dx) * 4;
          return [...image.pixels.subarray(offset, offset + 3), 1];
        };
        const pixelRatio = contrast(pixel(15), pixel(-20));
        const edgeRatio = contrast(pixel(0), pixel(15));
        assert.ok(pixelRatio >= 1.18, theme + ' recovery card pixel contrast: ' + pixelRatio);
        if (level === 'off') { offEdge = edgeRatio; offFill = facts.fill; }
        else {
          assert.equal(facts.fill, offFill);
          assert.ok(edgeRatio > offEdge + .1, theme + ' recovery card Maximum edge: ' + edgeRatio);
        }
        await page.evaluate("document.querySelector('input[type=email]').focus()");
        await settled(read, f => f.fill === facts.fill, theme + ' focused form retains surface');
        await page.evaluate("document.querySelector('input[type=email]').blur(); document.body.classList.add('flat')");
        await settled(read, f => f.shadow === 'none' && (theme !== 'chromium' || f.fill === f.canvas),
          theme + ' flat form keeps its palette behavior');
        await page.evaluate("document.body.classList.remove('flat')");
        await settled(read, f => f.fill === facts.fill && f.shadow === facts.shadow, theme + ' recovery form resampled');
        results.push({ case: 'recovery-form-card', theme, level, pixelRatio, edgeRatio, passed: true });
      }
    }
    await browser.rule(url, 'source');
    await settled(read, f => f.fill === source.fill && f.shadow === source.shadow, 'authored recovery form restored');
  });
  await runCase('clipped-heading-panel', async () => {
  const bannerUrl=server.base+'/fixtures/diagnostics/clipped-heading-panel.html';
  await page.send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await browser.rule(bannerUrl,'source');await page.send('Page.navigate',{url:bannerUrl});
  await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'clipped heading banner');
  const readBanner=()=>page.evaluate("(()=>Object.fromEntries(['banner','artwork','transparent','square','framed'].map(id=>{const e=document.querySelector('[data-audit-id='+id+']'),s=getComputedStyle(e),r=e.getBoundingClientRect();return[id,{box:[r.width,r.height],radius:s.borderRadius,image:s.backgroundImage,background:s.backgroundColor,outline:s.outlineStyle,ink:s.outlineColor,width:s.outlineWidth,offset:s.outlineOffset,headings:[...e.querySelectorAll('h1,h2')].map(h=>getComputedStyle(h).backgroundColor)}]})))()");
  const bannerSource=await readBanner();
  if(!bannerSource.banner.image.includes('banner-pattern.svg')||bannerSource.banner.outline!=='none')throw Error('Banner source context mismatch');
  for(const theme of ['chromium','soft','contrast']){let previous=1;for(const level of ['off','very-low','low','medium','high','maximum']){
    await browser.rule(bannerUrl,theme,level);
    await until(async()=>{const f=(await readBanner()).banner;return level==='off'?f.outline==='none':f.outline==='solid'&&contrast(color(f.ink),color(f.background))>previous+.05;},theme+' clipped panel emphasis');
    const facts=await readBanner(),panel=facts.banner;
    if(panel.headings.some(bg=>color(bg)[3]!==0))throw Error('Banner heading acquired a manufactured backing: '+theme);
    if(level==='high'&&contrast(color(panel.ink),color(panel.background))<previous*1.4)throw Error('High banner emphasis is too close to Medium');
    if(level!=='off'){previous=contrast(color(panel.ink),color(panel.background));if(parseFloat(panel.offset)!==-parseFloat(panel.width))throw Error('Banner edge is not inward');}
    for(const id of Object.keys(facts)){
      if(JSON.stringify(facts[id].box)!==JSON.stringify(bannerSource[id].box)||facts[id].radius!==bannerSource[id].radius||facts[id].image!==bannerSource[id].image)throw Error('Banner geometry or background changed: '+id);
      if(id!=='banner'&&facts[id].outline!=='none')throw Error('Panel outline leaked into negative: '+id);
    }
    await page.evaluate("document.querySelector('[data-audit-id=banner]').classList.toggle('resample');scrollTo(0,40);scrollTo(0,0)");
    await until(async()=>{const f=(await readBanner()).banner;return f.outline===panel.outline&&f.ink===panel.ink&&f.width===panel.width;},theme+' stable banner edge');
    results.push({case:'clipped-heading-panel',theme,level,edgeContrast:previous,passed:true});
  }}
  await page.send('Emulation.setDeviceMetricsOverride',{width:1000,height:1000,deviceScaleFactor:1,mobile:false});
  const formUrl=server.base+'/fixtures/diagnostics/spring-auth-panel.html';
  await browser.rule(formUrl,'source');await page.send('Page.navigate',{url:formUrl});
  await until(()=>page.evaluate("document.documentElement.dataset.fixtureReady==='yes'"),'filter shadow form');
  const readForm=()=>page.evaluate("(()=>Object.fromEntries(['canvas','form-panel','illustration','mixed','colored','flat-canvas','ambiguous-canvas'].map(id=>{const e=document.querySelector('[data-audit-id='+id+']'),s=getComputedStyle(e),r=e.getBoundingClientRect();return[id,{background:s.backgroundColor,filter:s.filter,shadow:s.boxShadow,box:[r.width,r.height],radius:s.borderRadius}]})))()");
  const readFields=()=>page.evaluate("(()=>Object.fromEntries(['email','reserved-field','status-field','readable-field'].map(id=>{const e=document.getElementById(id),s=getComputedStyle(e),r=e.getBoundingClientRect();return[id,{background:s.backgroundColor,border:s.borderTopColor,width:s.borderTopWidth,style:s.borderTopStyle,box:[r.width,r.height],outlineStyle:s.outlineStyle}]})))()");
  const formSource=await readForm(),fieldSource=await readFields();
  await page.evaluate("document.documentElement.style.colorScheme='dark'");
  await until(async()=>color((await readFields()).email.background).slice(0,3).every(v=>v<100)&&await page.evaluate("!document.getElementById('email').getAnimations().some(a=>a.playState==='running')"),'native dark input backing');
  const nativeFieldBackground=(await readFields()).email.background;
  await page.evaluate("document.documentElement.style.removeProperty('color-scheme')");
  await until(async()=> (await readFields()).email.background===fieldSource.email.background,'source input backing restored');
  for(const theme of ['chromium','soft','contrast']) { let previousEdge=1; for(const level of ['off','very-low','low','medium','high','maximum']) {
    await browser.rule(formUrl,theme,level);
    await until(async()=>{const f=await readForm();return f['form-panel'].filter===formSource['form-panel'].filter&&contrast(color(f['form-panel'].background),color(f.canvas.background))>=1.16&&contrast(color(f['form-panel'].background),color(f.canvas.background))<=1.24&&(level==='off'?f['form-panel'].shadow==='none':f['form-panel'].shadow.includes('inset')&&contrast(color(f['form-panel'].shadow.match(/rgba?\([^)]+\)/)?.[0]),color(f['form-panel'].background))>previousEdge+.05);},theme+' separated form surface');
    const facts=await readForm(),panel=facts['form-panel'];
    await page.evaluate("document.getElementById('email').focus()");
    await until(async()=> (await readFields()).email.outlineStyle!=='none',theme+' native field handoff');
    await page.evaluate("document.getElementById('email').blur()");
    await until(async()=>{const f=await readFields();const ratio=contrast(color(f.email.border),color(f.email.background));return (theme!=='chromium'||f.email.background===nativeFieldBackground)&&f.email.style==='solid'&&ratio>=(theme==='contrast'?3:2.5)&&(theme!=='chromium'||level!=='off'||ratio<3.2);},theme+' readable inset field').catch(async e=>{throw Error(e.message+' native='+nativeFieldBackground+' actual='+JSON.stringify((await readFields()).email));});
    const fields=await readFields();
    if(fields.email.width!==fieldSource.email.width||!['solid','inset'].includes(fields.email.style)||JSON.stringify(fields.email.box)!==JSON.stringify(fieldSource.email.box))throw Error('Field contrast changed border geometry');
    if(color(fields['reserved-field'].border)[3]!==0)throw Error('Transparent field reservation became painted');
    if(fields['status-field'].style!==fieldSource['status-field'].style)throw Error('Status bevel was flattened');
    if(theme==='chromium'&&fields['status-field'].border!==fieldSource['status-field'].border)throw Error('Status field ink was replaced');
    if(level==='off'){
      await until(async()=>{
      const clip=await page.evaluate("(()=>{const r=document.getElementById('email').getBoundingClientRect();return{x:Math.floor(r.x+scrollX)-4,y:Math.floor(r.y+scrollY)-4,width:Math.ceil(r.width)+8,height:Math.ceil(r.height)+8,scale:1}})()");
      const {data}=await page.send('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
      const samples=await page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${data}';await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);const at=(a,b)=>[...x.getImageData(a,b,1,1).data.slice(0,3),1];return{fill:at(12,c.height>>1),edges:[Array.from({length:8},(_,n)=>at(c.width>>1,n)),Array.from({length:8},(_,n)=>at(c.width>>1,c.height-1-n)),Array.from({length:8},(_,n)=>at(n,c.height>>1)),Array.from({length:8},(_,n)=>at(c.width-1-n,c.height>>1))]}})()`);
      const pixelContrasts=samples.edges.map(edge=>Math.max(...edge.map(ink=>contrast(ink,samples.fill))));
      return pixelContrasts.every(r=>r>=(theme==='contrast'?2.95:2.45));
      },theme+' rendered field border pixels');
      await page.evaluate("document.getElementById('email').focus()");
      await until(async()=> (await readFields()).email.outlineStyle!=='none',theme+' field focus feedback');
      await page.evaluate("document.getElementById('email').blur()");
      await until(async()=>{const f=await readFields();return f.email.border===fields.email.border;},theme+' field blur repair').catch(async e=>{throw Error(e.message+' before='+JSON.stringify(fields.email)+' after='+JSON.stringify((await readFields()).email));});
    }

    if(level!=='off'){const edge=color(panel.shadow.match(/rgba?\([^)]+\)/)[0]);previousEdge=contrast(edge,color(panel.background));if(previousEdge<1.5)throw Error('Form emphasis lacks separation');}
    for(const id of Object.keys(facts))if(JSON.stringify(facts[id].box)!==JSON.stringify(formSource[id].box)||facts[id].radius!==formSource[id].radius)throw Error('Form panel geometry changed');
    const geometry=s=>s.replace(/rgba?\([^)]+\)/g,'INK');
    if(geometry(panel.filter)!==geometry(formSource['form-panel'].filter))throw Error('Filter shadow geometry changed');
    if(panel.filter!==formSource['form-panel'].filter)throw Error('Tonal elevation changed the authored filter');
    if(color(facts.canvas.background).slice(0,3).some((v,i)=>v<=color(panel.background)[i]))throw Error('Form canvas must be lighter than the panel');
    if(facts['flat-canvas'].background!==facts['ambiguous-canvas'].background||facts['flat-canvas'].background===facts.canvas.background)throw Error('Canvas inference leaked into a flat or ambiguous layout');
    for(const id of ['illustration','mixed','colored'])if(facts[id].filter!==formSource[id].filter)throw Error('Unsupported/non-form filter changed: '+id);
    await page.evaluate("document.querySelector('[data-audit-id=form-panel]').classList.toggle('resample');scrollTo(0,40);scrollTo(0,0)");
    await page.evaluate('new Promise(r=>setTimeout(r,200))');
    const again=await readForm();if(again['form-panel'].background!==panel.background||again['form-panel'].filter!==panel.filter)throw Error('Form shadow resampling changed paint');
    results.push({case:'headed-form-filter-surface',theme,level,contrast:contrast(color(panel.background),color(facts.canvas.background)),filter:panel.filter,edgeContrast:previousEdge,passed:true});
  }}
  const cardsUrl = server.base + '/fixtures/scroll-banner.html';
  await browser.rule(cardsUrl, 'source'); await page.send('Page.navigate', { url: cardsUrl });
  await until(() => page.evaluate("document.querySelectorAll('article').length===240"), 'static article cards');
  const dimensions = await page.evaluate("(()=>{const r=document.querySelector('article').getBoundingClientRect();return[r.width,r.height]})()");
  for (const theme of ['chromium', 'soft', 'contrast']) {
    await browser.rule(cardsUrl, theme, 'off'); await page.evaluate('new Promise(r=>setTimeout(r,200))');
    const facts = await page.evaluate("(()=>{const e=document.querySelector('article'),r=e.getBoundingClientRect();return{card:getComputedStyle(e).backgroundColor,page:getComputedStyle(document.body).backgroundColor,size:[r.width,r.height]}})()");
    if (contrast(color(facts.card), color(facts.page)) < 1.2 || facts.size.some((v,i)=>Math.abs(v-dimensions[i])>.05)) throw Error('Card/page surfaces are indistinct or geometry changed: ' + theme);
    results.push({ case: 'article-page-surface-separation', theme, passed: true, ...facts });
  }
  });
  assertEvidence(results.length === selection.expectedResults && caseExecutions.length === selection.units.length, 'selection-result-inventory', {results:selection.expectedResults,units:selection.units.length}, {results:results.length,units:caseExecutions.length}, {caseId:'selection'});
  const summary = {selection,caseExecutions,groups:selected,elapsedMs:Math.round(performance.now()-started),results,environment};
  await writeFile(path.join(runDirectory, 'results.json'), JSON.stringify(summary, null, 2));
  await writeFile(path.join(directory, 'shared-rendering-checks'+(selection.mode==='full'?'':selection.mode==='cases'?'-cases':'-'+selected.join('-'))+'.json'), JSON.stringify(summary, null, 2));
  outcome = 'passed';
  console.log(`Shared rendering checks passed: ${results.length} theme/case combinations; scope: ${selection.mode}; groups: ${selected.join(", ")}. See the JSON report for exact cases.`);
} catch (error) {
  primaryError = error;
  try {
    if (page) {
      try { environment.failureRendererIdentity = compareRendererIdentity(environment.expectedRendererIdentity, await browser.rendererIdentity(page)); }
      catch { environment.failureRendererIdentity = {status:'unavailable',reason:'browser-unavailable'}; }
    }
    await metrics.measure('failure-evidence', () => writeFailureEvidence({ directory: runDirectory, page, base: server?.base, error,
      context: evidenceContext, results, environment }));
    console.error('Failure evidence: ' + runDirectory);
  } catch { console.error('Failure evidence could not be completed: ' + runDirectory); }
  throw error;

} finally {
  const cleanupDetails = primaryError?.cleanup ? { browser: primaryError.cleanup } : {};
  let cleanupError = primaryError?.cleanup?.status === 'incomplete' ? Error('Browser startup cleanup incomplete') : undefined;
  for (const [phase, resource] of [['browser-cleanup', browser], ['server-cleanup', server]]) {
    if (!resource) continue;
    try {
      const result = await metrics.measure(phase, () => resource === browser ? closeBrowser(browser) : resource.close());
      cleanupDetails[resource === browser ? 'browser' : 'server'] = result ?? { status: 'complete' };
    } catch (error) {
      cleanupDetails[resource === browser ? 'browser' : 'server'] = error.cleanup ?? { status: 'incomplete', error: error.message };
      cleanupError ??= error; outcome = 'failed';
    }
  }
  if(abortRequested)outcome='aborted';
  try { await writeFile(path.join(runDirectory, 'run.json'), JSON.stringify({status:outcome,environment,completedResults:results.length,cleanup:cleanupError?'incomplete':'complete',cleanupDetails,abortReason,failureSignature:failureSignature(primaryError,evidenceContext.caseId)},null,2)); }
  catch (error) { cleanupError ??= error; outcome = 'failed'; }
  if(abortRequested)outcome='aborted';
  finishRun(outcome);
  if(process.connected){
    process.removeListener('disconnect',parentDisconnected);
    await new Promise(resolve=>{process.send({type:'shared-run-finished',status:outcome,cleanup:cleanupError?'incomplete':'complete'},()=>{if(process.connected)process.disconnect();resolve();});});
  }
  clearTimeout(abortDeadline);
  process.removeListener('message',abortMessage); process.removeListener('disconnect',parentDisconnected);
  if (cleanupError && !primaryError) throw cleanupError;
}
