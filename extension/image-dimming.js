(() => {
  if (globalThis.nativeDarkModeImageDimming) return;
  globalThis.nativeDarkModeImageDimming = true;

  const key = 'imageDimming';
  const mediaSelector = window === window.top ? 'img,video' : 'video';
  const media = new Map();
  let enabled = false;
  let changed = false;
  let amount = 35;
  const dimmingKeyframes = () => [{ filter: `brightness(${(100 - amount) / 100})` }];

  const resize = new ResizeObserver(entries => {
    if (!enabled) return;
    for (const { target, contentRect: { width, height } } of entries) {
      if (!media.has(target)) continue;
      const animation = media.get(target);
      const dimmable = target.isConnected && width > 0 && height > 0 &&
        (target instanceof HTMLVideoElement || width >= 72 && height >= 72 && width * height >= 12000);
      if (dimmable && !animation) {
        // Add brightness to the existing filter without replacing the site's
        // filter or competing with an important theme/glyph repair.
        const dim = target.animate(dimmingKeyframes(), {
          duration: 1, fill: 'both', composite: 'add'
        });
        dim.pause();
        dim.currentTime = 1;
        media.set(target, dim);
      } else if (!dimmable && animation) {
        animation.cancel();
        media.set(target, null);
      }
    }
  });

  function visitMedia(root, visit) {
    if (root.matches?.(mediaSelector)) visit(root);
    root.querySelectorAll?.(mediaSelector).forEach(visit);
  }

  function observe(element) {
    if (!element.isConnected || media.has(element)) return;
    media.set(element, null);
    resize.observe(element);
  }

  function unobserve(element) {
    if (element.isConnected || !media.has(element)) return;
    media.get(element)?.cancel();
    media.delete(element);
    resize.unobserve(element);
  }

  const mutations = new MutationObserver(records => {
    for (const { addedNodes, removedNodes } of records) {
      for (const node of removedNodes) visitMedia(node, unobserve);
      for (const node of addedNodes) visitMedia(node, observe);
    }
  });

  function setEnabled(value) {
    if (enabled === value) return;
    enabled = value;
    if (enabled) {
      mutations.observe(document, { childList: true, subtree: true });
      visitMedia(document, observe);
    } else {
      mutations.disconnect();
      resize.disconnect();
      for (const dim of media.values()) dim?.cancel();
      media.clear();
    }
  }

  function applySetting(value) {
    const level = Number.isInteger(value?.amount) && value.amount >= 5 && value.amount <= 90 ? value.amount : 35;
    setEnabled(value?.enabled === true);
    if (level !== amount) {
      amount = level;
      for (const dim of media.values()) dim?.effect.setKeyframes(dimmingKeyframes());
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !Object.hasOwn(changes, key)) return;
    changed = true;
    applySetting(changes[key].newValue);
  });
  void chrome.storage.local.get(key).then(values => {
    if (!changed) applySetting(values[key]);
  }).catch(() => {});
})();
