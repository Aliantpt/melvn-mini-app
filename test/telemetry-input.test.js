import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectFile } from '../public/telemetry/input.js';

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
