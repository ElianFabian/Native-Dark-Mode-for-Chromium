// Opt-in streamed first-wheel workload for the dynamic catalogue.
(function install() {
  document.body.insertAdjacentHTML('beforeend', `<style>#notice,#control{position:fixed;right:12px;top:12px;width:160px;height:32px;background:white;color:#222}
#notice{visibility:hidden}#control{top:52px}.grid .tile{height:40px}</style><style id="changing"></style>
<div id="notice">New notice</div><div id="control">Independent control</div>`);
  const sheet = document.querySelector('#changing');
  const options = new URLSearchParams(location.search);
  const denseLookahead = options.has('denselookahead');
  if (denseLookahead) {
    // The fixed route ends at 420 px. This band is within the stock lookahead
    // and stays beyond both the viewport and the short lookahead on the route.
    const band = document.createElement('section');
    const paint = document.createElement('style');
    paint.textContent = '#dense-lookahead>div{background:#e8e8e8}';
    sheet.before(paint);
    band.id = 'dense-lookahead';
    band.style.cssText = 'position:absolute;top:1790px;left:365px;width:950px;height:160px;' +
      'display:grid;grid-template-columns:repeat(48,1fr);grid-template-rows:repeat(20,1fr);gap:1px';
    document.body.append(band);
    for (let i=0;i<960;i++) band.append(document.createElement('div'));
  }
  const notice = document.querySelector('#notice'), control = document.querySelector('#control');
  const tile = document.querySelector('.tile');
  const paint = element => {
    const style = getComputedStyle(element), rect = element.getBoundingClientRect();
    return [style.backgroundColor,style.color,style.visibility,rect.width,rect.height];
  };
  const facts = () => [paint(notice),paint(control),paint(tile)];
  const enteringTile = () => [...document.querySelectorAll('.tile')].find(node => {
    const top = node.getBoundingClientRect().top;
    return top >= innerHeight && top < innerHeight + 360;
  });
  const plainTextControls = options.has('plain-text-controls');
  if (plainTextControls) {
    document.body.insertAdjacentHTML('beforeend', `<style>
      .plain-text-controls>div{background:white}
      .plain-text-generated p::before{content:"";display:inline-block;width:10px;height:10px;background:#aeb8c7}
      .plain-text-framed p{border:1px solid #bbb;box-shadow:0 0 2px #aaa}
      </style><section class="plain-text-controls">
      <div><h2>Plain heading</h2><p>Plain paragraph</p></div>
      <div class="plain-text-generated"><p>Generated marker</p></div>
      <div class="plain-text-framed"><p>Framed label</p></div>
      <div><a href="#control"><p>Linked label</p></a></div>
      </section>`);
  }
  const revealTrace = options.has('revealtrace');
  let locator;
  if (revealTrace) {
    // A bitmap in the page margin identifies the tile in compositor captures,
    // independently of rAF and compositor-thread scroll positions.
    const rect = enteringTile().getBoundingClientRect();
    locator = document.createElement('canvas');
    locator.width = 20;
    locator.height = rect.height;
    locator.style.cssText = 'position:absolute;left:4px;pointer-events:none;top:'+rect.top+'px';
    const context = locator.getContext('2d');
    context.fillStyle = '#ff00ff';
    context.fillRect(0,0,locator.width,locator.height);
    document.body.append(locator);
  }
  window.wheelProbe = {
    facts,
    arm(edit, delayIdle) {
      const before = facts();
      assertAtTop();
      const entering = enteringTile();
      if (!entering) throw Error('Missing below-fold tile');
      if (plainTextControls) {
        const label = [...document.querySelectorAll('.card h2')].find(element=>{
          const top = element.getBoundingClientRect().top;
          return top>=innerHeight+8 && top<innerHeight+365;
        });
        if (!label) throw Error('Missing below-fold heading');
        let revealed;
        const labelPaint = (element, pseudo) => {
          const style = getComputedStyle(element,pseudo);
          return [style.color,style.webkitTextFillColor,style.backgroundColor,style.borderTopColor,style.boxShadow];
        };
        this.textReveal = () => revealed;
        this.textSettled = () => ({
          entering:labelPaint(label),
          controls:[...document.querySelectorAll('.plain-text-controls h2,.plain-text-controls p')]
            .map(element=>[labelPaint(element),labelPaint(element,'::before')])
        });
        function checkTextReveal() {
          if (label.getBoundingClientRect().top<innerHeight) revealed = labelPaint(label);
          else requestAnimationFrame(checkTextReveal);
        }
        requestAnimationFrame(checkTextReveal);
      }
      if (revealTrace) {
        const r = entering.getBoundingClientRect(), m = locator.getBoundingClientRect();
        if (Math.abs(r.top-m.top)>1 || Math.abs(r.height-m.height)>1 || m.right>=r.left) throw Error('Misaligned tile locator');
        this.target = {x:r.x,width:r.width,top:r.top,height:r.height,viewport:[innerWidth,innerHeight],before:paint(entering)[0]};
        entering.dispatchEvent(new Event('wheel-research-target',{bubbles:true}));
      }
      this.enteredPaint = () => paint(entering);
      if (delayIdle) document.dispatchEvent(new Event('ndm-research-delay-idle'));
      performance.mark('wheel-arm');
      if (edit) {
        const noticePaint = '#notice{visibility:visible;background:#f4dab5;color:#53230c}';
        if (denseLookahead) {
          sheet.sheet.insertRule(noticePaint,0);
          sheet.sheet.insertRule('.grid .tile,#dense-lookahead>div{background:#a4b9aa}',1);
          document.dispatchEvent(new Event('ndm-dense-refresh'));
        } else sheet.textContent = noticePaint+'.grid .tile{background:#a4b9aa}';
      }
      const result = {before, firstEditFrame:null, movement:null, readyState:document.readyState};
      this.result = result;
      function checkReveal() {
        if (entering.getBoundingClientRect().top < innerHeight) {
          result.firstReveal = paint(entering);
          if (revealTrace) performance.mark('ndm-tile:reveal:'+result.firstReveal[0]);
          requestAnimationFrame(() => { result.nextReveal = paint(entering);
            if (revealTrace) performance.mark('ndm-tile:following:'+result.nextReveal[0]);
          });
        }
        else requestAnimationFrame(checkReveal);
      }
      requestAnimationFrame(checkReveal);
      // Queue after the stylesheet mutation observer has requested its refresh.
      queueMicrotask(() => requestAnimationFrame(() => { result.firstEditFrame = facts(); }));
      addEventListener('scroll', () => {
        performance.mark('wheel-observed');
        result.movement = {y:scrollY, paint:facts()};
      }, {passive:true, once:true});
    }
  };
  function assertAtTop() { if (scrollY !== 0) throw Error('Not the first scroll'); }
  if (options.has('scopeaudit')) {
    const zone = document.createElement('aside');
    zone.id = 'scope-zone';
    zone.innerHTML = '<div id="scope-parent"><span>Inherited label</span></div>' +
      '<div id="scope-frame" role="listitem">Generated edge</div><div id="scope-independent">Independent label</div>';
    document.body.append(zone);
    const base = document.createElement('style');
    base.textContent = '#scope-zone{position:fixed;top:100px;right:12px;background:white;color:#222}' +
      '#scope-parent{color:#a10b32}#scope-frame{position:relative}' +
      '#scope-frame::before{content:"";position:absolute;inset:0;border:2px solid transparent}';
    document.head.append(base);
    const ink = '#scope-parent{color:#2157a1}', frame = '#scope-frame::before{border-right-color:#526789}';
    window.scopeControl = {
      edit(kind) {
        if (kind === 'silent') base.sheet.insertRule('#scope-independent{color:#e91f58}',base.sheet.cssRules.length);
        if (kind === 'mixed') document.documentElement.classList.toggle('scope-mixed');
        const rules = {warm:'#notice{visibility:visible}', inherit:ink, generated:ink+frame,
          removed:ink, mixed:frame, grouped:'@media(min-width:1px){'+ink+'}', reset:ink, silent:ink+frame};
        sheet.textContent = rules[kind];
      },
      paint() {
        return [getComputedStyle(zone.querySelector('span')).color,
          getComputedStyle(zone.querySelector('#scope-frame'),'::before').borderRightColor,
          getComputedStyle(zone.querySelector('#scope-independent')).color, getComputedStyle(notice).visibility,
          getComputedStyle(document.querySelector('h1')).color];
      }
    };
  }
})();
