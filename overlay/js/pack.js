// Overlay replacement for 奇岩版天堂/website/js/pack.js
//
// All /gfx/*.png and /data/maps/m*/p*.png assets in the mirror are already
// decrypted plaintext PNGs. Load them natively so the browser decodes them off
// the main thread and HTTP-caches them; no /api/packkey, fetch, XOR scramble,
// or Blob/objectURL pipeline is needed.

export const isPacked = () => false;

export function scramble(data) {
  // Kept as a harmless export for API compatibility. Nothing calls it in the
  // overlay client because isPacked() is always false.
  return data;
}

export function setSrc(img, url) {
  img.src = url;
}

export function prefetch(url) {
  if (!url) return;
  const image = new Image();
  image.decoding = 'async';
  image.src = url;
}
