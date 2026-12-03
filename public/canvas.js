const MAX_PIXELS = 8 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

function checkedDimensions(width, height) {
  if (!width || !height || width > 4096 || height > 4096 || width * height > MAX_PIXELS) {
    throw new Error('图像尺寸超过限制（每边 4096 像素，最多 8 百万像素）');
  }
  return { width, height };
}

export function imageHeader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 33 && view.getUint32(0) === 0x89504e47 &&
      view.getUint32(4) === 0x0d0a1a0a && view.getUint32(8) === 13 &&
      view.getUint32(12) === 0x49484452) {
    return { type: 'image/png', ...checkedDimensions(view.getUint32(16), view.getUint32(20)) };
  }
  if (bytes.length >= 4 && view.getUint16(0) === 0xffd8) {
    let offset = 2;
    while (offset + 3 < bytes.length && bytes[offset] === 0xff) {
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
      if (offset + 2 > bytes.length) break;
      const size = view.getUint16(offset);
      if (size < 2 || offset + size > bytes.length) break;
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
        if (size < 8) break;
        return { type: 'image/jpeg', ...checkedDimensions(view.getUint16(offset + 5), view.getUint16(offset + 3)) };
      }
      offset += size;
    }
  }
  throw new Error('请选择有效的 PNG 或 JPEG 图片');
}

export async function decodeImage(bytes, header = imageHeader(bytes)) {
  const url = URL.createObjectURL(new Blob([bytes], { type: header.type }));
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    // Browsers may apply an EXIF rotation for JPEGs.
    const size = checkedDimensions(image.naturalWidth, image.naturalHeight);
    if (size.width * size.height !== header.width * header.height) throw new Error('图像尺寸与文件头不一致');
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function toPng(canvas) {
  const blob = await new Promise((resolve, reject) => canvas.toBlob(
    value => value ? resolve(value) : reject(new Error('生成 PNG 失败')), 'image/png'
  ));
  if (blob.size > MAX_IMAGE_BYTES) throw new Error('输出 PNG 超过 16 MiB 限制');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function normalizedBackground(file, width, height) {
  if (!file.size || file.size > MAX_IMAGE_BYTES) throw new Error('背景图大小须在 1 字节到 16 MiB 之间');
  checkedDimensions(width, height);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const image = await decodeImage(bytes);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  const png = await toPng(canvas);
  // Use the normalized pixels for the live preview and all later exports.
  return { png, image: canvas };
}

export const kinds = {
  image: ['▧', '图片'], data: ['◈', '监控数值'], text: ['T', '文字'], bar: ['▰', '进度条'],
  arc: ['◔', '圆环'], chart: ['⌁','图表'], clock: ['◷','时钟'], animation: ['▷','动画'], other: ['◇','其他组件']
};
export function getKind(kind) { return kinds[kind] || kinds.other; }

export function drawTheme(context, model, edits, images, grid = false) {
  const bounds = new Map();
  context.clearRect(0, 0, model.width, model.height);
  model.layers.forEach(layer => {
    const props = edits.layers[layer.id] || {};
    const { x = layer.x, y = layer.y, hidden = layer.hidden } = props;
    const image = edits.background?.id === layer.id ? edits.background.image : images.get(layer.id);
    const ratio = Math.min(1, Math.max(0, Number(layer.ratio) || 0));
    let w = Number(layer.w) || image?.naturalWidth || image?.width || 28;
    let h = Number(layer.h) || image?.naturalHeight || image?.height || 24;
    if (edits.background?.id === layer.id) { w = model.width; h = model.height; }
    let left = x;
    context.save();
    if (layer.kind === 'image' && !hidden && image) {
      context.drawImage(image, x, y, w, h);
    } else if (layer.kind === 'text' || layer.kind === 'data') {
      const fontSize = Math.max(1, Math.min(1024, (Number(layer.fontSize) || 14) * 96 / 72));
      const family = String(layer.fontName || 'Segoe UI').replace(/["\\\r\n]/g, '');
      context.font = (layer.bold ? '700 ' : '400 ') + fontSize + 'px "' + family + '", "Microsoft YaHei UI", sans-serif';
      context.textBaseline = 'top';
      context.fillStyle = layer.color || '#edf4e8';
      const value = String(layer.text ?? '').slice(0, 2048);
      const textWidth = Math.max(6, context.measureText(value).width);
      // The native data origin denotes the left side of the configured text box.
      const boxWidth = Math.max(textWidth, Number(layer.w) || 0);
      const shift = layer.alignment === 'center' ? (boxWidth - textWidth) / 2 : layer.alignment === 'right' ? boxWidth - textWidth : 0;
      left = x + shift;
      w = textWidth;
      h = Math.max(fontSize, Number(layer.h) || 0);
      if (!hidden) context.fillText(value, left, y);
    } else if (layer.kind === 'bar' && !hidden) {
      context.fillStyle = layer.backColor || '#364340';
      context.fillRect(x, y, w, h);
      context.fillStyle = layer.color || '#a4df71';
      if (h > w) context.fillRect(x, y + h * (1 - ratio), w, h * ratio);
      else context.fillRect(x, y, w * ratio, h);
    } else if (layer.kind === 'arc' && !hidden) {
      const thickness = Math.max(1, Math.min(Number(layer.lineWidth) || 5, Math.min(w, h) / 2));
      const radius = Math.max(0.5,(Math.min(w, h) - thickness) / 2);
      const start = Number.isFinite(layer.startAngle) ? layer.startAngle * Math.PI / 180 : -Math.PI / 2;
      const sweep = Number.isFinite(layer.sweepAngle) ? layer.sweepAngle * Math.PI / 180 : 2 * Math.PI;
      context.lineWidth = thickness;
      for (const [color, portion] of [[layer.backColor || '#35433d', 1], [layer.color || '#bce995', ratio]]) {
        context.strokeStyle = color;
        context.beginPath();
        context.arc(x + w / 2, y + h / 2, radius, start, start + sweep * portion, sweep < 0);
        context.stroke();
      }
    }
    context.restore();
    bounds.set(layer.id, { x:left, y, w:Math.max(1,w), h:Math.max(1,h), hidden });
  });
  if (grid) {
    context.save();
    context.lineWidth = 1;
    context.strokeStyle = 'rgba(185,220,180,.28)';
    context.beginPath();
    for (let x = 32; x < model.width; x += 32) { context.moveTo(x + .5,0); context.lineTo(x + .5,model.height); }
    for (let y = 32; y < model.height; y += 32) { context.moveTo(0,y + .5); context.lineTo(model.width,y + .5); }
    context.stroke();
    context.restore();
  }
  return bounds;
}
