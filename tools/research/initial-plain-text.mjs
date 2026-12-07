import assert from 'node:assert/strict';

export function withInitialPlainText(source, {candidate, audit}) {
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length,2,anchor);
    source = source.replace(anchor,()=>replacement);
  }
  const first = '    sampledElements.set(element, sampleGeneration);\n    const previous = inspectingElement;';
  replace(first,`    const firstPlainTextSample = preset==='chromium' && precheckEligible?.has(element) &&
      !sampledElements.has(element);
${first}`);
  const inspect = '      return preset === \'chromium\' ? chromiumColors(element, backdrops, switchingRenderer) :\n        rolesFor(element, switchingRenderer);';
  replace(inspect,`      if (firstPlainTextSample && !switchingRenderer) {
        ${audit?'plainTextAudit.first++;':''}
        const simple = initialPlainTextPaint(element, backdrops);
        if (simple!==undefined) {
          ${audit?`plainTextAudit.eligible++;
          ${candidate?`plainTextAudit.used++;
          return simple;`:`
          const ordinary = chromiumColors(element, backdrops, switchingRenderer);
          if (JSON.stringify(simple)!==JSON.stringify(ordinary)) {
            plainTextAudit.wrong++;
            if (plainTextAudit.examples.length<8)
              plainTextAudit.examples.push({tag:element.localName,simple,ordinary});
          }
          return ordinary;`}`:'return simple;'}
        }
      }
${inspect}`);
  const contrastStart = "    if ((hasText || editable) && foreground?.[3] && !imageLabel &&";
  const contrastEnd = '    const brightness = /^brightness';
  const classifier = source.indexOf('  function chromiumColors(');
  const start = source.indexOf(contrastStart,classifier);
  const end = source.indexOf(contrastEnd,start);
  assert.ok(classifier>=0 && start>classifier && end>start);
  const contrast = source.slice(start,end);
  const init = '  requestPreset();\n})();';
  replace(init,`
  ${audit?`const plainTextAudit = {first:0,eligible:0,used:0,wrong:0,examples:[],rejected:{}};
  globalThis.initialPlainTextAudit = () => plainTextAudit;
  function rejectPlainText(reason, element, style, fields) {
    const entry = plainTextAudit.rejected[reason] ??= {count:0};
    entry.count++;
    if (fields && !entry.sample)
      entry.sample = {tag:element.localName, values:Object.fromEntries(fields.map(field=>[field,style[field]]))};
    return undefined;
  }`:''}

  function initialPlainTextPaint(element, backdrops) {
    // Text-only block headings and paragraphs with a solid ordinary parent
    // stay on the same ink policy. Anything with separate paint layers or
    // interactive/disabled context continues through the general classifier.
    if (!/^(?:p|h[1-6])$/.test(element.localName)) return undefined;
    if (element.childNodes.length!==1 ||
        !textNode(element.firstChild) || element.firstChild.length>160 ||
        element.getAttributeNames().some(name=>name!==sampleMarker) ||
        element.closest(interactive+',fieldset,button,[contenteditable],[role],[disabled],[aria-disabled="true"],footer'))
      return ${audit?"rejectPlainText('structure',element)":'undefined'};
    const parent = element.parentElement;
    if (!parent || !parent.matches('article,section,div,main,body')) return ${audit?"rejectPlainText('parent',element)":'undefined'};
    const backing = authoredBackdropStyle(parent);
    const parentColor = chromiumSrgb(backing.backgroundColor);
    if (parentColor?.[3]!==1 || luminance(parentColor)<.65 || backing.backgroundImage!=='none' ||
        backing.position!=='static' || backing.mixBlendMode!=='normal' || backing.opacity!=='1' ||
        backing.filter!=='none' || backing.maskImage!=='none')
      return ${audit?"rejectPlainText('backing',element,backing,['backgroundColor','backgroundImage','position','mixBlendMode','opacity','filter','maskImage'])":'undefined'};
    const style = getComputedStyle(element);
    const foreground = chromiumSrgb(style.color);
    if (foreground?.[3]!==1 || style.color!==style.webkitTextFillColor || style.display!=='block' ||
        style.position!=='static' || style.backgroundColor!=='rgba(0, 0, 0, 0)' ||
        style.backgroundImage!=='none' || style.backgroundClip!=='border-box' ||
        style.borderStyle!=='none' || style.borderImageSource!=='none' || style.outlineStyle!=='none' ||
        style.boxShadow!=='none' || style.textShadow!=='none' || style.textDecorationLine!=='none' ||
        style.transform!=='none' || style.clipPath!=='none' || style.filter!=='none' ||
        style.maskImage!=='none' || style.mixBlendMode!=='normal' || style.opacity!=='1' ||
        style.transitionDuration!=='0s' || style.transitionDelay!=='0s' || style.animationName!=='none' ||
        style.overflowX!=='visible' || style.overflowY!=='visible')
      return ${audit?`rejectPlainText('own paint',element,style,['color','webkitTextFillColor','display','position','backgroundColor',
        'backgroundImage','backgroundClip','borderStyle','borderImageSource','outlineStyle','boxShadow','textShadow','textDecorationLine',
        'transform','clipPath','filter','maskImage','mixBlendMode','opacity','transitionDuration','transitionDelay','animationName','overflowX','overflowY'])`:'undefined'};
    for (const pseudo of ['::before','::after']) {
      const generated = getComputedStyle(element,pseudo).content;
      if (generated!=='none' && generated!=='normal') return ${audit?"rejectPlainText('generated layer',element)":'undefined'};
    }

    let color = chromiumColor(foreground, 'foreground');
    let textFill, followTextColor = false;
    const hasText = true, editable = false, imageLabel = '';
    if (color && hasImageBackdrop(element, style, backdrops.images, backdrops.solid)) color = foreground;
${contrast}
    if (!color && !textFill) return null;
    return {
      declarations: (color ? 'color: '+rgba(color)+' !important;' : '') +
        (textFill ? '-webkit-text-fill-color: '+rgba(textFill)+' !important;' :
          followTextColor ? '-webkit-text-fill-color: currentColor !important;' : ''),
      transition: null, pseudoStyles: [], textInk: textFill ?? color
    };
  }
${init}`);
  return source;
}
