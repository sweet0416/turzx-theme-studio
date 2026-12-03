import { MAX_THEME_BYTES, parseNrbf } from './nrbf.js';
import { checkReplacement, pngSize, safeDimensions } from './png.js';

const MAX_LAYERS = 512;
const knownColors = new Map([
  [27, '#ffffff00'], [35, '#000000'], [37, '#0000ff'], [66, '#ff1493'],
  [73, '#ff00ff'], [79, '#008000'], [104, '#00ff00'], [108, '#800000'],
  [141, '#ff0000'], [150, '#c0c0c0'], [164, '#ffffff'],
]);
const kinds = new Map(Object.entries({
  GraphImage: 'image', GraphStatuBar: 'bar', GraphArchBar: 'arc', GraphAnimation: 'animation',
  GraphClock: 'clock', GraphLine: 'chart',
}));

// Base-class fields are prefixed by the native serializer. Never resolve field
// names supplied by the editor; editable fields are selected by this adapter.
function field(node, name) {
  if (node?.kind !== 'class') return undefined;
  const backing = '<' + name + '>k__BackingField';
  for (const prefix of ['', 'GraphItem+', 'GraphImage+', 'Collection`1+']) {
    const found = node.fields.get(prefix + backing) ?? node.fields.get(prefix + name);
    if (found) return found;
  }
}

function value(graph, object, name) {
  return graph.resolve(field(object, name)?.value);
}

