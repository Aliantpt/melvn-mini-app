import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remaining, transferTime, beginLoading, progress, endLoading } from '../public/telemetry/loading.js';
import { inspectFile } from '../public/telemetry/input.js';

test('Оценка времени по фактической скорости, без деления на ноль', () => {
  assert.equal(transferTime(0, 100, 1000), null);
  assert.equal(transferTime(20, 0, 1000), null);
  assert.equal(transferTime(25, 100, 1000), 3000);
  assert.equal(remaining(3000), 'Осталось ≈ 3 с');
  assert.equal(remaining(61000), 'Осталось ≈ 1 мин 1 с');
  assert.equal(remaining(NaN), 'Оцениваем время…');
});

test('Индикатор не отступает назад и сбрасывается между файлами', () => {
  const nodes = {};
  globalThis.document = { getElementById: id => nodes[id] ??= {} };
  try {
    beginLoading('one.mp4');
    progress(60.5, 'Декодер', 4000);
    progress(40, 'Кадр');
    assert.equal(nodes['loading-bar'].value, 60);
    assert.equal(nodes['loading-percent'].textContent, '60%');
    assert.match(nodes['loading-time'].textContent, /Осталось/);
    endLoading();
    assert.equal(nodes.busy.hidden, true);
    beginLoading('two.mp4');
    assert.equal(nodes['loading-bar'].value, 0);
    assert.equal(nodes['loading-file'].textContent, 'two.mp4');
  } finally { endLoading(); delete globalThis.document; }
});

test('Основной плеер сохраняет назначенный URL после получения метаданных', async () => {
  const player = {
    videoWidth: 1920, videoHeight: 1080, duration: 300,
    set src(url) { this.source = url; this.onloadedmetadata(); },
  };
  const meta = await inspectFile({ size: 1 }, 'blob:original', player);
  assert.equal(player.source, 'blob:original');
  assert.equal(player.preload, 'auto');
  assert.equal(meta.duration, 300);
});
