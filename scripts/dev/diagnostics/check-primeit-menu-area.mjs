import { mkdir, writeFile } from 'node:fs/promises';
import { launchBrowser, closeBrowser, until } from './browser.mjs';
import { startServer } from './server.mjs';
import { decodeScreenshotPng } from './png-pixels.mjs';
import { color, contrast } from '../../../tools/diagnostics/analysis.mjs';

await mkdir('research-artifacts', { recursive: true });
const server = await startServer(), browser = await launchBrowser();
try {
  const page = await browser.open('about:blank');
  const measure = `(() => {
    const n=document.querySelector('nav'), a=n.querySelector('[aria-current]'), b=document.getElementById('accent');
    const ns=getComputedStyle(n),as=getComputedStyle(a),bs=getComputedStyle(b),r=n.getBoundingClientRect();
    return {bg:ns.backgroundColor, ink:as.color, active:as.textDecorationLine, icon:getComputedStyle(document.getElementById('menu-icon')).fill,
      toggle:getComputedStyle(document.querySelector('#toggle > span > span')).backgroundColor,
      toggleFill:getComputedStyle(document.querySelector('#toggle')).backgroundColor,
      ghost:getComputedStyle(document.querySelector('#ghost-toggle > span > span')).backgroundColor,
      accent:bs.backgroundColor, box:[r.x,r.y,r.width,r.height], coverage:r.width*r.height/innerWidth/innerHeight};
  })()`;
  const results=[];
  const green='rgb(84, 229, 13)', toned='rgb(39, 69, 25)';
  const url=server.base+'/fixtures/diagnostics/primeit-menu-area.html';
  for(const theme of ['source','chromium']){
    const applied=theme==='chromium';
    const expected=applied?toned:green;
    await browser.rule(url, theme, 'off', undefined, theme === 'chromium');
    await page.send('Emulation.setDeviceMetricsOverride',{width:1200,height:760,deviceScaleFactor:1,mobile:false});
    await page.send('Page.navigate',{url});
    const hero=await until(()=>page.evaluate(`(() => {
      if(document.documentElement.dataset.fixtureReady!=='yes') return false;
      const e=document.getElementById('hero'),bg=getComputedStyle(e).backgroundColor,h=e.querySelector('h3');
      const style=getComputedStyle(h),box=h.getBoundingClientRect();
      return bg===${JSON.stringify(expected)}&&{bg,title:style.color,titleBacking:style.backgroundColor,
        titleEdge:[Math.floor(box.right)-6,Math.floor(box.top+box.height/2)]};
    })()`),'hero fill');
    const closed=await page.evaluate(measure);
    if (hero.titleBacking!=='rgba(0, 0, 0, 0)' || (applied && contrast(color(hero.title),color(hero.bg))<4.5) ||
        closed.toggleFill!==green || contrast(color(closed.toggle),color(closed.toggleFill))<4.5 ||
        contrast(color(closed.ghost),color(hero.bg))<4.5)
      throw Error('Hero text or menu toggle lacks contrast: '+JSON.stringify({hero,closed}));
    const heroScreenshot=await page.send('Page.captureScreenshot',{format:'png'});
    const heroImage=decodeScreenshotPng(Buffer.from(heroScreenshot.data,'base64'));
    const heroOffset=(hero.titleEdge[1]*heroImage.width+hero.titleEdge[0])*4;
    if ([...heroImage.pixels.subarray(heroOffset,heroOffset+3),1].some((channel,index)=>channel!==color(hero.bg)[index]))
      throw Error('Unexpected hero surface pixel');
    const opening=await page.evaluate(`(async()=>{
      const n=document.querySelector('nav');
      document.getElementById('toggle').click();
      const firstComputed=getComputedStyle(n).backgroundColor;
      for(let frame=0;frame<100;frame++){
        await new Promise(requestAnimationFrame);
        if(n.getBoundingClientRect().bottom>0)return {firstComputed,firstVisible:getComputedStyle(n).backgroundColor,frame};
      }
      throw Error('Menu never entered the viewport');
    })()`);
    const settled=await until(async()=>{const f=await page.evaluate(measure);return Math.abs(f.box[1])<.01&&f;},'menu settled');
    const raw=Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64');
    await writeFile('research-artifacts/primeit-menu-'+theme+'.png',raw);
    const {pixels,width}=decodeScreenshotPng(raw);
    const offset=(550*width+1050)*4;
    const pixel=[...pixels.subarray(offset,offset+3),1];
    if(pixel.some((channel,index)=>Math.abs(channel-color(settled.bg)[index])>1))throw Error('Unexpected menu surface pixel');
    if(opening.firstVisible!==expected || settled.bg!==expected || settled.accent!==green ||
        settled.active!=='underline' || contrast(color(settled.ink),pixel)<4.5 || contrast(color(settled.icon),pixel)<3 ||
        settled.toggleFill!==green || contrast(color(settled.toggle),color(settled.toggleFill))<4.5 ||
        contrast(color(settled.ghost),pixel)<4.5)
      throw Error(JSON.stringify({opening,settled}));
    results.push({theme,hero,opening,settled,pixel,contrast:contrast(color(settled.ink),pixel)});
    if(applied){
      await page.evaluate("document.querySelector('nav').classList.add('narrow')");
      const narrow=await until(async()=>{const f=await page.evaluate(measure);return f.coverage<.70&&f.bg===green&&f;},'narrow panel preserved');
      await page.send('Emulation.setDeviceMetricsOverride',{width:430,height:760,deviceScaleFactor:1,mobile:false});
      const compact=await until(async()=>{const f=await page.evaluate(measure);return f.coverage>=.70&&f.bg===settled.bg&&f;},'narrow panel after viewport resize');
      results.push({narrow,compact});
    }
  }
  await writeFile('research-artifacts/primeit-menu-area.json',JSON.stringify(results,null,2));
  console.log(JSON.stringify(results));
} finally { try { await closeBrowser(browser); } finally { await server.close(); } }
