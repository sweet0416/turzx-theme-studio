import { inspectTheme, collectEdits, applyPatches } from './theme.js';

const seedDigest = '1e512dd1330caeaf2b11c134923dc65195b4eae0160bec4d046f8c24b117d7bd';
const seedLength = 366500;
const sensorKeys = ['CPULOAD', 'GPULOAD', 'RAMLOAD'];

// The studio also operates over LAN HTTP, where Web Crypto digest is unavailable.
// Pin the exact original template before permitting template-specific field edits.
const roundConstants = Uint32Array.of(
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2);

function sha256(bytes) {
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bytes.length * 8);
  const hash = Uint32Array.of(0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
    0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19);
  const words = new Uint32Array(64);
  const rotate = (n, bits) => (n >>> bits) | (n << (32 - bits));
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const p = words[i - 15], q = words[i - 2];
      words[i] = words[i - 16] + (rotate(p, 7) ^ rotate(p, 18) ^ (p >>> 3)) +
        words[i - 7] + (rotate(q, 17) ^ rotate(q, 19) ^ (q >>> 10));
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) +
        roundConstants[i] + words[i]) >>> 0;
      const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a,b,c,d,e,f,g,h].forEach((n, i) => { hash[i] += n; });
  }
  return Array.from(hash, n => n.toString(16).padStart(8, '0')).join('');
}

function namePayload(name) {
  if (typeof name !== 'string' || !name.trim() || [...name].length > 80 ||
      /[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error('请输入最多 80 字、可用作文件名的主题名称');
  }
  const utf8 = new TextEncoder().encode(name);
  // NRBF BinaryObjectString uses a .NET 7-bit encoded byte count.
  const prefix = [];
  let remaining = utf8.length;
  while (remaining >= 128) { prefix.push((remaining & 127) | 128); remaining >>>= 7; }
  prefix.push(remaining);
  const output = new Uint8Array(prefix.length + utf8.length);
  output.set(prefix);
  output.set(utf8, prefix.length);
  return output;
}

function setInteger(patches, slot, type, value) {
  if (slot?.type !== type) throw new Error('原创模板字段与预期不符');
  const bytes = new Uint8Array(slot.end - slot.start);
  const view = new DataView(bytes.buffer);
  if (type === 'Int32') view.setInt32(0, value, true);
  else if (type === 'Int64') view.setBigInt64(0, BigInt(value), true);
  else view.setInt16(0, value, true);
  patches.push({ start: slot.start, end: slot.end, bytes });
}

/** Create a native theme from the bundled original and a bounded drawing recipe. */
export function generateTheme(seedBytes, recipe) {
  if (!(seedBytes instanceof Uint8Array) || seedBytes.length !== seedLength || sha256(seedBytes) !== seedDigest) {
    throw new Error('生成主题需要内置的原创模板');
  }
  if (!recipe || !(recipe.background instanceof Uint8Array) || !(recipe.previewPng instanceof Uint8Array) ||
      !Array.isArray(recipe.sensors) || recipe.sensors.length !== sensorKeys.length) {
    throw new Error('生成主题需要背景、预览图和三个监控项');
  }
  const encodedName = namePayload(recipe.name);
  const doc = inspectTheme(seedBytes);
  const { graph, model } = doc;
  const rootName = graph.objects.get(graph.root.fields.get('<name>k__BackingField').value.ref);
  const patches = [{ start: rootName.start + 5, end: rootName.end, bytes: encodedName }];
  const layers = {};
  const used = new Set();
  for (const sensor of recipe.sensors) {
    if (!sensor || !sensorKeys.includes(sensor.key) || used.has(sensor.key) ||
        !Number.isInteger(sensor.size) || sensor.size < 1 || sensor.size > 256 ||
        typeof sensor.hidden !== 'boolean' || typeof sensor.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(sensor.color) ||
        !Number.isInteger(sensor.x) || sensor.x < 0 || sensor.x >= model.width ||
        !Number.isInteger(sensor.y) || sensor.y < 0 || sensor.y >= model.height) {
      throw new Error('监控项的名称、坐标、字号、颜色或可见性无效');
    }
    used.add(sensor.key);
    const layer = model.layers.find(l => l.sensor === sensor.key);
    layers[layer.id] = { x: sensor.x, y: sensor.y, hidden: sensor.hidden };
    const node = graph.objects.get(layer.id);
    const font = graph.resolve(node.fields.get('<fontConfig>k__BackingField').value);
    const color = graph.resolve(font.fields.get('<color>k__BackingField').value);
    // In this pinned template each font and ARGB value is independent.
    setInteger(patches, font.fields.get('<size>k__BackingField'), 'Int32', sensor.size);
    setInteger(patches, color.fields.get('state'), 'Int16', 2);
    setInteger(patches, color.fields.get('knownColor'), 'Int16', 0);
    setInteger(patches, color.fields.get('value'), 'Int64', 0xff000000 + parseInt(sensor.color.slice(1), 16));
  }
  patches.push(...collectEdits(doc, {
    layers, background: { id: model.backgroundId, png: recipe.background }, previewPng: recipe.previewPng,
  }));
  return applyPatches(doc.baseline, patches);
}
