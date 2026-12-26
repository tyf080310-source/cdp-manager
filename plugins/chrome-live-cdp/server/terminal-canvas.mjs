// This function is serialized into an isolated world. The caller has already
// checked terminal identity, sensitivity, visibility and occlusion.
export function readCanvas(term) {
  try {
    const screen = term.querySelector(':scope > .xterm-screen');
    if (!screen) return null;
    const canvases = screen.querySelectorAll('canvas');
    if (!canvases.length || canvases.length > 12) return null;
    const opacity = style => style.display === 'none' || style.visibility !== 'visible' ||
      style.contentVisibility === 'hidden' ? 0 : Number(style.opacity);
    const unsupported = style => [style.clipPath, style.maskImage, style.filter, style.transform]
      .some(v => v && v !== 'none') || (style.mixBlendMode && style.mixBlendMode !== 'normal');
    const style = getComputedStyle(screen);
    if (opacity(style) !== 1 || unsupported(style)) return null;

    // A terminal can be only partly in view. Never read beyond its visible screen.
    const bounds = term.getBoundingClientRect(), view = screen.getBoundingClientRect();
    const left = Math.ceil(Math.max(0, bounds.left, view.left));
    const top = Math.ceil(Math.max(0, bounds.top, view.top));
    const width = Math.floor(Math.min(innerWidth, bounds.right, view.right)) - left;
    const height = Math.floor(Math.min(innerHeight, bounds.bottom, view.bottom)) - top;
    if (!(width >= 32 && height >= 8 && width * height <= 12000000)) return null;

    const layers = [];
    let density = 1;
    for (const canvas of canvases) {
      // xterm layers are direct siblings. Nested canvases could have separate
      // clipping or stacking contexts that cannot be reconstructed safely.
      if (canvas.parentElement !== screen) return null;
      const css = getComputedStyle(canvas), alpha = opacity(css);
      if (alpha === 0) continue;
      const r = canvas.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || r.right <= left || r.bottom <= top ||
          r.left >= left + width || r.top >= top + height) continue;
      if (!(alpha > 0 && alpha <= 1) || unsupported(css) ||
          (css.objectFit && css.objectFit !== 'fill') || !canvas.width || !canvas.height ||
          canvas.width * canvas.height > 33554432) return null;
      const extra = /\bxterm-(?:cursor|selection|link|underline)-layer\b/.test(canvas.className);
      layers.push({canvas, r, alpha, extra, z:Number(css.zIndex) || 0});
      if (!extra) density = Math.max(density, Math.min(canvas.width/r.width, canvas.height/r.height));
    }
    if (!layers.some(layer => !layer.extra)) return null;
    layers.sort((a,b) => a.z - b.z); // stable DOM order on equal z-index

    const scale = Math.min(density, 1800/width, 1400/height);
    const out = document.createElement('canvas');
    out.width = Math.round(width * scale);
    out.height = Math.round(height * scale);
    const ctx = out.getContext('2d', {willReadFrequently:true});
    if (!ctx) return null;
    const sx = out.width / width, sy = out.height / height;

    // Look for several separate strokes spread across multiple character cells.
    // A flat background, rectangular cursor or highlighted rectangle is insufficient.
    function hasInk() {
      const w = out.width, h = out.height;
      const pixels = ctx.getImageData(0, 0, w, h).data;
      let lines = 0;
      for (let y = 0; y < h; ++y) {
        let first = -1, last = -1, edges = 0;
        for (let x = 1, p = 4*(y*w + 1); x < w; ++x, p += 4) {
          const a = pixels[p+3], b = pixels[p-1];
          if (Math.abs(a-b) < 24 && (Math.min(a,b) < 24 ||
              (Math.abs(pixels[p]-pixels[p-4]) < 24 &&
               Math.abs(pixels[p+1]-pixels[p-3]) < 24 &&
               Math.abs(pixels[p+2]-pixels[p-2]) < 24))) continue;
          if (first < 0) first = x;
          if (x-last >= 2) { ++edges; last = x; }
          if (edges >= 6 && x-first >= 24*sx) {
            if (++lines >= 2) return true;
            break;
          }
        }
      }
      return false;
    }

    let checked = false;
    for (const {canvas, r, alpha, extra} of layers) {
      // Never getContext on the source: it may be a WebGL canvas. A discarded
      // WebGL buffer can draw as all zeros without raising an exception.
      ctx.globalAlpha = alpha;
      ctx.drawImage(canvas, (r.left-left)*sx, (r.top-top)*sy, r.width*sx, r.height*sy);
      checked = !extra && /\bxterm-(?:webgl|text)-layer\b/.test(canvas.className);
      if (checked && !hasInk()) return null;
    }
    if (!checked && !hasInk()) return null;
    const url = out.toDataURL('image/png');
    const prefix = 'data:image/png;base64,';
    if (!url.startsWith(prefix+'iVBORw0KGgo') || url.length > prefix.length + 5592408) return null;
    const data = url.slice(prefix.length);
    return data.length % 4 === 0 ? data : null;
  } catch {
    // Tainted canvas, lost context, unsupported renderers and encoder errors
    // all fall back to the caller's independently guarded terminal screenshot.
    return null;
  }
}
