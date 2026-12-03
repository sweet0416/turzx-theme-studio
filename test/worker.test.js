import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createHandler } from '../public/worker.js';

const source = new Uint8Array(readFileSync(new URL('../public/samples/relay.turtheme', import.meta.url)));
const open = (handle) => handle({ id: 1, action: 'open', bytes: source.slice().buffer });

test('a failed open preserves the active theme, a replacement invalidates the previous id', () => {
  const handle = createHandler();
  const first = open(handle);
  assert.equal(first.model.name, 'Alpine Relay');
  assert.throws(() => handle({ id: 2, action: 'open', bytes: new ArrayBuffer(8) }));
  const exportDoc = () => handle({ id: 3, action: 'export', documentId: first.documentId, edits: {} });
  assert.deepEqual(new Uint8Array(exportDoc().bytes), source);
  const next = open(handle);
  assert.notEqual(next.documentId, first.documentId);
  assert.throws(exportDoc);
});

test('transfer of an export does not detach the baseline or accumulate earlier edits', () => {
  const handle = createHandler();
  const { documentId, model } = open(handle);
  const target = model.layers.find(l => l.kind === 'data');
  assert.ok(target);
  const exportDoc = edits => handle({ id: 2, action: 'export', documentId, edits });
  const first = exportDoc({ layers: { [target.id]: { x: target.x + 40 } } });
  const copy = structuredClone(first.bytes, { transfer: [first.bytes] });
  assert.equal(first.bytes.byteLength, 0);
  const moved = createHandler()({ id: 1, action: 'open', bytes: copy });
  assert.equal(moved.model.layers.find(l => l.id === target.id).x, target.x + 40);
  assert.deepEqual(new Uint8Array(exportDoc({}).bytes), source);
});
