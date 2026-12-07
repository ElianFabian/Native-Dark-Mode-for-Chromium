import assert from 'node:assert/strict';

function createFollowupAudit() {
  const checked = new WeakMap(), selected = new WeakMap(), mismatches = new WeakSet();
  const result = {
    followups:0, visits:0, checkedByOutgoing:0, checkedAfterRefresh:0, eligible:0,
    signatureMatches:0, signatureMisses:0, missesApplied:0, changedPaint:0,
    lookupMs:0, matchMs:0, missMs:0
  };
  let scan, queuedFrom, sequence = 0;

  function request(root, pending, activeDocument) {
    if (root===document.documentElement && activeDocument && !pending.has(root) && performance.now()<5000) {
      queuedFrom = scan?.id;
    }
  }

  function start(root, generation) {
    if (root!==document.documentElement) { scan = undefined; return; }
    scan = {id:++sequence, generation, from:queuedFrom};
    if (queuedFrom && performance.now()<5000) result.followups++;
    queuedFrom = undefined;
  }

  function select(element) { selected.set(element,scan); }

  function candidate(element, recorded, generation, sample) {
    const now = performance.now();
    const current = selected.get(element);
    if (now>=5000 || !current?.from) return false;
    result.visits++;
    try {
      const previous = checked.get(element);
      if (previous?.scan.id !== current.from) return false;
      result.checkedByOutgoing++;
      if (previous.generation!==generation || previous.scan.generation===generation) return false;
      result.checkedAfterRefresh++;
      const eligible = recorded!==undefined && recorded===previous.signature &&
        generation===sample && previous.parent===element.parentElement;
      if (eligible) result.eligible++;
      return eligible;
    } finally { result.lookupMs += performance.now()-now; }
  }

  function compare(element, eligible, read) {
    if (!eligible) return read();
    const start = performance.now();
    const equal = read();
    const time = performance.now()-start;
    if (equal) {
      result.signatureMatches++;
      result.matchMs += time;
    } else {
      result.signatureMisses++;
      result.missMs += time;
      mismatches.add(element);
    }
    return equal;
  }

  function record(element, generation, signature) {
    const current = selected.get(element);
    if (current && performance.now()<5000) {
      checked.set(element,{scan:current, generation, signature, parent:element.parentElement});
    }
    selected.delete(element);
  }

  function paint(element, key, installed) {
    if (!mismatches.delete(element)) return;
    result.missesApplied++;
    if ((key || undefined)!==(installed || undefined)) result.changedPaint++;
  }
  return {request,start,select,candidate,compare,record,paint,read:()=>({...result})};
}

export function instrumentFollowups(source) {
  function change(from,to) {
    assert.equal(source.split(from).length,2,from);
    source = source.replace(from,()=>to);
  }
  const init = '  requestPreset();\n})();';
  change(init,'  const followupAudit = ('+createFollowupAudit.toString()+')();\n'+
    '  globalThis.readFollowupProfile = followupAudit.read;\n'+init);
  change('function schedule(root) {','function schedule(root) {\n    followupAudit.request(root,pending,elements && documentScan);');
  const start = 'documentScan = root === document.documentElement;';
  change(start,start+'\n            followupAudit.start(root,sampleGeneration);');
  change('if (documentScan) eligible.add(element);','if (documentScan && !eligible.has(element)) {\n'+
    '                followupAudit.select(element);\n                eligible.add(element);\n              }');
  const old = 'const recorded = inspectSignatures.get(element);\n          if (recorded !== undefined && sampleSignature(element, getComputedStyle(element), signatureBackdrops) === recorded) {';
  change(old,[
    'const recorded = inspectSignatures.get(element);',
    'const eligible = followupAudit.candidate(element,recorded,sampleGeneration,sampledElements.get(element));',
    'if (recorded !== undefined && followupAudit.compare(element,eligible,',
    '    () => sampleSignature(element, getComputedStyle(element), signatureBackdrops) === recorded)) {',
    '  followupAudit.record(element,sampleGeneration,recorded);'
  ].join('\n          '));
  const save = 'if (precheckEligible?.has(element) && signable(element)) inspectSignatures.set(element, sampleSignature(element, getComputedStyle(element), signatureBackdrops));';
  change(save,[
    'if (precheckEligible?.has(element) && signable(element)) {',
    '  const signature = sampleSignature(element, getComputedStyle(element), signatureBackdrops);',
    '  inspectSignatures.set(element,signature);',
    '  followupAudit.record(element,sampleGeneration,signature);',
    '}'
  ].join('\n        '));
  const apply = 'if (elementColorRules.get(element)?.key === key) continue;';
  change(apply,'followupAudit.paint(element,key,elementColorRules.get(element)?.key);\n      '+apply);
  return source;
}
