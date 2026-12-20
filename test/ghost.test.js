import { test } from 'node:test';
import assert from 'node:assert/strict';
import { miniState, position } from '../public/telemetry/ghost.js';
import { mergeStyle } from '../public/telemetry/overlay.js';

test('Минисекторы меняются на отсечке и при перемотке', () => {
  const p = { laps: [{ t: 30 }, { t: 30 }], markers: [5, 35, 65], cuts: [15, 25, 45] };
  assert.equal(miniState(p, 4), null);
  assert.equal(miniState(p, 15).index, 1);
  assert.equal(miniState(p, 20).progress, 0.5);
  assert.equal(miniState(p, 35).parts.length, 2);
  assert.equal(miniState(p, 35).index, 0);
  assert.equal(miniState(p, 65), null);
  assert.equal(miniState(p, 9).index, 0);
  p.cuts = [45];
  assert.equal(miniState(p, 9), null);
});

test('Стили Ghost независимы, старый JSON получает значения по умолчанию', () => {
  const first = mergeStyle({ anchor: 'tl' });
  const second = mergeStyle(first);
  assert.equal(position({ style: first }), 'br');
  second.ghost.anchor = 'mc';
  assert.equal(position({ style: second }), 'mc');
  assert.equal(first.ghost.anchor, 'auto');
  assert.equal(mergeStyle({ ghost: { size: 75 } }).ghost.minis, true);
  assert.deepEqual(mergeStyle(JSON.parse(JSON.stringify(second))).ghost, second.ghost);
});
