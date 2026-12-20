import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interval, geometry, frameCount, commonRate } from '../public/telemetry/compare.js';

const pilot = {
  laps: [{ t: 37 }, { t: 36.2 }], markers: [10, 47, 83.5],
  selected: 1, meta: { duration: 84 },
};

test('У каждого пилота свой круг и привязка к видео', () => {
  assert.deepEqual(interval(pilot, false), { start: 47, end: 83.5, duration: 36.5, result: 36.2 });
  assert.deepEqual(interval(pilot, true), { start: 10, end: 83.5, duration: 73.5, result: 73.2 });
  const short = { ...pilot, meta: { duration: 50 } };
  assert.equal(interval(short, true), null);
  assert.equal(interval({ ...short, selected: 0 }, false).duration, 37);
});

test('Сетка для 2–4 пилотов сохраняет пропорции и чётные размеры видео', () => {
  for (const n of [2, 3, 4]) {
    for (const mode of ['row', 'column', 'auto']) {
      const { cols, rows, w, h } = geometry(n, mode);
      assert.ok(cols * rows >= n);
      assert.equal(w * 9, h * 16);
      assert.equal(w % 2 + h % 2, 0);
      assert.equal(cols, mode === 'row' ? n : mode === 'column' ? 1 : 2);
    }
  }
});

test('На границе кадра не добавляется лишний кадр из-за округления', () => {
  assert.equal(frameCount(1.3 + 1.6, 30), 87);
  assert.equal(frameCount(2.901, 30), 88);
});

test('Общая частота соответствует самому быстрому источнику без ограничения FPS', () => {
  assert.equal(commonRate([25, 24]), 25);
  assert.equal(commonRate([30, 60, 50, 29.97]), 60);
  assert.equal(commonRate([120, 240, 60]), 240);
  assert.equal(commonRate([60, 479.5]), 479.5);
  assert.equal(frameCount(2.9, commonRate([30, 120])), 348);
});

test('Дробная частота не округляется до целой', () => {
  const fps = commonRate([30, 59.94]);
  assert.ok(Math.abs(fps - 60000 / 1001) < 1e-9);
  assert.equal(frameCount(1001, fps), 60000);
});

test('Плеер продолжает сравнение без WebCodecs и учитывает смещение частей', async t => {
  const { comparisonFrames } = await import('../public/telemetry/export.js');
  const drawn = [];
  let released = 0;
  class Player extends EventTarget {
    videoWidth = 320;
    videoHeight = 180;
    duration = 1;
    time = 0;
    set src(url) {
      this.url = url;
      queueMicrotask(() => this.dispatchEvent(new Event('loadeddata')));
    }
    get currentTime() { return this.time; }
    set currentTime(value) {
      this.time = value;
      queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
    }
    pause() {}
    removeAttribute() { released++; }
    load() {}
  }
  const original = globalThis.document;
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  globalThis.document = {
    createElement: tag => tag === 'video' ? new Player() : {
      getContext: () => ({ drawImage: v => drawn.push([v.url, v.currentTime]) }),
    },
  };
  // Контейнер намеренно не читается библиотекой, плеер уже принял URL.
  const parts = [0, 1].map(offset => ({
    file: new File(['invalid'], 'part.mp4'), url: 'blob:' + offset, offset, duration: 1,
  }));
  const controller = new AbortController();
  const frames = comparisonFrames(parts, 0.5, 1.5, 1, 4, 4, controller.signal);
  for await (const frame of frames) assert.equal(frame.width, 320);
  assert.deepEqual(drawn, [['blob:0', 0.75], ['blob:1', 0], ['blob:1', 0.25]]);
  assert.ok(parts.every(part => part.usePlayer));
  assert.equal(released, 2);
});
