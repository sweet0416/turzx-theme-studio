// The UI decodes user images and supplies a freshly rasterized PNG at canvas size.
// Read only bounded image metadata before handing native preview images to the browser.
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
export const MAX_IMAGE_PIXELS = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const IHDR = 0x49484452, IDAT = 0x49444154, IEND = 0x49454e44, ACTL = 0x6163544c;

export function safeDimensions(w, h) {
  return Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 &&
    w <= 4096 && h <= 4096 && w * h <= MAX_IMAGE_PIXELS;
}

export function pngSize(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 45 || bytes.length > MAX_IMAGE_BYTES ||
      signature.some((b, i) => b !== bytes[i])) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR) return null;
  const w = view.getUint32(16), h = view.getUint32(20);
  return safeDimensions(w, h) ? { w, h } : null;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n >>> 0;
});

export function checkReplacement(bytes, width, height) {
  const size = pngSize(bytes);
  if (!size || size.w !== width || size.h !== height) {
    throw new Error(`替换图必须是 ${width} × ${height} 的 PNG，大小不超过 16 MiB`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8, chunks = 0, hasData = false;
  while (pos <= bytes.length - 12 && ++chunks <= 16384) {
    const length = view.getUint32(pos);
    const tag = view.getUint32(pos + 4);
    if (length > bytes.length - pos - 12 || tag === ACTL || (tag === IHDR && pos !== 8)) break;
    const end = pos + 8 + length;
    let crc = 0xffffffff;
    for (let i = pos + 4; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
    if (view.getUint32(end) !== ((~crc) >>> 0)) break;
    pos = end + 4;
    if (tag === IDAT && length) hasData = true;
    if (tag === IEND) {
      if (length === 0 && hasData && pos === bytes.length) return;
      break;
    }
  }
  throw new Error('无法使用该 PNG，请重新选择静态图片');
}
