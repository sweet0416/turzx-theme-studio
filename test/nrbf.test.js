import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseNrbf } from '../public/core/nrbf.js';

// Tiny, independently authored records. No vendor data is present.
const i32 = n => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n);
  return b;
};
const octets = (...values) => Buffer.from(values);
const text = s => {
  const b = Buffer.from(s);
  assert.ok(b.length < 128);
  return Buffer.concat([octets(b.length), b]);
};
const header = Buffer.concat([octets(0), i32(1), i32(-1), i32(1), i32(0)]);
const ref = id => Buffer.concat([octets(9), i32(id)]);
const stream = (...parts) => Buffer.concat([header, ...parts, octets(11)]);

function makeGraph() {
  // Root fields: Int32 X, Object image, Object list, String name.
  return stream(
    octets(12), i32(2), text('Studio.Types'),
    octets(5), i32(1), text('Example.Theme'), i32(4),
    text('X'), text('image'), text('list'), text('name'),
    octets(0, 2, 2, 1), octets(8), i32(2),
    i32(-20), ref(3), ref(4), ref(5),
    octets(15), i32(3), i32(4), octets(2, 3, 7, 9, 17),
    octets(16), i32(4), i32(5), ref(3), octets(13, 3), ref(5),
    octets(6), i32(5), text('Studio')
  );
}

test('resolves forward references, preserves shared identity and tracks exact primitive/array spans', () => {
  const bytes = Buffer.concat([makeGraph(), Buffer.alloc(12)]);
  const graph = parseNrbf(bytes);
  const { root, resolve } = graph;
  assert.equal(root.className, 'Example.Theme');
  const x = root.fields.get('X');
  assert.equal(x.type, 'Int32');
  assert.equal(x.value, -20);
  assert.equal(x.end - x.start, 4);
  assert.equal(bytes.readInt32LE(x.start), -20);
  const img = resolve(root.fields.get('image').value);
  const arr = resolve(root.fields.get('list').value);
  assert.equal(bytes.readInt32LE(img.lengthStart), 4);
  assert.deepEqual([...bytes.subarray(img.dataStart, img.end)], [3, 7, 9, 17]);
  assert.equal(resolve(arr.items[0]), img);
  assert.deepEqual(arr.items.slice(1, 4), [null, null, null]);
  assert.equal(resolve(arr.items[4]), 'Studio');
  assert.equal(graph.messageEnd, bytes.length - 12);
});

test('shared class metadata is read once and produces distinct field spans', () => {
  const input = stream(
    octets(4), i32(1), text('Point'), i32(1), text('x'), octets(0, 8), i32(12),
    octets(1), i32(3), i32(1), i32(48)
  );
  const { root, objects } = parseNrbf(input);
  const second = objects.get(3).fields.get('x');
  assert.equal(root.fields.get('x').value, 12);
  assert.equal(second.value, 48);
  assert.ok(second.start > root.fields.get('x').end);
});

test('rejects truncated or unsupported theme records and dangling references', () => {
  assert.throws(() => parseNrbf(makeGraph().subarray(0, 28)));
  assert.throws(() => parseNrbf(stream(octets(21))));
  assert.throws(() => parseNrbf(Buffer.concat([makeGraph(), octets(0, 1)])));
  assert.throws(() => parseNrbf(stream(octets(16), i32(1), i32(1), ref(44))));
  assert.throws(() => parseNrbf(stream(octets(6), i32(1), text('a'), octets(6), i32(1), text('b'))));
});

test('bounds arrays, null runs, declared lengths and cumulative expansion', () => {
  assert.throws(() => parseNrbf(stream(octets(16), i32(1), i32(1), octets(14), i32(2))));
  assert.throws(() => parseNrbf(stream(octets(15), i32(1), i32(-1), octets(2))));
  assert.throws(() => parseNrbf(stream(octets(16), i32(1), i32(2_000_000))));
  const arrays = [1, 2].map(id => Buffer.concat([
    octets(16), i32(id), i32(100_000), octets(14), i32(100_000),
  ]));
  assert.throws(() => parseNrbf(stream(...arrays)));
});

test('object field names remain ordinary map keys', () => {
  const graph = parseNrbf(stream(
    octets(4), i32(1), text('Custom'), i32(1), text('__proto__'), octets(0, 1), octets(1)
  ));
  assert.equal(graph.root.fields.get('__proto__').value, true);
});

const corpus = process.env.TURZX_THEME_DIR;
test('optional native theme corpus resolves canvas and graph list', { skip: !corpus }, () => {
  const files = readdirSync(corpus).filter(name => name.toLowerCase().endsWith('.turtheme'));
  assert.ok(files.length);
  for (const file of files) {
    const graph = parseNrbf(readFileSync(join(corpus, file)));
    assert.equal(graph.root.className, 'UsbMonitorL.Theme', file);
    assert.ok(graph.root.fields.get('<width>k__BackingField').value > 0, file);
    assert.ok(graph.root.fields.get('<height>k__BackingField').value > 0, file);
    assert.equal(graph.resolve(graph.root.fields.get('<GraphList>k__BackingField').value).kind, 'class', file);
  }
});
