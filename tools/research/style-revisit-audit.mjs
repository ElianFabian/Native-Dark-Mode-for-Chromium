// Record and compare candidate cross-document style keys without reusing paint.
import assert from 'node:assert/strict';

function createStyleRevisitAudit() {
  const seen = {full:new WeakSet(),idle:new WeakSet()};
  const inspections = new WeakMap();
  const classifiers = new WeakMap();
  const surfaceInputs = new WeakMap();
  const labelInputs = new WeakMap();
  const entries = [];
  const pure = new Map();
  const reportedProperties = ['color','-webkit-text-fill-color','background-color','background-image',
    'box-shadow','outline-color','border-top-color','border-right-color','border-bottom-color',
    'border-left-color','filter','fill','stroke','opacity'];
  const inputNames = ['resolved source background','initial surface','card surface','artwork backing',
    'icon mask','image label rules','separator rules','expander rules','label image source',
    'label crop','label sampled colors','label ink and contrast policy'];
  let capped = 0;
  let collecting = true;

  function record(kind,element,signature,paint,style) {
    if (!collecting || seen[kind].has(element) || element instanceof HTMLImageElement) return;
    if (entries.length>=4096) {
      capped++;
      return;
    }
    seen[kind].add(element);
    const started = performance.now();
    // This intentionally omits generated layers and ancestor context so the
    // audit can expose what a cheaper validation read would miss.
    const short = JSON.stringify([kind,element.localName,element.parentElement?.localName,
      element.getAttribute('class'),element.getAttribute('style'),element.getAttribute('role'),
      style.color,style.webkitTextFillColor,style.backgroundColor]);
    const shortMs = performance.now()-started;
    const beforeContext = performance.now();
    const state = Boolean(element.closest(':disabled,[aria-disabled="true"]'));
    const contextMs = performance.now()-beforeContext;
    const exact = JSON.stringify([kind,element.localName,signature]);
    const declarations = (paint?.declarations ?? '').split(';').map(value=>value.trimStart());
    const properties = reportedProperties.map(name => declarations.filter(value=>value.startsWith(name+':')).join(';'));
    const label = labelInputs.get(element);
    const overlays = label?.overlays ?? [];
    entries.push({kind,short,shortMs,exact,context:JSON.stringify([exact,state]),contextMs,
      paint:JSON.stringify(paint ?? null),
      components:[...properties,JSON.stringify(paint?.transition ?? null),JSON.stringify(paint?.pseudoStyles ?? [])],
      inputs:[...(surfaceInputs.get(element) ?? Array(8).fill(null)),overlays.map(row=>row.source),
        overlays.map(row=>row.crop),overlays.map(row=>row.sample),label?.policy].map(value=>JSON.stringify(value ?? null)),
      labelState:overlays.map(row=>row.state).join('+') || 'no overlay',
      inspectMs:inspections.get(element) ?? 0,classifierMs:classifiers.get(element) ?? 0});
  }

  async function read(offset) {
    collecting = false;
    const encoder = new TextEncoder();
    const digest = async value => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value)))));
    const results = [];
    const snapshot = entries.slice(offset,offset+256);
    for (let i=0;i<snapshot.length;i+=64) {
      results.push(...await Promise.all(snapshot.slice(i,i+64).map(async row=>{
        const [exact,short,context,paint,components,inputs] = await Promise.all([
          digest(row.exact),digest(row.short),digest(row.context),digest(row.paint),
          Promise.all(row.components.map(digest)),Promise.all(row.inputs.map(digest))]);
        return {kind:row.kind,exact,short,context,paint,components,inputs,labelState:row.labelState,shortMs:row.shortMs,contextMs:row.contextMs,
          inspectMs:row.inspectMs,classifierMs:row.classifierMs};
      })));
    }
    const calculations = {};
    for (const [name,rows] of offset===0 ? pure : []) {
      calculations[name] = await Promise.all([...rows].map(async ([key,row])=>({
        key:await digest(key),result:await digest(row.result),calls:row.calls,ms:row.ms,firstMs:row.firstMs,keyMs:row.keyMs
      })));
    }
    return {entries:results,total:entries.length,capped,calculations,inputNames,
      componentNames:[...reportedProperties,'transition','generated rules']};
  }

  return {
    record,read,
    recordSurface(element,...inputs) {
      if (collecting) surfaceInputs.set(element,inputs);
    },
    beginOverlay(element,source) {
      if (!collecting) return;
      const label = labelInputs.get(element) ?? {overlays:[]};
      labelInputs.set(element,label);
      const row = {source,crop:[],sample:null,state:'image incomplete'};
      label.overlays.push(row);
      return row;
    },
    recordLabelPolicy(element,authored,clip,fontSize,fontWeight,minimum,allowBacking) {
      if (!collecting) return;
      const label = labelInputs.get(element) ?? {overlays:[]};
      labelInputs.set(element,label);
      label.policy = [authored,clip,fontSize,fontWeight,minimum,allowBacking];
    },
    inspect(element,run) {
      const start = performance.now();
      const paint = run();
      inspections.set(element,performance.now()-start);
      return paint;
    },
    classify(element,run) {
      surfaceInputs.delete(element);
      labelInputs.delete(element);
      const start = performance.now();
      const paint = run();
      classifiers.set(element,performance.now()-start);
      return paint;
    },
    calculate(name,args,run) {
      if (!collecting) return run();
      const rows = pure.get(name) ?? new Map();
      pure.set(name,rows);
      const startKey = performance.now();
      const key = JSON.stringify(args);
      const previous = rows.get(key);
      const start = performance.now();
      const result = run();
      const elapsed = performance.now()-start;
      const output = JSON.stringify(result);
      if (previous) {
        if (previous.result!==output) throw Error(name+' changed output for identical inputs');
        previous.calls++;
        previous.ms += elapsed;
        previous.keyMs += start-startKey;
      } else if (rows.size<4096) {
        rows.set(key,{result:output,calls:1,ms:elapsed,firstMs:elapsed,keyMs:start-startKey});
      }
      return result;
    }
  };
}

