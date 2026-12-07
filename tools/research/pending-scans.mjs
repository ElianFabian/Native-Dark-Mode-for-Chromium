import assert from 'node:assert/strict';

// Extend the renderer's existing parent/grandparent check without crossing a
// shadow root. An active iterator is never in the pending set.
function deeperPendingAncestor(root, pending) {
  for (let parent = root.parentElement?.parentElement?.parentElement; parent; parent = parent.parentElement) {
    if (pending.has(parent)) return parent;
  }
  return null;
}

function queueAudit(deepAncestor, excludedSelector) {
  const covered = new WeakMap();
  const totals = {
    rootStarts:0, localStarts:0, deepRoots:0, earlierSnapshotRoots:0,
    queuedDescendants:0, deepVisits:0, earlierSnapshotVisits:0, visits:0,
    checkingMs:0, documentStarts:0, documentVisits:0, documentRequests:0,
    documentAlreadyPending:0, queuedDuringDocumentScan:0, documentFollowups:0,
    followupsNewGeneration:0, documentFollowupVisits:0
  };
  let kind, currentDocument, currentFollowup, queuedFollowup, lastDocumentGeneration;
  return {
    request(root, pending, scanningDocument) {
      if (root!==document.documentElement || performance.now()>=5000) return;
      totals.documentRequests++;
      if (pending.has(root)) totals.documentAlreadyPending++;
      else if (scanningDocument) {
        totals.queuedDuringDocumentScan++;
        queuedFollowup = true;
      }
    },
    start(root, pending, list, generation) {
      kind = undefined;
      currentDocument = currentFollowup = false;
      const start = performance.now();
      if (start >= 5000) return;
      totals.rootStarts++;
      if (root===document.documentElement) {
        currentDocument = true;
        totals.documentStarts++;
        if (queuedFollowup) {
          currentFollowup = true;
          totals.documentFollowups++;
          if (generation!==lastDocumentGeneration) totals.followupsNewGeneration++;
          queuedFollowup = false;
        }
        lastDocumentGeneration = generation;
      } else {
        totals.localStarts++;
        const ancestor = covered.get(root);
        covered.delete(root);
        if (deepAncestor(root,pending) && !root.matches(excludedSelector)) kind = 'deep';
        else if (ancestor?.contains(root)) kind = 'earlierSnapshot';
        if (kind) totals[kind+'Roots']++;
        if (pending.size) for (const node of list) if (pending.has(node) && !node.matches(excludedSelector)) {
          if (!covered.has(node)) totals.queuedDescendants++;
          covered.set(node,root);
        }
      }
      totals.checkingMs += performance.now()-start;
    },
    visit() {
      if (performance.now()>=5000) return;
      totals.visits++;
      if (currentDocument) totals.documentVisits++;
      if (currentFollowup) totals.documentFollowupVisits++;
      if (kind) totals[kind+'Visits']++;
    },
    read: () => ({...totals})
  };
}

// Restrict the experiment to Chromium and to the pending roots covered by
// the next immutable snapshot. Later schedule() calls can queue them again.
export function pendingScanRenderer(source, mode) {
  assert.ok(['audit','candidate'].includes(mode));
  function change(from,to) {
    assert.equal(source.split(from).length,2,from);
    source = source.replace(from,()=>to);
  }
  const init = '  requestPreset();\n})();';
  change(init,deeperPendingAncestor.toString()+'\n'+(mode==='audit' ?
    '  const scanAudit = ('+queueAudit.toString()+')(deeperPendingAncestor,excluded);\n  globalThis.readPendingScanProfile = scanAudit.read;\n' : '')+init);
  const query = "elements = root.querySelectorAll('*').values();";
  const beforeSnapshot = mode==='candidate' ?
    'if (preset === "chromium" && pending.size && deeperPendingAncestor(root,pending) && !root.matches(excluded)) continue;\n            ' : '';
  const onSnapshot = mode==='audit' ? 'scanAudit.start(root,pending,snapshot,sampleGeneration);' :
    'if (preset === "chromium" && root !== document.documentElement && pending.size) {\n' +
    '              for (const element of snapshot) {\n' +
    '                if (pending.has(element) && !element.matches(excluded)) pending.delete(element);\n' +
    '              }\n            }';
  change(query,beforeSnapshot+"const snapshot = root.querySelectorAll('*');\n            "+onSnapshot+'\n            elements = snapshot.values();');
  if (mode==='audit') {
    change('function schedule(root) {','function schedule(root) {\n    scanAudit.request(root,pending,elements && documentScan);');
    const rootAdd = 'if (root.nodeType === Node.ELEMENT_NODE && root !== document.documentElement && root !== document.body) batch.add(root);';
    change(rootAdd,rootAdd.replace('batch.add(root);','{ if (!batch.has(root)) scanAudit.visit(); batch.add(root); }'));
    const add = 'batch.add(element);\n              if (documentScan)';
    change(add,'if (!batch.has(element)) scanAudit.visit();\n              '+add);
  }
  return source;
}
