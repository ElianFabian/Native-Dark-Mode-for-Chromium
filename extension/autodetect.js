// Serialized by scripting.executeScript. Keep the probe self-contained.
export async function pageLooksLight(expectedUrl) {
  if (location.href !== expectedUrl || document.readyState !== 'complete' || !document.body ||
      innerWidth < 2 || innerHeight < 2 || matchMedia('(forced-colors: active)').matches) return false;

  const styles = new Map();
  const classifications = new Map();
  const gradients = new Map();
  let context;
  function styleFor(element) {
    if (!styles.has(element)) styles.set(element, getComputedStyle(element));
    return styles.get(element);
  }
  function surface(style) {
    if (style.opacity !== '1' || style.filter !== 'none' ||
        style.backdropFilter !== 'none' || style.mixBlendMode !== 'normal') return 'uncertain';
    if (style.backgroundImage !== 'none' && !style.backgroundClip.includes('text')) {
      if (!gradients.has(style)) gradients.set(style, gradientSurface(style));
      return gradients.get(style);
    }
    const color = style.backgroundColor;
    if (!classifications.has(color)) classifications.set(color, classifyColor(color));
    return classifications.get(color);
  }
  function linearStops(image) {
    if (!image.startsWith('linear-gradient(') || image.length > 512) return null;
    const stops = [...image.matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)];
    const syntax = image.replace(/rgba?\([\d,. ]+\)/g, '@');
    if (stops.length < 2 || !/^linear-gradient\((?:(?:-?[\d.]+deg|to (?:left|right|bottom|top)(?: (?:left|right|bottom|top))?), )?@(?: [\d.]+%)?(?:, @(?: [\d.]+%)?)+\)$/.test(syntax)) {
      return null;
    }
    return stops;
  }
  function gradientSurface(style) {
    if (style.backgroundBlendMode !== 'normal' || style.backgroundSize !== 'auto') return 'uncertain';
    const stops = linearStops(style.backgroundImage);
    if (!stops) return 'uncertain';
    const base = classifyColor(style.backgroundColor);
    const darkest = [1, 2, 3].map(channel => Math.min(...stops.map(stop => Number(stop[channel]))));
    if (classifyChannels(darkest) !== 'light') return 'uncertain';
    if (stops.every(stop => (stop[4] ?? '1') === '1') || base === 'light') return 'light';
    return base === 'transparent' ? 'light-veil' : 'uncertain';
  }
  function classifyColor(color) {
    if (color === 'rgba(0, 0, 0, 0)' || color === 'transparent') return 'transparent';
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    let channels = rgb?.slice(1);
    if (!channels && /^(?:oklab|oklch|lab|lch|color)\(/.test(color)) {
      context ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      if (!context) return 'uncertain';
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'transparent';
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const pixel = context.getImageData(0, 0, 1, 1).data;
      if (pixel[3] === 255) channels = pixel.slice(0, 3);
    }
    if (!channels) return 'uncertain';
    return classifyChannels(channels);
  }

  function classifyChannels(channels) {
    const lightness = relativeLuminance(channels);
    return lightness >= .55 ? 'light' : lightness <= .20 ? 'dark' : 'uncertain';
  }

  function relativeLuminance(channels) {
    const [r, g, b] = Array.from(channels, value => {
      const channel = Number(value) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const root = styleFor(document.documentElement);
  const schemes = root.colorScheme.split(/\s+/);
  const canvasLight = !schemes.includes('dark') ||
    (schemes.includes('light') && !matchMedia('(prefers-color-scheme: dark)').matches);
  const rootSurface = surface(root);
  const bodyStyle = styleFor(document.body);
  const legacyBody = /^rgb\((\d+), \1, \1\)$/.exec(bodyStyle.backgroundColor);
  const mediumLightBody = legacyBody && Number(legacyBody[1]) >= 185 &&
    classifyColor(bodyStyle.color) === 'dark' && bodyStyle.backgroundImage === 'none' &&
    bodyStyle.opacity === '1' && bodyStyle.filter === 'none' && bodyStyle.backdropFilter === 'none' &&
    bodyStyle.mixBlendMode === 'normal';
  const bodySurface = surface(bodyStyle);
  const canvas = rootSurface === 'transparent' ? (bodySurface === 'uncertain' && mediumLightBody ? 'light' : bodySurface) : rootSurface;

  async function lightBodyTile() {
    const background = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(bodyStyle.backgroundColor)?.slice(1).map(Number);
    const url = /^url\("([^"]+\.png)"\)$/i.exec(bodyStyle.backgroundImage)?.[1];
    if (!background || !url || classifyColor(bodyStyle.backgroundColor) !== 'light' ||
        classifyColor(bodyStyle.color) !== 'dark' || bodyStyle.backgroundRepeat !== 'repeat' ||
        bodyStyle.backgroundSize !== 'auto' || bodyStyle.backgroundBlendMode !== 'normal' ||
        bodyStyle.opacity !== '1' || bodyStyle.filter !== 'none' ||
        bodyStyle.backdropFilter !== 'none' || bodyStyle.mixBlendMode !== 'normal') return false;
    try {
      if (new URL(url).origin !== location.origin) return false;
      const reply = await fetch(url, { credentials: 'omit', mode: 'same-origin', redirect: 'error',
        signal: AbortSignal.timeout(650), cache: 'force-cache' });
      if (!reply.ok || reply.headers.get('content-type')?.split(';', 1)[0] !== 'image/png') return false;
      const reader = reply.body.getReader();
      const bytes = new Uint8Array(8192);
      let length = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (length + value.length > bytes.length) return false;
          bytes.set(value, length);
          length += value.length;
        }
      } finally { void reader.cancel().catch(() => {}); }
      if (length < 33) return false;
      const header = new DataView(bytes.buffer);
      if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
          header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return false;
      const width = header.getUint32(16), height = header.getUint32(20);
      if (!width || !height || width > 64 || height > 64) return false;
      for (let offset = 33; offset + 12 <= length;) {
        const next = offset + 12 + header.getUint32(offset);
        if (next > length || header.getUint32(offset + 4) === 0x6163544c) return false; // APNG acTL
        offset = next;
      }
      const image = await createImageBitmap(new Blob([bytes.subarray(0, length)], { type: 'image/png' }));
      try {
        const tile = new OffscreenCanvas(width, height).getContext('2d');
        tile.drawImage(image, 0, 0);
        const data = tile.getImageData(0, 0, width, height).data;
        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3] / 255;
          const pixel = background.map((channel, index) => Math.round(channel * (1 - alpha) + data[i + index] * alpha));
          if (classifyChannels(pixel) !== 'light') return false;
        }
        return true;
      } finally { image.close(); }
    } catch { return false; }
  }
  const columns = [.2, .5, .8];
  const darkLayers = new Map();
  const imageLayers = new Map();
  const gradientLayers = new Map();
  const centerSurfaces = new Map();
  const consentLayers = new Map();
  const watermarkLayers = new Map();
  let darkHeading;
  const decorativeLayers = new Map();
  const shallowScrims = new Map();
  function shallowScrim(element, style) {
    if (element.localName !== 'div' || element.hasChildNodes() ||
        !['absolute', 'fixed'].includes(style.position) ||
        !(Number(style.opacity) > 0 && Number(style.opacity) <= .3) ||
        style.mixBlendMode !== 'normal' || style.filter !== 'none' || style.backdropFilter !== 'none') return false;
    if (!shallowScrims.has(element)) {
      const { width, height, top, left } = element.getBoundingClientRect();
      shallowScrims.set(element, width >= .98 * innerWidth && height >= .98 * innerHeight &&
        Math.abs(top) < 2 && Math.abs(left) < 2);
    }
    return shallowScrims.get(element);
  }
  function decorativeLayer(element, style) {
    if (!decorativeLayers.has(element)) {
      const { width, height } = element.getBoundingClientRect();
      decorativeLayers.set(element, width >= .8 * innerWidth && height >= .8 * innerHeight);
    }
    if (!decorativeLayers.get(element)) return false;
    if (darkHeading === undefined) {
      const heading = document.querySelector('h1');
      const rect = heading?.getBoundingClientRect();
      darkHeading = Boolean(rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 &&
        rect.top < innerHeight && classifyColor(styleFor(heading).color) === 'dark');
    }
    return darkHeading && style.opacity === '1' && style.mixBlendMode === 'normal' &&
      style.filter === 'none' && style.backdropFilter === 'none';
  }
  function dialogScrim(element, style) {
    if (element.localName !== 'div' || element.hasChildNodes() || style.position !== 'fixed' ||
        style.filter !== 'none' || style.backdropFilter !== 'none' || style.mixBlendMode !== 'normal') return null;
    const alpha = Number(style.opacity) * Number(/^rgba\([^)]+, ([\d.]+)\)$/.exec(style.backgroundColor)?.[1] ?? 1);
    const wrapper = element.parentElement;
    if (alpha <= 0 || alpha > .75 || styleFor(wrapper).position !== 'fixed') return null;
    const { width, height, top, left } = element.getBoundingClientRect();
    if (width < .98 * innerWidth || height < .98 * innerHeight || Math.abs(top) >= 2 || Math.abs(left) >= 2) return null;
    const dialogs = [...wrapper.querySelectorAll(':scope > :is([role="dialog"], dialog), ' +
      ':scope > * > :is([role="dialog"], dialog)')].slice(0, 8);
    return dialogs.some(dialog => {
      if (!dialog.checkVisibility()) return false;
      const panel = dialog.getBoundingClientRect();
      return panel.width >= .12 * innerWidth && panel.width < .75 * innerWidth && panel.height > 0;
    }) ? wrapper : null;
  }
  function compactCodePanel(element) {
    if (!element.matches('pre') || !element.querySelector('code')) return false;
    const { width, height } = element.getBoundingClientRect();
    return width <= .65 * innerWidth && height <= .42 * innerHeight &&
      width * height <= .24 * innerWidth * innerHeight;
  }
  function translucentReadingSurface(stack, firstPaint) {
    const layers = stack.slice(0, 32);
    const main = firstPaint.closest('main,[role="main"]') ??
      layers.find(node => node.matches('main,[role="main"]'));
    if (!main) return false;
    let tint;
    for (const layer of layers.slice(layers.indexOf(firstPaint))) {
      const style = styleFor(layer);
      if (layer.matches('iframe,canvas,video,img,svg') || style.opacity !== '1' || style.filter !== 'none' ||
          style.backdropFilter !== 'none' || style.mixBlendMode !== 'normal' || style.backgroundImage !== 'none' ||
          style.backgroundClip.includes('text') || style.clipPath !== 'none') return false;
      if (style.backgroundColor === 'rgba(0, 0, 0, 0)') continue;
      const fill = /^rgba\((\d+), (\d+), (\d+), (0?\.\d+)\)$/.exec(style.backgroundColor);
      if (!fill) return false;
      const channels = fill.slice(1, 4).map(Number);
      const alpha = Number(fill[4]);
      if (alpha >= .75 && Math.min(...channels) >= 224) {
        const { width, height, left, right } = layer.getBoundingClientRect();
        const reading = main.getBoundingClientRect();
        if (width < .55 * innerWidth || height < .45 * innerHeight || reading.width < .55 * innerWidth ||
            Math.abs(left - reading.left) > 24 || reading.right > right + 8) return false;
        const ink = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(styleFor(main).color);
        if (!ink) return false;
        // Composite over black to bound the lightness even over unknown artwork.
        // Allow one weak row tint and require readable dark ink on the result.
        const darkest = relativeLuminance(channels.map((value, i) =>
          value * alpha * (1 - (tint?.alpha ?? 0)) + (tint ? tint.channels[i] * tint.alpha : 0)));
        const foreground = relativeLuminance(ink.slice(1));
        return darkest >= .45 && foreground <= .05 && (darkest + .05) / (foreground + .05) >= 4.5;
      }
      if (tint || alpha > .15 || Math.max(...channels) > 32 || !main.contains(layer)) return false;
      tint = { channels, alpha };
    }
    return false;
  }

  function voteAt(x, y, tally, requireSection = false, layerLimit = 12, ignoreOverlay = null, identifyCode = false) {
    const stack = document.elementsFromPoint(innerWidth * x, innerHeight * y);
    const sampled = stack.slice(0, layerLimit);
    let throughArtwork = false;
    let throughScrim = false;
    for (const element of sampled) {
      if (ignoreOverlay?.contains(element)) continue;
      if (element.matches('iframe,canvas,video,img,svg')) {
        const { width, height } = element.getBoundingClientRect();
        if (width * height > innerWidth * innerHeight * .15) {
          if (tally && canvas === 'light' && element.localName === 'img') {
            const style = styleFor(element);
            if ((style.position === 'absolute' || element.closest('section,[role="region"]')) &&
                style.opacity === '1' && style.filter === 'none' &&
                style.backdropFilter === 'none' && style.mixBlendMode === 'normal') {
              imageLayers.set(element, (imageLayers.get(element) ?? 0) + 1);
            }
          }
          if (tally && canvas === 'light' && element.localName === 'video') {
            const layer = sampled.find(parent => parent.localName === 'div' && parent.contains(element) &&
              styleFor(parent).position === 'relative' && /^rgba\([^)]+, 0\./.test(styleFor(parent).backgroundColor));
            if (layer && styleFor(layer).backgroundImage === 'none') {
              imageLayers.set(layer, (imageLayers.get(layer) ?? 0) + 1);
            }
          }
          return 'uncertain';
        }
      }
      const style = styleFor(element);
      const paint = element === document.body && mediumLightBody && canvas === 'light' ? 'light' : surface(style);
      if (paint === 'light-veil') continue;
      if (paint === 'uncertain' && canvas === 'dark' && !throughArtwork && !throughScrim &&
          style.backgroundColor.startsWith('rgba(') && style.backgroundImage === 'none' &&
          translucentReadingSurface(stack, element)) return 'light';
      if (tally && paint === 'uncertain') {
        const layer = dialogScrim(element, style);
        if (layer) consentLayers.set(layer, (consentLayers.get(layer) ?? 0) + 1);
      }
      if (tally && paint === 'light') {
        if (style.backgroundImage.startsWith('linear-gradient('))
          gradientLayers.set(element, (gradientLayers.get(element) ?? 0) + 1);
        if (x === .5) centerSurfaces.set(element, (centerSurfaces.get(element) ?? 0) + 1);
      }
      if (paint === 'uncertain' && canvas === 'light' && !throughScrim && !throughArtwork &&
          shallowScrim(element, style)) {
        throughScrim = true;
        continue;
      }
      // An empty fixed layer beneath a dark heading is decorative. Still
      // require a solid light surface behind it instead of trusting the image.
      if (paint === 'uncertain' && !throughArtwork && !throughScrim && element.localName === 'div' && !element.hasChildNodes() &&
          style.position === 'fixed' && style.backgroundImage.startsWith('url(') && decorativeLayer(element, style)) {
        throughArtwork = true;
        continue;
      }
      if (paint === 'uncertain' && tally && canvas === 'light' && /^url\("[^"]+"\)$/.test(style.backgroundImage) &&
          style.opacity === '1' && style.filter === 'none' && style.backdropFilter === 'none' && style.mixBlendMode === 'normal') {
        imageLayers.set(element, (imageLayers.get(element) ?? 0) + 1);
      }
      if (paint === 'uncertain' && tally && canvas === 'light' && style.backgroundBlendMode === 'normal, normal' &&
          style.backgroundRepeat.startsWith('no-repeat, ') && style.backgroundSize === 'contain, auto' &&
          style.opacity === '1' && style.filter === 'none' && style.backdropFilter === 'none' && style.mixBlendMode === 'normal') {
        const gradient = /^url\("[^"]+"\), (linear-gradient\(.+\))$/.exec(style.backgroundImage)?.[1];
        const stops = gradient && linearStops(gradient);
        if (stops?.every(stop => (stop[4] ?? '1') === '1' && classifyChannels(stop.slice(1, 4)) === 'dark')) {
          watermarkLayers.set(element, (watermarkLayers.get(element) ?? 0) + 1);
        }
      }
      if (paint === 'uncertain' && tally && canvas === 'light' && /^rgba\(/.test(style.backgroundColor) &&
          style.backgroundImage === 'none' && style.position === 'relative' &&
          sampled.some(layer => layer.localName === 'video' && element.contains(layer))) {
        imageLayers.set(element, (imageLayers.get(element) ?? 0) + 1);
      }
      if (paint === 'dark' && tally) tally.set(element, (tally.get(element) ?? 0) + 1);
      if (paint !== 'transparent') {
        if (requireSection && (element === document.body || element === document.documentElement ||
            element.closest('footer,[role="contentinfo"]'))) return 'uncertain';
        if (identifyCode && paint === 'dark' && compactCodePanel(element)) return 'code';
        return throughScrim && paint === 'light' ? 'covered-light' : paint;
      }
    }
    if (requireSection || throughArtwork || throughScrim || stack.length > layerLimit) return 'uncertain';
    return canvas === 'transparent' ? (canvasLight ? 'light' : 'dark') : canvas;
  }
  const votes = [.25, .5, .75].flatMap(y => columns.map(x => voteAt(x, y, darkLayers)));
  const light = votes.filter(vote => vote === 'light').length;
  const dark = votes.filter(vote => vote === 'dark').length;
  function lightReadingArea(points, layer = null) {
    const content = points.slice(3);
    if (content.filter(vote => vote === 'light').length < 4) return false;
    const lower = [.86, .94, .97].map(y => columns.map(x => voteAt(x, y, null, true, 32, layer)));
    const lightRows = lower.filter(row => !row.includes('dark') && row.filter(vote => vote === 'light').length >= 2);
    return lightRows.length >= 2 && lightRows.flat().filter(vote => vote === 'light').length >= 5;
  }
  // A light document can have a dark promotional strip across an entire row.
  if (light >= 6 && (dark <= 1 || canvas === 'light')) return true;
  // A bright dialog says nothing about its page. Use the independently
  // measurable paint beneath its scrim and exclude the document canvas.
  for (const [layer, count] of consentLayers) {
    if (count < 3) continue;
    const underlying = [.25, .5, .75].flatMap(y => columns.map(x => voteAt(x, y, null, true, 32, layer)));
    if (underlying.filter(vote => vote === 'light').length >= 6 && !underlying.includes('dark')) return true;
    if (canvas === 'dark' && lightReadingArea(underlying, layer)) return true;
  }
  if (canvas === 'dark' && lightReadingArea(votes)) return true;
  // An opaque login panel provides more relevant evidence than its artwork.
  if (dark === 0 && canvasLight) {
    for (const [panel, count] of centerSurfaces) {
      if (count !== 3 || panel === document.body || panel === document.documentElement) continue;
      const { width, height } = panel.getBoundingClientRect();
      if (width < .25 * innerWidth || height < .5 * innerHeight ||
          classifyColor(styleFor(panel).color) !== 'dark') continue;
      const password = panel.querySelector('form input[type="password"]:not([disabled],[hidden])');
      if (password?.checkVisibility()) return true;
    }
  }
  if (canvas === 'light' && light >= 4) {
    const lowerRows = [.86, .94];
    if (dark <= 1 &&
        lowerRows.flatMap(y => columns.map(x => voteAt(x, y, null))).filter(vote => vote === 'light').length >= 5) return true;
    // The same bounded code examples can span two grid columns at narrower
    // widths. Corroborate with light paint at the outer edges on each row.
    if (dark > 0 && [...darkLayers.keys()].every(compactCodePanel) &&
        [.5, .75, ...lowerRows].every(y => {
          const center = voteAt(.5, y, null, false, 12, null, true);
          return (center === 'code' || center === 'light') &&
            [.1, .9].every(x => voteAt(x, y, null) === 'light');
        })) return true;
  }
  if (canvas === 'light' && dark === 0) {
    for (const [element, count] of gradientLayers) {
      if (count < 4) continue;
      const { width, top, bottom } = element.getBoundingClientRect();
      const heading = document.querySelector('h1');
      if (width >= .85 * innerWidth && top <= .1 * innerHeight && bottom >= .85 * innerHeight &&
          heading?.checkVisibility() && classifyColor(styleFor(heading).color) === 'dark') return true;
    }
  }
  if (canvas !== 'light') {
    return dark === 0 && rootSurface === 'transparent' && bodySurface === 'uncertain' && await lightBodyTile();
  }
  if (!dark && watermarkLayers.size) {
    const exposed = [.86, .94].flatMap(y => columns.map(x => voteAt(x, y, null, false, 24))).every(vote => vote === 'light');
    const headings = [...document.querySelectorAll('h1,h2,h3')].slice(0, 12);
    for (const [hero, count] of watermarkLayers) {
      const { width, top, bottom } = hero.getBoundingClientRect();
      if (count < 3 || width < .8 * innerWidth || top > .2 * innerHeight || bottom > 1.1 * innerHeight ||
          (!exposed && bottom <= .85 * innerHeight)) continue;
      if (headings.some(node => {
        const heading = node.getBoundingClientRect();
        if (heading.width < 32 || heading.height < 16 ||
            heading.top < bottom - 2 || heading.top > bottom + .33 * innerHeight ||
            hero.contains(node) || node.closest('footer,[role="contentinfo"]') ||
            classifyColor(styleFor(node).color) !== 'dark') return false;
        // A short viewport can hide the reading area completely. Verify its
        // actual backing through the heading's ancestor chain.
        if (exposed) return true;
        for (let ancestor = node, depth = 0; ancestor && depth < 12; ancestor = ancestor.parentElement, depth++) {
          const paint = surface(styleFor(ancestor));
          if (paint === 'transparent') continue;
          if (paint !== 'light') return false;
          const backing = ancestor.getBoundingClientRect();
          return backing.width >= .55 * innerWidth && backing.height >= .3 * innerHeight;
        }
        return false;
      })) return true;
    }
  }
  // A single low-opacity layer cannot turn a known light solid into a
  // dark surface. Still require an independently visible light surface.
  if (light > 0 && dark <= 1 && light + votes.filter(vote => vote === 'covered-light').length >= 6) return true;
  const lightPointsAt = y => columns.filter(x => voteAt(x, y, null, true) === 'light').length;
  // A partial overlay can obscure the center. Confirm the unobscured region
  // rather than treating the iframe or scrim as the page's permanent paint.
  if (light > 0 && dark <= 1) {
    const exposed = lightPointsAt(.86) + lightPointsAt(.94);
    if (exposed === 6 || (light >= 3 && exposed >= 5)) return true;
  }
  // A broad image hero can obscure the first two rows. Verify light paint
  // below it, allowing deeper transparent stacks in the product content.
  if (dark === 0) {
    for (const [element, count] of imageLayers) {
      if (count < 3) continue;
      const { top, bottom, width, height } = element.getBoundingClientRect();
      if (top > .35 * innerHeight || bottom > 1.35 * innerHeight ||
          width < .75 * innerWidth || height < .25 * innerHeight) continue;
      if (bottom >= .86 * innerHeight && (count >= 6 || (!light && height >= .92 * innerHeight))) {
        for (const main of [...document.querySelectorAll('main,[role="main"]')].slice(0, 6)) {
          const below = main.getBoundingClientRect();
          if (!main.contains(element) && !main.closest('footer') && Math.abs(below.top - bottom) <= .06 * innerHeight &&
              below.width >= .75 * innerWidth && below.height >= .5 * innerHeight &&
              surface(styleFor(main)) === 'light' && classifyColor(styleFor(main).color) === 'dark') return true;
        }
      }
      if (count >= 6 && element.localName === 'img') {
        const section = element.closest('section,[role="region"]');
        let next = section?.nextElementSibling;
        // A full-width inline slide can end above a short row of promotional
        // cards. Verify the next authored reading surface, even below the fold.
        for (let sibling = 0; next?.matches('section,[role="region"]') && sibling < 3;
            sibling++, next = next.nextElementSibling) {
          const candidates = [next];
          for (let i = 0; i < candidates.length && i < 12; i++) {
            const candidate = candidates[i];
            const { top, width, height } = candidate.getBoundingClientRect();
            if (top < bottom - 2 || top > bottom + .35 * innerHeight ||
                width < .55 * innerWidth || height < .38 * innerHeight) continue;
            const style = styleFor(candidate);
            if (style.visibility === 'visible' && surface(style) === 'light' &&
                classifyColor(style.color) === 'dark') return true;
            for (const child of [...candidate.children].slice(0, 2)) candidates.push(child);
          }
        }
      }
      const videoHero = styleFor(element).backgroundImage === 'none' && element.localName !== 'img';
      if ((!light && !videoHero) || bottom > .8 * innerHeight) continue;
      let rows = 0, points = 0;
      const positionedImage = element.localName === 'img' && styleFor(element).position === 'absolute';
      // A positioned image can end just above another promotional band.
      const offsets = positionedImage ? [.025, .04, .06, .12, .17, .22, .27] : [.025, .06, .12, .2, .27];
      for (const offset of offsets) {
        const y = bottom / innerHeight + offset;
        if (y >= .97) break;
        const votes = columns.map(x => voteAt(x, y, null, positionedImage, 24));
        if (votes.includes('dark')) break;
        const lightPoints = votes.filter(vote => vote === 'light').length;
        if (lightPoints < 2) continue;
        rows++;
        points += lightPoints;
        if (rows >= 2 && points >= 5) return true;
      }
    }
  }
  // When one leading region dominates the grid, verify a light region below it.
  for (const [element, count] of darkLayers) {
    if (count < 3 || count !== dark) continue;
    const { top, bottom, width, height } = element.getBoundingClientRect();
    if (top > .35 * innerHeight || bottom > 1.1 * innerHeight ||
        width < .75 * innerWidth || height < .25 * innerHeight) continue;
    let lightRows = 0;
    let lightPoints = 0;
    for (const offset of [.025, .06, .12, .2]) {
      const y = bottom / innerHeight + offset;
      if (y >= .98) break;
      const points = lightPointsAt(y);
      if (points < 2) continue;
      lightRows++;
      lightPoints += points;
      if (lightRows >= 2 && lightPoints >= 5) return true;
    }
    // Short viewports may hide the next section behind a fixed bottom bar.
    // Verify the adjacent authored region itself, never the document canvas.
    if (bottom < .85 * innerHeight) continue;
    const section = element.closest('section,[role="region"]');
    const next = section?.nextElementSibling;
    if (!section?.closest('main,[role="main"]') || !next?.matches('section,[role="region"]')) continue;
    const candidates = [next, next.firstElementChild, next.children[1], next.children[2]];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const { top, bottom: end, width, height } = candidate.getBoundingClientRect();
      if (Math.abs(top - bottom) > .1 * innerHeight || end < bottom + .3 * innerHeight ||
          width < .75 * innerWidth || height < .35 * innerHeight) continue;
      const style = styleFor(candidate);
      if (style.visibility === 'visible' && surface(style) === 'light' && classifyColor(style.color) === 'dark') return true;
    }
  }
  return false;
}