function instrumentOverlay(source) {
  const start = source.indexOf('  function overlayColors(element, image, placement) {');
  const end = source.indexOf('  function imageLabelPaint(',start);
  assert.ok(start>=0 && end>start,'Overlay instrumentation requires the overlay sampler');
  let code = source.slice(start,end);
  const replace = (from,to) => {
    assert.equal(code.split(from).length,2,from);
    code = code.replace(from,to);
  };
  replace('const source = image.currentSrc;','const source = image.currentSrc;\n    const trace = styleRevisitAudit.beginOverlay(element,source);');
  replace('forgetSample(element);','if (trace) trace.state = "outside sampling area";\n        forgetSample(element);');
  replace('if (!sample.pixels) return null;',[
    'if (trace) trace.state = sample.pixels === undefined ? "thumbnail pending" :',
    '      sample.pixels ? "placement unsupported" : "thumbnail unavailable";',
    '    if (!sample.pixels) return null;'
  ].join('\n'));
  replace('const range = document.createRange();','if (trace) trace.state = "crop rejected";\n    const range = document.createRange();');
  replace('for (let y = y0; y < y1; y++) {','if (trace) trace.crop.push([x0,x1,y0,y1]);\n          for (let y = y0; y < y1; y++) {');
  replace('return colors.size ? {','const result = colors.size ? {');
  replace("method: 'weighted-word-bounds' } : null;",[
    "method: 'weighted-word-bounds' } : null;",
    '    if (trace) {',
    '      trace.state = result ? "sampled" : "empty crop";',
    '      trace.sample = result && [result.colors,result.weights];',
    '    }',
    '    return result;'
  ].join('\n'));
  const paint = 'function sampledImageLabelPaint(element, style, sampled, minimum, allowBacking) {\n    const authored = originalImageLabelInk(element,style);';
  assert.equal(source.split(paint).length,2,paint);
  return (source.slice(0,start)+code+source.slice(end)).replace(paint,paint+
    '\n    styleRevisitAudit.recordLabelPolicy(element,authored,style.backgroundClip,style.fontSize,style.fontWeight,minimum,allowBacking);');
}

export function instrumentStyleRevisit(source) {
  source = instrumentOverlay(source);
  const declaration = '  function inspect(element, backdrops, switchingRenderer = false) {';
  const classifier = '  function chromiumColors(element, backdrops, switchingRenderer) {';
  const init = '  requestPreset();\n})();';
  const calculations = ['readableColor(color, backdrop, minimum = 4.5, steps = 16)',
    'perceptualHeadingColor(ink, backdrop)','chromiumBackdropShadow(shadow)'];
  for (const text of [declaration,classifier,init,...calculations.map(text=>'  function '+text+' {')]) {
    assert.equal(source.split(text).length,2,text);
  }
  source = source.replace(declaration,declaration.replace('inspect(','revisitInspect('))
    .replace(classifier,classifier.replace('chromiumColors(','revisitChromiumColors('));
  const resolveSurface = 'let surface = blendsBackgroundImage && !gradient ? null : chromiumSurfaceColor(element, style, background);';
  const resolveDeclarations = 'const fallbackControlIcon = pseudoStyles.some(([, declarations]) => declarations.includes(\'translate(-50%\'));';
  assert.equal(source.split(resolveSurface).length,2,resolveSurface);
  assert.equal(source.split(resolveDeclarations).length,2,resolveDeclarations);
  source = source.replace(resolveSurface,resolveSurface+'\n    const initialSurface = surface;')
    .replace(resolveDeclarations,resolveDeclarations+
      '\n    styleRevisitAudit.recordSurface(element,background,initialSurface,cardPaint?.surface,artwork.backing,lightIcon,imageLabel,separators,expander);');
  for (const calculation of calculations) {
    source = source.replace('  function '+calculation+' {','  function revisit_'+calculation+' {');
  }
  for (const [kind,map] of [['full','fullSignatures'],['idle','inspectSignatures']]) {
    const save = map+'.set(element, sampleSignature(element, getComputedStyle(element), signatureBackdrops));';
    assert.equal(source.split(save).length,2,save);
    source = source.replace(save,[
      '{',
      '            const authored = getComputedStyle(element);',
      '            const signature = sampleSignature(element, authored, signatureBackdrops);',
      '            '+map+'.set(element, signature);',
      '            styleRevisitAudit.record('+JSON.stringify(kind)+',element,signature,updates.at(-1)[1],authored);',
      '          }'
    ].join('\n'));
  }
  return source.replace(init,[
    '  const styleRevisitAudit = ('+createStyleRevisitAudit.toString()+')();',
    '  globalThis.readStyleRevisitAudit = styleRevisitAudit.read;',
    '  function inspect(element,backdrops,switchingRenderer) {',
    '    return styleRevisitAudit.inspect(element,()=>revisitInspect(element,backdrops,switchingRenderer));',
    '  }',
    '  function chromiumColors(element,backdrops,switchingRenderer) {',
    '    return styleRevisitAudit.classify(element,()=>revisitChromiumColors(element,backdrops,switchingRenderer));',
    '  }',
    ...calculations.map(calculation=>{
      const name = calculation.split('(')[0];
      const args = calculation.slice(name.length+1,-1).split(', ').map(arg=>arg.split(' ')[0]).join(',');
      return '  function '+calculation+' { return styleRevisitAudit.calculate('+JSON.stringify(name)+',['+args+
        '],()=>revisit_'+name+'('+args+')); }';
    }),
    init
  ].join('\n'));
}

