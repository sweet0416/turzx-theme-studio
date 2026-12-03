import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { parseNrbf } from '../public/core/nrbf.js';
import { inspectTheme, exportTheme } from '../public/core/theme.js';
import { generateTheme } from '../public/core/generate.js';

const example = readFileSync(new URL('../public/samples/relay.turtheme', import.meta.url));

function solidPng(w, h, value = 77) {
  function chunk(type, data) {
    const payload = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of payload) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length, 0);
    payload.copy(result, 4);
    result.writeUInt32BE((~crc) >>> 0, result.length - 4);
    return result;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header[8] = 8; // grayscale, one byte per pixel
  const pixels = Buffer.alloc((w + 1) * h, value);
  for (let i = 0; i < h; i++) pixels[i * (w + 1)] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

test('independent byte baseline handles an offset view and repeated exports', () => {
  const padded = Buffer.concat([Buffer.from('prefix'), example, Buffer.from('suffix')]);
  const view = padded.subarray(6, 6 + example.length);
  const doc = inspectTheme(view);
  view.fill(0);
  const first = exportTheme(doc);
  assert.deepEqual(Buffer.from(first), example);
  assert.equal(first.byteOffset, 0);
  assert.equal(first.length, first.buffer.byteLength);
  structuredClone(first, { transfer: [first.buffer] });
  assert.deepEqual(Buffer.from(exportTheme(doc)), example);
});

test('CPU move and visibility preserve identity, native binding and every other layer', () => {
  const doc = inspectTheme(example);
  const cpu = doc.model.layers.find(layer => layer.sensor === 'CPULOAD');
  assert.ok(cpu);
  const bytes = exportTheme(doc, { layers: { [cpu.id]: { x: cpu.x + 40, hidden: true } } });
  const updated = inspectTheme(bytes);
  assert.deepEqual(updated.model.layers, doc.model.layers.map(l => l.id === cpu.id
    ? { ...l, x: l.x + 40, hidden: true } : l));
  assert.deepEqual(Buffer.from(exportTheme(updated, { layers: { [cpu.id]: { x: cpu.x, hidden: false } } })), example);
  assert.throws(() => exportTheme(doc, { layers: { [cpu.id]: { sensor: 'RAMLOAD' } } }));
  assert.throws(() => exportTheme(doc, { layers: { missing: { x: 14 } } }));
});

test('variable-length background, original, zoom and preview survive native re-import', () => {
  const doc = inspectTheme(example);
  const { backgroundId, width, height } = doc.model;
  assert.notEqual(backgroundId, null);
  const png = solidPng(width, height);
  const thumbnail = solidPng(width, height, 42);
  const result = inspectTheme(exportTheme(doc, {
    background: { id: backgroundId, png }, previewPng: thumbnail,
  }));
  const slot = result.slots.get(backgroundId);
  assert.deepEqual(Buffer.from(slot.image.data.bytes), png);
  assert.deepEqual(Buffer.from(slot.original.data.bytes), png);
  assert.equal(slot.zoom.value, 1);
  assert.deepEqual(Buffer.from(result.model.preview), thumbnail);
  assert.deepEqual(result.model.layers.map(l => l.sensor), doc.model.layers.map(l => l.sensor));
  assert.throws(() => exportTheme(doc, { background: { id: backgroundId, png: solidPng(1, 2) } }));
  png[png.length - 1] ^= 1;
  assert.throws(() => exportTheme(doc, { background: { id: backgroundId, png } }));
});

test('shared thumbnail/background stays viewable and refuses independent image writes', () => {
  const original = inspectTheme(example);
  const graph = parseNrbf(example);
  const ref = graph.root.fields.get('<themePic>k__BackingField');
  const modified = Buffer.from(example);
  assert.equal(modified[ref.start], 9); // member reference
  modified.writeInt32LE(original.slots.get(original.model.backgroundId).image.object.id, ref.start + 1);
  const doc = inspectTheme(modified);
  assert.equal(doc.model.canUpdatePreview, false);
  assert.equal(doc.model.backgroundId, null);
  assert.deepEqual(Buffer.from(exportTheme(doc)), modified);
  assert.throws(() => exportTheme(doc, { background: { id: original.model.backgroundId, png: example } }));
  assert.throws(() => exportTheme(doc, { previewPng: example }));
});

test('generates native named theme with real independently styled sensor fields', () => {
  const seed = inspectTheme(example).model;
  const recipe = {
    name: '山岚与霓虹'.repeat(10), // multi-byte length prefix spans two bytes
    background: solidPng(seed.width, seed.height), previewPng: solidPng(seed.width, seed.height, 180),
    sensors: ['CPULOAD', 'GPULOAD', 'RAMLOAD'].map((key, i) => ({
      key, x: 80 + 30 * i, y: 90 + i, size: 32 + i, hidden: i === 1,
      color: ['#e32636', '#6f2da8', '#8bc34a'][i],
    })),
  };
  const output = generateTheme(example, recipe);
  const doc = inspectTheme(output);
  assert.equal(doc.model.name, recipe.name);
  assert.deepEqual(Buffer.from(doc.model.preview), recipe.previewPng);
  assert.deepEqual(Buffer.from(doc.slots.get(doc.model.backgroundId).original.data.bytes), recipe.background);
  for (const sensor of recipe.sensors) {
    const layer = doc.model.layers.find(l => l.sensor === sensor.key);
    assert.deepEqual([layer.x, layer.y, layer.fontSize, layer.hidden, layer.color],
      [sensor.x, sensor.y, sensor.size, sensor.hidden, sensor.color + 'ff']);
  }
  assert.throws(() => generateTheme(output, recipe), /原创模板/);
  assert.throws(() => generateTheme(example, { ...recipe, name: '../file' }));
  assert.throws(() => generateTheme(example, { ...recipe, sensors: Array(3).fill(recipe.sensors[0]) }));
  const badSeed = Buffer.from(example);
  badSeed[badSeed.length - 1] ^= 1;
  assert.throws(() => generateTheme(badSeed, recipe), /原创模板/);
});
