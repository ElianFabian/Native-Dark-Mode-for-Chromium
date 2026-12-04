(() => {
  if (globalThis.nativeDarkModeImageDimming) return;
  globalThis.nativeDarkModeImageDimming = true;

  const key = 'imageDimming';
  const images = new Map();
  let enabled = false;
  let changed = false;
  let amount = 35;
  const dimmingKeyframes = () => [{ filter: `brightness(${(100 - amount) / 100})` }];

  const resize = new ResizeObserver(entries => {
    if (!enabled) return;
    for (const { target, contentRect: { width, height } } of entries) {
      if (!images.has(target)) continue;
      const animation = images.get(target);
      const large = target.isConnected && width >= 72 && height >= 72 && width * height >= 12000;
      if (large && !animation) {
        // Add brightness to the existing filter without replacing the site's
        // filter or competing with an important theme/glyph repair.
        const dim = target.animate(dimmingKeyframes(), {
          duration: 1, fill: 'both', composite: 'add'
        });
        dim.pause();
        dim.currentTime = 1;
        images.set(target, dim);
      } else if (!large && animation) {
        animation.cancel();
        images.set(target, null);
      }
    }
  });

  function visitImages(root, visit) {
    if (root instanceof HTMLImageElement) visit(root);
    root.querySelectorAll?.('img').forEach(visit);
  }

  function observe(image) {
    if (!image.isConnected || images.has(image)) return;
    images.set(image, null);
    resize.observe(image);
  }

  function unobserve(image) {
    if (image.isConnected || !images.has(image)) return;
    images.get(image)?.cancel();
    images.delete(image);
    resize.unobserve(image);
  }

  const mutations = new MutationObserver(records => {
    for (const { addedNodes, removedNodes } of records) {
      for (const node of removedNodes) visitImages(node, unobserve);
      for (const node of addedNodes) visitImages(node, observe);
    }
  });

  function setEnabled(value) {
    if (enabled === value) return;
    enabled = value;
    if (enabled) {
      mutations.observe(document, { childList: true, subtree: true });
      visitImages(document, observe);
    } else {
      mutations.disconnect();
      resize.disconnect();
      for (const dim of images.values()) dim?.cancel();
      images.clear();
    }
  }

  function applySetting(value) {
    const level = Number.isInteger(value?.amount) && value.amount >= 5 && value.amount <= 90 ? value.amount : 35;
    setEnabled(value?.enabled === true);
    if (level !== amount) {
      amount = level;
      for (const dim of images.values()) dim?.effect.setKeyframes(dimmingKeyframes());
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
