import assert from 'node:assert/strict';

// Compare the cost ablation separately from the local exposure candidate.
// Both retain the full authored sampling path and the 16-element idle limit.
export function installCatalogueSchemeCost(source, mode) {
  assert.ok(['stock','omit','local','selector'].includes(mode));
  const omitExposure = mode==='omit';
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length,2,anchor);
    source = source.replace(anchor,()=>replacement);
  }
  const init = '  requestPreset();\n})();';
  replace(init,`  const catalogueScheme = {idleRootExposures:0, localRootExposures:0, localSchemeBatches:0,
    localSchemeTargets:0, knownLightRootExposures:0, schemeReadCount:0, schemeReadMs:0};
  globalThis.catalogueSchemeFacts = () => ({...catalogueScheme, authoredRootScheme});
  ${init.trimStart()}`);
  const idleRoot = "const scheme = rootPaint && authoredRootScheme !== 'normal' && rootPaint.getPropertyValue('color-scheme');";
  replace(idleRoot,(mode==='local' ? idleRoot.replace("authoredRootScheme !== 'normal'",
    "authoredRootScheme !== 'normal' && !(preset === 'chromium' && authoredRootScheme === 'light')") : idleRoot)+
    `\n    if (scheme) {
      catalogueScheme.idleRootExposures++;
      if (authoredRootScheme === 'light') catalogueScheme.knownLightRootExposures++;
    }`);
  const localRoot = "const scheme = rootPaint && !localScheme && rootPaint.getPropertyValue('color-scheme');";
  replace(localRoot,localRoot+`\n    if (scheme) {
      catalogueScheme.localRootExposures++;
      if (authoredRootScheme === 'light') catalogueScheme.knownLightRootExposures++;
    }`);
  if (omitExposure) {
    // Both branches must be bypassed together. Otherwise inspectLocal would
    // remove the root declaration on every batch the idle callback left alone.
    // The branch counters count pending opportunities even when disabled.
    const rootWrites = /^ *if \(scheme\) rootPaint\.(?:removeProperty|setProperty)\('color-scheme'[^\n]*\n/gm;
    assert.equal([...source.matchAll(rootWrites)].length,4,'Unexpected number of root scheme writes');
    source = source.replace(rootWrites,'');
  }
  const exposed = '    for (const element of exposed) element.setAttribute(sampleMarker, \'source-scheme\');';
  if (mode==='local') {
    replace("const localScheme = rootPaint && authoredRootScheme === 'normal';",
      "const localLight = preset === 'chromium' && authoredRootScheme === 'light';\n"+
      "    const localScheme = rootPaint && (authoredRootScheme === 'normal' || localLight);");
    const normalRule = '[${sampleMarker}~="source-scheme"] { color-scheme: normal; }';
    const lightRule = '[${sampleMarker}~="source-scheme-light"] { color-scheme: light; }';
    const end = '` : paletteCSS(palettes[next]));';
    replace(normalRule+end,normalRule+'\\n'+lightRule+end);
  }
  if (mode==='selector') {
    const rootRule = ':root { ${chromiumProbe}: yes !important; color-scheme: ${schemeOverride}; }';
    const schemeRule = ':root:where(:not([${sampleMarker}~="source-root"])) { color-scheme: ${schemeOverride}; }';
    replace(rootRule,':root { ${chromiumProbe}: yes !important; }\\n'+schemeRule);
    const rootPaint = 'const rootPaint = sheet.cssRules[0]?.style;';
    assert.equal(source.split(rootPaint).length,3);
    source = source.replaceAll(rootPaint,"const rootPaint = sheet.cssRules[preset === 'chromium' ? 1 : 0]?.style;");
    const schemeProperty = "rootPaint.getPropertyValue('color-scheme')";
    const readScheme = 'catalogueSourceRoot === undefined && '+schemeProperty;
    assert.equal(source.split(schemeProperty).length,3);
    source = source.replaceAll(schemeProperty,readScheme);
    const expose = "if (scheme) rootPaint.removeProperty('color-scheme');";
    const restore = "if (scheme) rootPaint.setProperty('color-scheme', scheme, schemePriority);";
    assert.equal(source.split(expose).length,3);
    assert.equal(source.split(restore).length,3);
    source = source.replaceAll(expose,'if (scheme) catalogueExposeRoot(rootPaint);');
    source = source.replaceAll(restore,'if (scheme) catalogueRestoreRoot(rootPaint, scheme, schemePriority);');
    replace(init,`  let catalogueSourceRoot;
  function catalogueExposeRoot(rootPaint) {
    if (preset !== 'chromium') {
      rootPaint.removeProperty('color-scheme');
      return;
    }
    const element = document.documentElement;
    catalogueSourceRoot = element.getAttribute(sampleMarker);
    element.setAttribute(sampleMarker,[catalogueSourceRoot,'source-root'].filter(Boolean).join(' '));
  }
  function catalogueRestoreRoot(rootPaint, scheme, priority) {
    if (preset !== 'chromium') {
      rootPaint.setProperty('color-scheme',scheme,priority);
      return;
    }
    const element = document.documentElement;
    if (catalogueSourceRoot === null) element.removeAttribute(sampleMarker);
    else element.setAttribute(sampleMarker,catalogueSourceRoot);
    catalogueSourceRoot = undefined;
  }
${init}`);
  }
  replace(exposed,`    if (localScheme) catalogueScheme.localSchemeBatches++;
    catalogueScheme.localSchemeTargets += exposed.length;
${omitExposure?'':mode==='local' ? exposed.replace("'source-scheme'","localLight ? 'source-scheme-light' : 'source-scheme'") : exposed}`);
  if (omitExposure) {
    // Leave the two normal-scheme checks active in both copies to record
    // eligible elements under their own computed scheme. Only the marker
    // writes are removed. Restore heading markers through the stock path.
    replace('      for (const element of exposed) element.removeAttribute(sampleMarker);','');
  }
  const fullRead = '        authoredRootScheme = getComputedStyle(document.documentElement).colorScheme;';
  assert.equal(source.split('\n'+fullRead+'\n').length,2);
  replace('\n'+fullRead+'\n',`
        const catalogueSchemeReadStarted = performance.now();
${fullRead}
        catalogueScheme.schemeReadCount++;
        catalogueScheme.schemeReadMs += performance.now() - catalogueSchemeReadStarted;
`);
  return source;
}
