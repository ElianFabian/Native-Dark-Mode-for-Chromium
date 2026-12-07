import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {until} from '../../scripts/dev/diagnostics/browser.mjs';

export function scrollPresentation(events, arm) {
  const after = events.filter(event=>event.ts>=arm.ts).sort((a,b)=>a.ts-b.ts);
  const dispatch = after.find(event=>event.name==='SyntheticGestureTarget::DispatchInputEventToPlatform' && event.args?.type==='MouseWheel');
  assert.ok(dispatch,'Missing physical wheel dispatch');
  const feedback = new Set();
  for (const update of after.filter(event=>event.name==='EventLatency' && event.ph==='b' &&
    ['FIRST_GESTURE_SCROLL_UPDATE','GESTURE_SCROLL_UPDATE'].includes(event.args?.event_latency?.event_type))) {
    if (!update.id2?.local) continue;
    const track = after.filter(event=>event.pid===update.pid && event.id2?.local===update.id2.local && event.ts>=update.ts);
    const end = track.find(event=>event.name==='EventLatency' && event.ph==='e');
    const shown = track.find(event=>event.name==='SwapEndToPresentationCompositorFrame' && event.ph==='e' && event.ts<=end?.ts);
    if (shown) feedback.add(shown.ts);
  }
  const frames = [...feedback].sort((a,b)=>a-b);
  assert.ok(frames.length>4 && frames[0]>=dispatch.ts,'Missing scroll presentation feedback');
  const gaps = frames.slice(1).map((ts,index)=>(ts-frames[index])/1000).sort((a,b)=>a-b);
  return {dispatchToPresentationMs:(frames[0]-dispatch.ts)/1000,presented:frames.length,
    p95GapMs:gaps[Math.ceil(gaps.length*.95)-1],maxGapMs:gaps.at(-1),gapsOver24ms:gaps.filter(gap=>gap>=24).length};
}

export async function connectTrace(browser, categories = 'devtools.timeline,blink.user_timing', page) {
  const [port, endpoint] = (await readFile(path.join(tmpdir(), browser.isolation.profileId, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
  const socket = new WebSocket('ws://127.0.0.1:' + port + (page ? '/devtools/page/'+page.targetId : endpoint));
  await new Promise((resolve,reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', reject, {once: true});
  });
  let nextId = 0, completion;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Tracing.tracingComplete') completion = message.params;
    const handler = pending.get(message.id);
    if (!handler) return;
    pending.delete(message.id);
    clearTimeout(handler.timer);
    if (message.error) handler.reject(Error(JSON.stringify(message.error)));
    else handler.resolve(message.result);
  });
  function send(method, params = {}) {
    return new Promise((resolve,reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(Error('Trace timeout: ' + method)); }, 15000);
      pending.set(id, {resolve,reject,timer});
      socket.send(JSON.stringify({id,method,params}));
    });
  }
  return {
    close() { socket.close(); },
    async start() {
      completion = undefined;
      await send('Tracing.start', {categories, transferMode: 'ReturnAsStream'});
    },
    async stop() {
      await send('Tracing.end');
      await until(() => completion, 'trace stream complete');
      assert.ok(completion.stream && !completion.dataLossOccurred);
      let bytes = 0;
      const parts = [];
      try {
        for (;;) {
          const part = await send('IO.read', {handle: completion.stream, size: 1048576});
          const data = Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8');
          parts.push(data);
          bytes += data.length;
          assert.ok(bytes < 48 * 1024 * 1024, 'Trace exceeds 48 MiB');
          if (part.eof) break;
        }
      } finally {
        await send('IO.close', {handle: completion.stream});
      }
      return JSON.parse(Buffer.concat(parts).toString()).traceEvents;
    }
  };
}
