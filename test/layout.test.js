import test from 'node:test';
import assert from 'node:assert/strict';
import { placeLabel } from '../public/core/layout.js';

test('measured labels stay inside the frame and clear the reserved live-value area', () => {
  const box = {x:1180,y:655,w:100,h:65};
  const fits = {x:100,y:20,w:180,h:36};
  assert.deepEqual(placeLabel(fits,[box]),fits);
  const label = placeLabel({x:1260,y:715,w:150,h:36},[box]);
  assert.ok(label.x >= 0 && label.x + label.w <= 1280 && label.y >= 0 && label.y + label.h <= 720);
  assert.ok(label.x + label.w <= box.x || label.y + label.h <= box.y);
});