function numeric(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function str(value, fallback = '') {
  return typeof value === 'string' ? value.slice(0, 512) : fallback;
}

function color(graph, object, fallback) {
  const state = value(graph, object, 'state');
  if (state & 2) {
    const raw = value(graph, object, 'value');
    if (typeof raw !== 'bigint' && typeof raw !== 'number') return fallback;
    const argb = (Number(raw) >>> 0).toString(16).padStart(8, '0');
    return '#' + argb.slice(2) + argb.slice(0, 2);
  }
  return knownColors.get(value(graph, object, 'knownColor')) ?? fallback;
}

function bitmap(graph, owner, member) {
  const object = value(graph, owner, member);
  if (object?.className !== 'System.Drawing.Bitmap') return null;
  const data = value(graph, object, 'Data');
  if (data?.kind !== 'bytes') return null;
  return { object, data, size: pngSize(data.bytes) };
}

function referenceCounts(graph) {
  const counts = new Map();
  function count(v) {
    if (v && typeof v === 'object' && 'ref' in v) counts.set(v.ref, (counts.get(v.ref) || 0) + 1);
  }
  for (const node of graph.objects.values()) {
    if (node.kind === 'class') for (const slot of node.fields.values()) count(slot.value);
    if (node.kind === 'array') for (const v of node.items) count(v);
  }
  return counts;
}

// The resized bitmap and original bitmap may intentionally share an object
// or a Data array. Other references mean that a local replacement is ambiguous.
function exclusiveBitmaps(bitmaps, counts) {
  if (bitmaps.some(b => !b?.size)) return false;
  const bitmapUses = new Map(), dataUses = new Map();
  for (const { object, data } of bitmaps) {
    if (!bitmapUses.has(object.id)) dataUses.set(data.id, (dataUses.get(data.id) || 0) + 1);
    bitmapUses.set(object.id, (bitmapUses.get(object.id) || 0) + 1);
  }
  return [...bitmapUses, ...dataUses].every(([id, expected]) => counts.get(id) === expected);
}

function graphItems(graph) {
  const collection = value(graph, graph.root, 'GraphList');
  const list = value(graph, collection, 'items');
  const array = value(graph, list, '_items');
  const size = value(graph, list, '_size');
  if (!Number.isInteger(size) || size < 0 || size > MAX_LAYERS ||
      array?.kind !== 'array' || size > array.items.length) throw new Error('主题图层列表无效或超过 512 层');
  return array.items.slice(0, size).map(graph.resolve);
}

/** Read a private byte baseline, a UI model, and spans for reversible edits. */
export function inspectTheme(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_THEME_BYTES) throw new Error('主题文件过大或无效');
  const baseline = new Uint8Array(bytes);
  const graph = parseNrbf(baseline);
  if (graph.root.className !== 'UsbMonitorL.Theme') throw new Error('请选择 TURZX V3 原生 .turtheme 主题');
  const read = (node, key) => value(graph, node, key);
  const width = read(graph.root, 'width'), height = read(graph.root, 'height');
  if (!safeDimensions(width, height)) throw new Error('主题画布尺寸无效或超出限制');
  const videoName = str(read(graph.root, 'videoName'));
  const counts = referenceCounts(graph);
  const preview = bitmap(graph, graph.root, 'themePic');
  const images = new Map();
  let previewPixels = 0;
  function displayImage(image) {
    if (!image?.size) return null;
    if (images.has(image.data.id)) return images.get(image.data.id);
    previewPixels += image.size.w * image.size.h;
    if (previewPixels > 32 * 1024 * 1024) throw new Error('主题预览图像总尺寸超出限制');
    const copy = image.data.bytes.slice();
    images.set(image.data.id, copy);
    return copy;
  }
  const model = {
    name: str(read(graph.root, 'name'), 'TURZX'), width, height, videoName, backgroundId: null,
    preview: displayImage(preview), canUpdatePreview: exclusiveBitmaps([preview], counts), layers: [],
  };
  const slots = new Map();
  for (const node of graphItems(graph)) {
    if (node?.kind !== 'class' || slots.has(node.id)) throw new Error('图层记录无效或被重复引用');
    const type = node.className.replace(/^UsbMonitorL\./, '');
    const nativeKind = read(node, 'TypeName');
    const kind = type === 'GraphItem' && ['Data', 'Text'].includes(nativeKind)
      ? nativeKind.toLowerCase() : (kinds.get(type) || 'other');
    const posX = field(node, 'posX'), posY = field(node, 'posY'), hide = field(node, 'hide');
    const x = numeric(posX?.value), y = numeric(posY?.value);
    const image = bitmap(graph, node, 'bitmap');
    const original = bitmap(graph, node, 'O_bitmap');
    const zoom = field(node, 'zoom_rate');
    const font = read(node, 'fontConfig'), data = read(node, 'm_data');
    const label = str(read(node, '_DisplayName'), str(nativeKind, type));
    const text = str(read(data, 'content')) || str(read(data, read(data, 'ShowUnit') ? 'ValueWithUnit' : '_Value')) ||
      str(read(data, '_Value')) || (kind === 'text' ? label.replace(/^Text--/, '') : '');
    const fontSize = Math.min(500, Math.max(1, numeric(read(font, 'size'), 14)));
    const diameter = numeric(read(node, 'diameter'));
    const w = image?.size?.w ?? (diameter || numeric(read(node, 'width') ?? read(node, '_width')));
    const h = image?.size?.h ?? (diameter || numeric(read(node, 'height') ?? read(node, '_height')));
    const coversCanvas = x <= 0 && y <= 0 && x + w >= width && y + h >= height;
    const replaceable = kind === 'image' && !videoName && coversCanvas && zoom?.type === 'Double' &&
      posX?.type === 'Int32' && posY?.type === 'Int32' && exclusiveBitmaps([image, original], counts);
    // Unknown classes and the video playback layer keep all native fields verbatim.
    const supported = kind !== 'other' && kind !== 'animation';
    const movable = supported && kind !== 'clock' && posX?.type === 'Int32' && posY?.type === 'Int32';
    const canHide = supported && hide?.type === 'Boolean';
    const align = str(read(read(font, 'alignment'), 'displayName')).toLowerCase();
    const layer = {
      id: node.id, label, kind, x, y, hidden: hide?.value === true, w, h, movable, canHide, replaceable,
      fontSize, fontName: str(read(font, 'name'), 'sans-serif'), bold: read(font, 'isBold') === true,
      alignment: ['center', 'right'].includes(align) ? align : 'left',
      color: color(graph, read(font, 'color') ?? read(node, 'FrontColor') ?? read(node, 'LineColor'), '#e7edf2'),
      backColor: color(graph, read(node, 'BackColor'), '#303943'),
      text, sensor: str(read(data, 'DataName')), ratio: Math.min(1, Math.max(0, numeric(read(data, 'Rate'), 0.5))),
      direction: numeric(read(node, 'direction')), lineWidth: numeric(read(node, 'archWidth') ?? read(node, 'lineWidth'), 1),
      startAngle: numeric(read(node, 'startPer')) * 3.6 - 90, sweepAngle: numeric(read(node, 'totalAngel'), 360),
      image: displayImage(image),
    };
    if (replaceable && model.backgroundId === null) model.backgroundId = node.id;
    slots.set(node.id, { layer, posX, posY, hide, image, original, zoom });
    model.layers.push(layer);
  }
  return { model, baseline, slots, preview, graph };
}

