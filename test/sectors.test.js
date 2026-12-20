import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lapAt, placeCut, splitLap, ghostData, passedPoint } from '../public/telemetry/sectors.js';

function pilot(markers, cuts, selected = 0) {
  const laps = markers.slice(1).map((t, i) => ({ t: t - markers[i] }));
  return { markers, cuts, selected, laps, meta: { duration: 100, fps: 50 } };
}

test('Границы на кадрах внутри круга, включая перенос и защиту от дубликатов', () => {
  const p = pilot([10, 40, 70], []);
  for (const t of [0, 10, 40, 40.002, 70, 74, NaN]) assert.equal(placeCut(p, t), false);
  assert.equal(lapAt(p.markers, 40), 1);
  assert.equal(placeCut(p, 30), true);
  assert.equal(placeCut(p, 20), true);
  assert.equal(placeCut(p, 20.001), false);
  assert.equal(placeCut(p, 60, 0), false);
  assert.equal(placeCut(p, 22, 0), true);
  assert.deepEqual(p.cuts, [22, 30]);
});

test('Финиш завершает последний сектор, сумма совпадает с хронометражем', () => {
  const p = pilot([10, 50, 90], [5, 20, 40, 55]);
  p.laps[0].t = 36;
  assert.deepEqual(splitLap(p, 0).map(x => x.duration), [9, 18, 9]);
  assert.deepEqual(splitLap(p, 1).map(x => x.duration), [5, 35]);
});

test('Ghost сравнивает независимо выбранные круги и учитывает перемотку', () => {
  const p = pilot([5, 30, 60], [10, 39, 51], 1);
  const r = pilot([7, 38, 68], [17, 27]);
  const { points, total } = ghostData(p, r, false);
  assert.equal(total, -1);
  assert.deepEqual(points.map(x => x.splitDelta), [-1, 2, -2]);
  assert.deepEqual(points.map(x => x.delta), [-1, 1, -1]);
  assert.equal(passedPoint(points, 30).lapDelta, -1);
  assert.equal(passedPoint(points, 21).sector, 2);
  assert.equal(passedPoint(points, 20.99).sector, 1);
  assert.equal(passedPoint(points, 8), undefined);
});

test('Заезд накапливает дельту от старта отдельно от дельты сектора и круга', () => {
  const p = pilot([0, 30, 63], [15, 48]);
  const r = pilot([1, 33, 65], [17, 49]);
  const { points, total } = ghostData(p, r, true);
  assert.deepEqual(points.map(x => x.delta), [-1, -2, 0, -1]);
  assert.deepEqual(points.map(x => x.splitDelta), [-1, -1, 2, -1]);
  assert.equal(points.at(-1).lapDelta, 1);
  assert.equal(total, -1);
});

test('Разное число границ оставляет дельту круга, разная дистанция исключает общий итог', () => {
  const p = pilot([0, 30, 63], [10, 20, 45]);
  const r = pilot([1, 33], [17]);
  const { points, total, mismatch } = ghostData(p, r, true);
  assert.equal(mismatch, true);
  assert.equal(total, null);
  assert.deepEqual(points.map(x => x.delta), [null, null, -2, null, null]);
  assert.ok(points.every(x => x.splitDelta === null));
  assert.equal(ghostData(r, p, true).total, null);
});

test('Без разметки Ghost сравнивает время круга без выдуманных секторов', () => {
  const { points, total, mismatch } = ghostData(pilot([1, 34], []), pilot([5, 35], []), false);
  assert.equal(mismatch, false);
  assert.equal(total, 3);
  assert.equal(points[0].lapDelta, 3);
  assert.equal(points[0].splitDelta, null);
});
