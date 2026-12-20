import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectFile } from '../public/telemetry/input.js';
import { chooseTrack } from '../public/telemetry/hevc.js';

test('Нативный импорт читает только метаданные исходного URL для H.264 и H.265', async t => {
  const original = globalThis.document;
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  const opened = [];
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'video');
      return {
        duration: 10, videoWidth: 1920, videoHeight: 1080,
        removeAttribute() {}, load() {},
        set src(url) {
          assert.equal(this.preload, 'metadata');
          opened.push(url);
          this.onloadedmetadata();
        },
      };
    },
  };
  for (const codec of ['avc1', 'hvc1', 'hev1']) {
    const file = new File(['test'], codec + '.mp4', { type: 'video/mp4' });
    const result = await inspectFile(file, 'blob:' + codec);
    assert.deepEqual(result, { width: 1920, height: 1080, duration: 10 });
  }
  assert.deepEqual(opened, ['blob:avc1', 'blob:hvc1', 'blob:hev1']);
});

test('Пустой файл отклоняется до обращения к плееру', async () => {
  await assert.rejects(inspectFile(new File([], 'empty.mp4'), 'blob:empty'), /пуст/);
});


test('После отказа плеера дорожка H.264 не отбрасывается из-за отсутствия HEVC', async () => {
  for (const codec of ['avc', 'hevc']) {
    const video = { codec, displayWidth: 1920, displayHeight: 1080, canDecode: async () => false };
    const source = { getPrimaryVideoTrack: async () => video, getVideoTracks: async () => [video] };
    assert.equal(await chooseTrack(source), video);
  }
});

test('Чтение следующей дорожки, если основная недоступна', async () => {
  const first = { codec: null, displayWidth: 32, displayHeight: 32, canDecode: async () => false };
  const video = { codec: 'avc', displayWidth: 1920, displayHeight: 1080 };
  assert.equal(await chooseTrack({
    getPrimaryVideoTrack: async () => first, getVideoTracks: async () => [first, video],
  }), video);
});

test('MP4 без видео получает точную ошибку без предположения о H.265', async () => {
  await assert.rejects(chooseTrack({
    getPrimaryVideoTrack: async () => null, getVideoTracks: async () => [],
  }), /не найдена видеодорожка/);
});
