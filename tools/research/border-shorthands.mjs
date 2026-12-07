// Experimental signature encoding used only in isolated renderer copies.
import assert from 'node:assert/strict';

function borderColors(style) {
  return style.borderColor || [style.borderTopColor,style.borderRightColor,style.borderBottomColor,style.borderLeftColor].join('|');
}

function borderWidths(style) {
  return style.borderWidth || [style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth].join('|');
}

export function withBorderShorthands(source) {
  const start = source.indexOf('  const generatedSignatureProperties'), end = source.indexOf('  let inspectingElement;',start);
  assert.ok(start>0 && end>start);
  let block = source.slice(start,end);
  function change(a,b) {
    assert.equal(block.split(a).length,2,a);
    block = block.replace(a,()=>b);
  }
  change("'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',", '');
  change("'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',", '');
  change('style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor,','borderColors(style),');
  change('style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth,','borderWidths(style),');
  change('generatedSignatureProperties.map(property => pseudo[property])',
    '[borderColors(pseudo), borderWidths(pseudo), ...generatedSignatureProperties.map(property => pseudo[property])]');
  return source.slice(0,start)+borderColors.toString()+'\n'+borderWidths.toString()+'\n'+block+source.slice(end);
}

// Compare equality in both directions. Different encodings need not have the same text.
function auditFields(colors,widths) {
  const host = document.createElement('div'), css = document.createElement('style');
  host.id = 'research-border-audit';
  document.body.append(host,css);
  try {
    const baseline = ['#123','#345','#567','transparent'];
    const alternatives = ['currentColor','rgb(11 22 33 / 45%)','color(display-p3 .2 .4 .6)','oklch(60% .1 210)'];
    const sides = ['Top','Right','Bottom','Left'];
    const widthsBySide = ['.8px','1.6px','2.4px','3.2px'];
    const results = [];
    for (const pseudo of ['', '::before','::after']) {
      for (const property of ['Color','Width']) {
        const forwards = new Map(), backwards = new Map(), changed = new Set();
        let checks = 0, empty = 0, fractional = false;
        const selector = '#research-border-audit'+pseudo;
        for (const zoom of [1,1.25]) {
          host.style.zoom = String(zoom);
          let baseKey;
          const patterns = [[0,0,0,0],[0,1,0,1],[0,1,2,1]];
          for (let mask=0;mask<16+patterns.length;mask++) {
            const values = mask<16 ? sides.map((_,i)=>property==='Color' ?
              (mask & (1<<i) ? alternatives[i] : baseline[i]) : (mask & (1<<i) ? widthsBySide[i] : '4px')) :
              patterns[mask-16].map(i=>(property==='Color' ? baseline : widthsBySide)[i]);
            for (const declaration of ['border-'+property.toLowerCase()+':'+values.join(' '),
              sides.map((side,i)=>'border-'+side.toLowerCase()+'-'+property.toLowerCase()+':'+values[i]).join(';')]) {
              css.textContent = selector+'{content:"";color:#315987;border:4px solid #123;'+declaration+'}';
              const style = getComputedStyle(host,pseudo || null);
              const longhands = sides.map(s=>style['border'+s+property]);
              if (property==='Width' && longhands.some(w=>!Number.isInteger(parseFloat(w)))) fractional = true;
              const key = JSON.stringify(longhands);
              const compact = property==='Color' ? colors(style) : widths(style);
              if (!style['border'+property]) empty++;
              if ((forwards.has(key) && forwards.get(key)!==compact) ||
                  (backwards.has(compact) && backwards.get(compact)!==key)) {
                throw Error('Border signature equality changed on '+selector+' '+declaration);
              }
              forwards.set(key,compact); backwards.set(compact,key);
              if (mask>0 && mask<16 && (mask & (mask-1))===0 && key!==baseKey) changed.add(mask);
              if (!mask) baseKey = key;
              checks++;
            }
          }
        }
        if (changed.size!==4 || forwards.size<16) throw Error('One-sided changes were not exercised');
        if (property==='Width' && !fractional) throw Error('No fractional computed width');
        results.push({layer:pseudo || 'element',property,checks,distinct:forwards.size,empty});
      }
    }
    const missing = {borderColor:'',borderWidth:''};
    for (const [i,side] of sides.entries()) {
      missing['border'+side+'Color']=baseline[i]; missing['border'+side+'Width']=widthsBySide[i];
    }
    if (colors(missing)!==baseline.join('|') || widths(missing)!==widthsBySide.join('|')) throw Error('Empty shorthand lost a side');
    return results;
  } finally { host.remove(); css.remove(); }
}

export const auditBorderFields = page => page.evaluate('('+auditFields.toString()+')('+borderColors.toString()+','+borderWidths.toString()+')');

export function pairedBorderRenderer(source) {
  const candidate = withBorderShorthands(source);
  const start = candidate.indexOf('function borderColors('), end = candidate.indexOf('  let inspectingElement;',start);
  const alternate = candidate.slice(start,end).replaceAll('generatedSignatureProperties','shortSignatureProperties')
    .replace('function sampleSignature(','function shortSignature(');
  const begin = source.indexOf('  const generatedSignatureProperties'), stop = source.indexOf('  let inspectingElement;',begin);
  const original = source.slice(begin,stop).replace('function sampleSignature(','function longSignature(');
  return source.slice(0,begin)+original+alternate+
    "  const borderReader = new URLSearchParams(location.search).has('borderShort') ? shortSignature : longSignature;\n"+
    "  globalThis.wheelBorderMode = borderReader === shortSignature ? 'shorthand' : 'longhand';\n"+
    '  function sampleSignature(element, style, backdrops) { return borderReader(element,style,backdrops); }\n'+source.slice(stop);
}
