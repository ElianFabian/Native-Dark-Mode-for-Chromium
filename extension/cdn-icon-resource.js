const byteLimit = 32 * 1024;
const types = { svg: 'image/svg+xml', png: 'image/png' };

// Public icon delivery only. A page cannot nominate its own automatic CDN or
// widen these paths. The renderer still has to verify the downloaded silhouette.
const automaticCdn = new Map([
  ['https://support.claude.com', {
    origin: 'https://downloads.intercomcdn.com',
    path: /^\/i\/hc\/icons\/v3\/lupk8zyo\/\d+\/[a-f0-9]+\/\d+\.svg$/
  }],
  ['https://hello.vrchat.com', {
    origin: 'https://static1.squarespace.com',
    path: /^\/static\/5f0770791aaf57311515b23d\/t\/67eb19c673285a70596d0a9e\/1743460806510\/VRCPlus_BadgeText_v2\.png$/
  }]
]);

export function iconCdnPolicy(rule, pageUrl) {
  if (!rule?.enabled || !rule.preset) return undefined;
  try {
    return automaticCdn.get(new URL(pageUrl).origin) ??
      (rule.iconCdnOrigin ? { origin: rule.iconCdnOrigin } : undefined);
  } catch { return undefined; }
}

export function resolveCdnIcon(source, origin, allowedPath) {
  if (typeof source !== 'string' || source.length > 2048 || !origin) return null;
  let url;
  try { url = new URL(source); } catch { return null; }
  if (url.origin !== origin || url.username || url.password || /[?#]/.test(url.href) ||
      (allowedPath && !allowedPath.test(url.pathname))) return null;
  const extension = /\.(svg|png)$/i.exec(url.pathname)?.[1]?.toLowerCase();
  return extension ? { url: url.href, type: types[extension] } : null;
}

export async function readCdnIcon({ url, type }, retried = false) {
  let reader;
  try {
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (!response.ok || response.headers.get('content-type')?.split(';', 1)[0] !== type ||
        Number(response.headers.get('content-length')) > byteLimit) return null;
    reader = response.body?.getReader();
    if (!reader) return null;
    const data = new Uint8Array(byteLimit);
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > byteLimit - length) return null;
      data.set(value, length);
      length += value.byteLength;
    }
    if (!length) return null;
    if (type === types.png) {
      const header = new DataView(data.buffer);
      if (length < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
          header.getUint32(12) !== 0x49484452 ||
          ![header.getUint32(16), header.getUint32(20)].every(size => size > 0 && size <= 160)) return null;
    }
    return { type, encoded: btoa(String.fromCharCode(...data.subarray(0, length))) };
  } catch (error) {
    return !retried && error.name === 'TimeoutError' ? readCdnIcon({ url, type }, true) : null;
  } finally {
    void reader?.cancel().catch(() => {});
  }
}
