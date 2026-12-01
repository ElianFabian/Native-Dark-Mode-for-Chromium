// A simple view name can have an opaque item suffix, as in an inbox and its
// message view. Retain the view shape without retaining that item's identifier.
export function autodetectSessionView(address) {
  try {
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.href.length > 512) return undefined;
    const route = /^#([a-z][a-z-]{0,23})(?:\/([A-Za-z0-9_-]{16,128}))?$/.exec(url.hash);
    if (!route || (route[2] && !/[A-Z0-9]/.test(route[2]))) return undefined;
    return url.origin + url.pathname + '#' + route[1] + (route[2] ? '/:item' : '');
  } catch { return undefined; }
}

export function autodetectCacheKey(address) {
  try {
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash) return undefined;
    const key = url.href.endsWith('#') ? url.href.slice(0, -1) : url.href;
    return key.length <= 2048 ? key : undefined;
  } catch { return undefined; }
}

export function autodetectViewIdentity(address) {
  return autodetectSessionView(address) ?? autodetectCacheKey(address) ?? address;
}
