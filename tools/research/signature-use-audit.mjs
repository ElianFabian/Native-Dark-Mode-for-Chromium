import assert from 'node:assert/strict';

function createSignatureUseAudit() {
  const routes = {};
  const summaries = route => routes[route] ??= {
    first: {saved:0,savedMs:0,read:0,readMs:0,hit:0,miss:0,invalidatedUnread:0},
    replacement: {saved:0,savedMs:0,read:0,readMs:0,hit:0,miss:0,invalidatedUnread:0},
    hits:0,misses:0,lookupAbsent:0,checkMs:0,firstAgeMs:0
  };
  const current = {};

  return {
    create(route) {
      const summary = summaries(route);
      for (const group of ['first','replacement']) {
        summary[group].invalidatedUnread += current[route]?.unread[group] ?? 0;
      }
      const records = new WeakMap();
      const encountered = new WeakSet();
      const unread = {first:0,replacement:0};
      current[route] = {unread};
      return {
        save(element,compute) {
          const old = records.get(element);
          if (old && !old.read) {
            unread[old.group]--;
            summary[old.group].invalidatedUnread++;
          }
          const group = encountered.has(element) ? 'replacement' : 'first';
          encountered.add(element);
          const before = performance.now();
          const value = compute();
          const savedAt = performance.now();
          const ms = savedAt-before;
          records.set(element,{value,group,ms,savedAt,read:false});
          unread[group]++;
          summary[group].saved++;
          summary[group].savedMs += ms;
        },
        matches(element,compute) {
          const record = records.get(element);
          if (!record) {
            summary.lookupAbsent++;
            return false;
          }
          const start = performance.now();
          const hit = compute()===record.value;
          summary.checkMs += performance.now()-start;
          if (hit) summary.hits++;
          else summary.misses++;
          if (!record.read) {
            record.read = true;
            unread[record.group]--;
            const group = summary[record.group];
            group.read++;
            group.readMs += record.ms;
            group[hit ? 'hit' : 'miss']++;
            summary.firstAgeMs += start-record.savedAt;
          }
          return hit;
        },
        delete(element) {
          const record = records.get(element);
          if (record && !record.read) {
            unread[record.group]--;
            summary[record.group].invalidatedUnread++;
          }
          records.delete(element);
        }
      };
    },
    read: () => routes
  };
}

export function instrumentSignatureUse(source) {
  // The original maps are created before the renderer's final initializer.
  const init = '  let inspectSignatures =';
  assert.equal(source.split(init).length,2);
  source = source.replace(init,'  const signatureUse = ('+createSignatureUseAudit.toString()+')();\n'+
    '  globalThis.readSignatureUse = signatureUse.read;\n'+init);
  const call = 'sampleSignature(element, getComputedStyle(element), signatureBackdrops)';
  for (const [name,route] of [['inspectSignatures','idle'],['fullSignatures','full']]) {
    const declaration = name+' = new WeakMap()';
    const match = 'const recorded = '+name+'.get(element);';
    const comparison = 'recorded !== undefined && '+call+' === recorded';
    const save = name+'.set(element, '+call+')';
    for (const anchor of [match,save]) assert.equal(source.split(anchor).length,2,anchor);
    const read = new RegExp(match.replace(/[().]/g,'\\$&')+'\\s*if \\(recorded !== undefined && [^\\n]+');
    assert.ok(source.match(read)?.[0].includes(comparison));
    source = source.replaceAll(declaration,`${name} = signatureUse.create('${route}')`)
      .replace(read,`if (${name}.matches(element,()=>${call})) {`)
      .replace(save,`${name}.save(element,()=>${call})`);
  }
  return source;
}