export function compareStyleVisits(current,prior) {
  const result = {entries:current.entries.length,capped:current.capped,byPath:{},pureCalculations:{},labelStates:{}};
  for (const row of current.entries) {
    result.labelStates[row.labelState] = (result.labelStates[row.labelState] ?? 0)+1;
  }
  for (const field of ['exact','short','context']) {
    const previous = new Map();
    const within = new Map();
    for (const [rows,map] of [[prior?.entries ?? [],previous],[current.entries,within]]) {
      for (const row of rows) {
        const paints = map.get(row[field]) ?? new Map();
        const group = paints.get(row.paint);
        if (group) {
          for (const [i,input] of row.inputs.entries()) group.inputs[i].add(input);
          group.labelStates.add(row.labelState);
        } else paints.set(row.paint,{components:row.components,inputs:row.inputs.map(value=>new Set([value])),
          labelStates:new Set([row.labelState])});
        map.set(row[field],paints);
      }
    }
    for (const row of current.entries) {
      const timings = result.byPath[row.kind] ??= {};
      const stats = timings[field] ??= {observations:0,withinAmbiguous:0,absent:0,priorAmbiguous:0,
        same:0,different:0,matchedInspectMs:0,matchedClassifierMs:0,guardMs:0,changedPaint:{},changedInputs:{},labelStateChanges:{}};
      stats.observations++;
      if (field==='short') stats.guardMs += row.shortMs;
      if (field==='context') stats.guardMs += row.contextMs;
      if (within.get(row[field]).size>1) stats.withinAmbiguous++;
      const stored = previous.get(row[field]);
      if (!stored) stats.absent++;
      else if (stored.size>1) stats.priorAmbiguous++;
      else if (!stored.has(row.paint)) {
        stats.different++;
        const reference = stored.values().next().value;
        const changed = current.componentNames.filter((_,i)=>reference.components[i]!==row.components[i]);
        for (const name of changed.length ? changed : ['other']) {
          stats.changedPaint[name] = (stats.changedPaint[name] ?? 0)+1;
        }
        for (const [i,name] of current.inputNames.entries()) {
          if (!reference.inputs[i].has(row.inputs[i])) stats.changedInputs[name] = (stats.changedInputs[name] ?? 0)+1;
        }
        if (!reference.labelStates.has(row.labelState)) {
          const change = [...reference.labelStates].sort().join(' or ')+' to '+row.labelState;
          stats.labelStateChanges[change] = (stats.labelStateChanges[change] ?? 0)+1;
        }
      }
      else {
        stats.same++;
        stats.matchedInspectMs += row.inspectMs;
        stats.matchedClassifierMs += row.classifierMs;
      }
    }
  }
  for (const [name,rows] of Object.entries(current.calculations)) {
    const previous = new Map((prior?.calculations[name] ?? []).map(row=>[row.key,row.result]));
    const stats = {unique:rows.length,calls:0,ms:0,keyMs:0,firstUsesMatched:0,matchedFirstMs:0,different:0};
    for (const row of rows) {
      stats.calls += row.calls;
      stats.ms += row.ms;
      stats.keyMs += row.keyMs;
      const output = previous.get(row.key);
      if (output===row.result) {
        stats.firstUsesMatched++;
        stats.matchedFirstMs += row.firstMs;
      }
      else if (output) stats.different++;
    }
    result.pureCalculations[name] = stats;
  }
  return result;
}