function numberBytes(n, type) {
  const bytes = new Uint8Array(type === 'Double' ? 8 : 4);
  const view = new DataView(bytes.buffer);
  if (type === 'Double') view.setFloat64(0, n, true);
  else view.setInt32(0, n, true);
  return bytes;
}

function checkKeys(object, allowed, context) {
  if (!object || typeof object !== 'object' || Array.isArray(object) ||
      Object.keys(object).some(k => !allowed.includes(k))) throw new Error(context + '包含无效字段');
}

export function collectEdits(document, edits = {}) {
  const { model, slots, preview } = document;
  checkKeys(edits, ['layers', 'background', 'previewPng'], '编辑请求');
  const patches = [];
  function patchField(slot, bytes) {
    if (slot.end - slot.start !== bytes.length) throw new Error('原生字段长度不符');
    patches.push({ start: slot.start, end: slot.end, bytes });
  }
  if (edits.layers != null) {
    if (typeof edits.layers !== 'object' || Array.isArray(edits.layers) || Object.keys(edits.layers).length > MAX_LAYERS) {
      throw new Error('无效的图层编辑列表');
    }
    for (const [id, changes] of Object.entries(edits.layers)) {
      const slot = slots.get(Number(id));
      if (!slot || String(slot.layer.id) !== id) throw new Error('找不到要编辑的图层');
      checkKeys(changes, ['x', 'y', 'hidden'], '图层编辑');
      for (const [key, v] of Object.entries(changes)) {
        if (key === 'hidden') {
          if (!slot.layer.canHide || typeof v !== 'boolean') throw new Error('该图层不支持此显隐修改');
          if (v !== slot.hide.value) patchField(slot.hide, Uint8Array.of(v ? 1 : 0));
        } else {
          if (!slot.layer.movable || !Number.isInteger(v) || Math.abs(v) > 32768) throw new Error('该图层位置无效或不可修改');
          const source = key === 'x' ? slot.posX : slot.posY;
          if (v !== source.value) patchField(source, numberBytes(v, 'Int32'));
        }
      }
    }
  }
  function replaceBitmaps(images, png) {
    checkReplacement(png, model.width, model.height);
    // NRBF references IDs, not byte offsets. Only the byte-array length and its
    // contents change. Splicing all original spans at once preserves later IDs.
    const seen = new Set();
    for (const { data } of images) {
      if (seen.has(data.id)) continue;
      seen.add(data.id);
      patches.push({ start: data.lengthStart, end: data.lengthStart + 4, bytes: numberBytes(png.length, 'Int32') });
      patches.push({ start: data.dataStart, end: data.end, bytes: png });
    }
  }
  if (edits.background != null) {
    checkKeys(edits.background, ['id', 'png'], '替换背景');
    const slot = slots.get(edits.background.id);
    if (!slot?.layer.replaceable) throw new Error('该图层无法安全地替换背景');
    replaceBitmaps([slot.image, slot.original], edits.background.png);
    // Both stored forms now have the native canvas size.
    if (slot.zoom.value !== 1) patchField(slot.zoom, numberBytes(1, 'Double'));
    const positions = edits.layers?.[slot.layer.id] ?? {};
    for (const [key, position] of [['x', slot.posX], ['y', slot.posY]]) {
      if (!Object.hasOwn(positions, key) && position.value !== 0) patchField(position, numberBytes(0, 'Int32'));
    }
  }
  if (edits.previewPng != null) {
    if (!model.canUpdatePreview) throw new Error('此主题的预览图不可独立替换');
    replaceBitmaps([preview], edits.previewPng);
  }
  return patches;
}

/** Apply validated edits in original-span order. The output owns its byte range. */
export function applyPatches(baseline, patches) {
  patches.sort((a, b) => a.start - b.start);
  let length = baseline.length, previous = 0;
  for (const { start, end, bytes } of patches) {
    if (start < previous || end < start || end > baseline.length) throw new Error('主题修改范围重叠');
    previous = end;
    length += bytes.length - (end - start);
  }
  if (length > MAX_THEME_BYTES) throw new Error('导出文件超过 40 MiB，请使用更小的图片');
  const result = new Uint8Array(length);
  let read = 0, write = 0;
  for (const { start, end, bytes } of patches) {
    result.set(baseline.subarray(read, start), write);
    write += start - read;
    result.set(bytes, write);
    write += bytes.length;
    read = end;
  }
  result.set(baseline.subarray(read), write);
  return result;
}

export function exportTheme(document, edits = {}) {
  return applyPatches(document.baseline, collectEdits(document, edits));
}
