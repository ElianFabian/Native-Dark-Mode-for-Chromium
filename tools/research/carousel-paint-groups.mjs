import assert from 'node:assert/strict';

export function installPaintGroupStudy(source, init, {share, audit}) {
  if (!share && !audit) return source;
  const first = source.indexOf('  function chromiumColors(');
  const last = source.indexOf('  function pointerCardHeader(', first);
  assert.ok(first >= 0 && last > first);
  let classifier = source.slice(first, last);
  function replace(text, anchor, replacement) {
    assert.equal(text.split(anchor).length, 2, anchor);
    return text.replace(anchor, () => replacement);
  }
  const entry = '    if (preserveWideGamutAction(element, style, style.backgroundColor)) return null;';
  classifier = replace(classifier, entry, entry + `
    const hasOwnBackgroundImage = style.backgroundImage !== 'none';
    const repairSeparatorEdges = Boolean(emphasizeSeparators);
    ${audit?`if (paintGroupBatch) {
      paintGroupBatch.classified++;
      paintGroupBatch[hasOwnBackgroundImage ? 'imageEligible' : 'imageIneligible']++;
      paintGroupBatch[repairSeparatorEdges ? 'separatorEligible' : 'separatorIneligible']++;
    }`:''}`);

  if (share) {
    // These routines require paint on the element itself. Child, ancestor,
    // generated-layer and inline SVG repairs use their ordinary paths.
    for (const [call, empty] of [
      ['paleSvgBackground(style.backgroundImage)','null'],
      ['fixedArtworkBackdropPaint(element, style)',"''"],
      ['paleImageVeil(element, style)','null'],
      ['illustratedLinkVeil(element, style)','null'],
      ['chromiumGradient(style, headingBackground)','null'],
      ['compactButtonBackgroundPaint(element, style, backdropFor, true)',"''"],
      ['fieldBackgroundPaint(element,style,backdropFor)',"''"]
    ]) {
      classifier = replace(classifier, call, `(hasOwnBackgroundImage ? ${call} : ${empty})`);
    }
    const glyph = `const glyph = ((hasText || select || carousel || wrappedBackgroundGlyphLabel(element, style)) &&
      elementBackgroundGlyph(element, style)) || externalSvgGlyph(element, style);`;
    classifier = replace(classifier, glyph, `const glyph = hasOwnBackgroundImage ?
      (((hasText || select || carousel || wrappedBackgroundGlyphLabel(element, style)) &&
        elementBackgroundGlyph(element, style)) || externalSvgGlyph(element, style)) : null;`);
    const filters = `(element.localName === 'i' && style.filter !== 'none' && filteredNavigationSprite(element, style, iconOutside())) ||
        compactBackgroundFilter(element, style, iconOutside())`;
    classifier = replace(classifier, filters, `(hasOwnBackgroundImage ? (${filters}) : '')`);
    const artwork = `paleRepeatingPageBackdrop(element, style) || wordmarkSpritePaint(element, style, backdropFor) || directWordmarkPaint(element, style, backdropFor)`;
    classifier = replace(classifier, artwork, `(hasOwnBackgroundImage ? (${artwork}) : '')`);
    classifier = replace(classifier, 'const intenseTile = intenseRepeatingBackdrop(element, style);',
      'const intenseTile = hasOwnBackgroundImage && intenseRepeatingBackdrop(element, style);');
    classifier = replace(classifier, '!svgBackground && style.backgroundImage.startsWith',
      'hasOwnBackgroundImage && !svgBackground && style.backgroundImage.startsWith');

    // Each of these checks returns empty at Off. In particular, avoid
    // resolving a backdrop eagerly for a check that cannot use one.
    for (const call of [
      'formPanelEdge(element, backdropFor(element))',
      'semanticSurfaceEdge(element,backdropFor(element))',
      'clippedPanelEdge(element, backdropFor(element))',
      'compositeFieldFrame(element,style,boxBorder)'
    ]) {
      classifier = replace(classifier, call, `(repairSeparatorEdges ? ${call} : '')`);
    }
  }

  source = source.slice(0, first) + classifier + source.slice(last);
  if (!audit) return source;
  const batch = '    elements = [...batch];';
  source = replace(source,batch,batch + `
    const groupAudit = preset === 'chromium' && paintGroupResults && elements.length >= 100 ?
      { targets: elements.length, classified: 0, imageEligible: 0, imageIneligible: 0,
        separatorEligible: 0, separatorIneligible: 0, comparisons: [] } : null;
    if (groupAudit) paintGroupResults.push(groupAudit);
  `);
  const comment = '        // Record only in document scans:';
  source = replace(source,'        updates.push([element, inspect(element, backdrops, switchingRenderer)]);\n' + comment, `        let paint;
        paintGroupBatch = groupAudit;
        try { paint = inspect(element, backdrops, switchingRenderer); }
        finally { paintGroupBatch = undefined; }
        updates.push([element, paint]);
        if (groupAudit) groupAudit.comparisons.push(paint ?
          [paint.declarations, paint.transition?.guard ?? '', paint.pseudoStyles] : null);
${comment}`);
  return replace(source,init,`  let paintGroupResults, paintGroupBatch;
  globalThis.settledStartStyleReadAudit = () => { paintGroupResults = []; };
  globalThis.settledFinishStyleReadAudit = () => {
    const results = paintGroupResults;
    paintGroupResults = undefined;
    return results;
  };
${init}`);
}
