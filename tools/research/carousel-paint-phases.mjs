import assert from 'node:assert/strict';

export function installPaintPhaseProbe(source, init, {properties, sampleStride = 1}) {
  assert.ok(Number.isInteger(sampleStride) && sampleStride > 0);
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, () => replacement);
  }

  const stageEdges = [
    ['  function chromiumColors(element, backdrops, switchingRenderer) {', 'basePaint', true],
    ['    const separators = chromiumSeparators(element, style, backdrops, shadow ?? style.boxShadow);', 'generatedAndControlPaint'],
    ['    const chipBorder = subduedChipBorder(element, style, surface ?? background);', 'boundaryAndFieldPaint'],
    ['    const fallbackControlIcon = pseudoStyles.some(([, declarations]) => declarations.includes(\'translate(-50%\'));', 'ruleConstruction']
  ];
  for (const [anchor, name, entry] of stageEdges) {
    const change = `    if (paintPhaseElement === element) enterPaintPhase('${name}');`;
    replace(anchor, entry ? anchor + '\n' + change : change + '\n' + anchor);
  }
  const batch = '    elements = [...batch];';
  replace(batch, batch + `
    const phaseBatch = preset === 'chromium' && paintPhaseResults && elements.length >= 100 ?
      { targets: elements.length, measuredElements: 0, phases: {}, comparisons: [] } : null;
    if (phaseBatch) paintPhaseResults.push(phaseBatch);
  `);
  const comment = '        // Record only in document scans:';
  replace('        updates.push([element, inspect(element, backdrops, switchingRenderer)]);\n' + comment, `        const paint = phaseBatch ?
          measurePaintInspection(phaseBatch, element, backdrops, switchingRenderer) :
          inspect(element, backdrops, switchingRenderer);
        updates.push([element, paint]);
        if (phaseBatch) phaseBatch.comparisons.push(paint ?
          [paint.declarations, paint.transition?.guard ?? '', paint.pseudoStyles] : null);
${comment}`);

  if (properties) source = source.replace(/(?<![\w.])getComputedStyle\(/g, 'measuredComputedStyle(');
  replace(init, `  let paintPhaseResults, paintPhaseBatch, paintPhaseElement, paintPhase, paintPhaseStart;
  ${properties ? 'let observedStyleValues, paintPhaseOffset;' : ''}
  globalThis.settledStartPaintPhases = offset => {
    paintPhaseResults = [];
    ${properties ? `paintPhaseOffset = offset % ${sampleStride};` : ''}
  };
  globalThis.settledFinishPaintPhases = () => {
    const results = paintPhaseResults;
    paintPhaseResults = undefined;
    return results;
  };

  function enterPaintPhase(name) {
    const now = performance.now();
    if (paintPhase) paintPhase.ms += now - paintPhaseStart;
    paintPhase = name && (paintPhaseBatch.phases[name] ??= {
      ms: 0, visits: 0, handleMs: 0, handles: 0, accessorMs: 0, accessors: 0,
      sameTargetRepeats: 0, differentValues: 0, reads: {}
    });
    if (paintPhase) paintPhase.visits++;
    paintPhaseStart = now;
  }

  function measurePaintInspection(batch, element, backdrops, switchingRenderer) {
    paintPhaseBatch = batch;
    paintPhaseElement = element;
    ${properties ? `if (batch.comparisons.length % ${sampleStride} === paintPhaseOffset) {
      observedStyleValues = new Map();
      batch.measuredElements++;
    }` : ''}
    enterPaintPhase('sourceSnapshot');
    try { return inspect(element, backdrops, switchingRenderer); }
    finally {
      enterPaintPhase();
      paintPhaseElement = paintPhaseBatch = undefined;
      ${properties ? 'observedStyleValues = undefined;' : ''}
    }
  }

  ${properties ? `
  function measuredComputedStyle(element, pseudo) {
    if (!observedStyleValues) return getComputedStyle(element, pseudo);
    const start = performance.now();
    const style = getComputedStyle(element, pseudo);
    paintPhase.handleMs += performance.now() - start;
    paintPhase.handles++;
    const ownElement = element === paintPhaseElement;
    const layer = ownElement ? (pseudo || 'own') : (pseudo ? 'related-generated' : 'related');
    return new Proxy(style, {
      get(target, key) {
        const phase = paintPhase;
        if (!phase || typeof key !== 'string') {
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        const start = performance.now();
        const value = Reflect.get(target, key, target);
        const elapsed = performance.now() - start;
        if (typeof value !== 'function') {
          recordStyleRead(phase, layer, key, value, elapsed, ownElement);
          return value;
        }
        return (...args) => {
          if (!paintPhase) return value.apply(target, args);
          const start = performance.now();
          const result = value.apply(target, args);
          const elapsed = performance.now() - start;
          const name = key + ':' + args.join(',');
          recordStyleRead(paintPhase, layer, name, result, elapsed, ownElement);
          return result;
        };
      }
    });
  }

  function recordStyleRead(phase, layer, property, value, elapsed, ownElement) {
    phase.accessors++;
    phase.accessorMs += elapsed;
    const key = layer + ':' + property;
    const count = phase.reads[key] ??= { count: 0, ms: 0, repeats: 0, differentValues: 0 };
    count.count++;
    count.ms += elapsed;
    if (!ownElement) return;
    if (observedStyleValues.has(key)) {
      phase.sameTargetRepeats++;
      count.repeats++;
      if (!Object.is(observedStyleValues.get(key), value)) {
        phase.differentValues++;
        count.differentValues++;
      }
    }
    observedStyleValues.set(key, value);
  }
  ` : ''}
${init}`);
  return source;
}
