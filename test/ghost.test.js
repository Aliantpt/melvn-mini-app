import { test } from 'node:test';
import assert from 'node:assert/strict';
import { miniState, position, comparisonEntry, drawLayers } from '../public/telemetry/ghost.js';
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

test('Подпись онборда не подменяет имя из хронометража', () => {
  const p = { laps: [{ t: 25 }] };
  assert.equal(comparisonEntry(p, 'Пилот 2', null).info.name, '');
  p.driver = { name: 'Мария' };
  assert.equal(comparisonEntry(p, 'Пилот 2', null).info.name, 'Мария');
});

test('При выключенном Ghost остаются только минисекторы, при включённом видны реальные дельты', () => {
  const p = { laps: [{ t: 25 }], markers: [10, 35], cuts: [18, 25], style: mergeStyle() };
  const entry = comparisonEntry(p, 'Пилот', { start: 10, end: 35, duration: 25, result: 25 });
  const texts = [];
  const ctx = new Proxy({ fillText: text => texts.push(text) }, {
    get: (obj, key) => obj[key] ?? (() => {}),
  });
  const render = () => drawLayers(ctx, 960, 540, entry, 19, {}, false, false);
  render();
  assert.equal(texts[0], 'К1 · S2/3');
  texts.length = 0;
  entry.ghost = { points: [{ at: 8, lap: 1, sector: 1, delta: -0.05, splitDelta: -0.05 }] };
  render();
  assert.deepEqual(texts.slice(0, 5), ['От старта', '−0.050', 'Δ К1 · S1', '−0.050', 'К1 · S2/3']);
  entry.isReference = true;
  entry.ghost.points = [];
  texts.length = 0;
  render();
  assert.equal(texts[4], 'К1 · S2/3');
});
