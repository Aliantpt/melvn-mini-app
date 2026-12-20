import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareVideo } from '../public/telemetry/input.js';

test('Проверка первого кадра до открытия сетки', async t => {
  const original = new File(['test'], 'onboard.mp4', { type: 'video/mp4' });
  let reads = 0;
  let conversions = 0;
  const initialDocument = globalThis.document;
  const initialWorker = globalThis.Worker;
  t.after(() => {
    if (initialDocument === undefined) delete globalThis.document;
    else globalThis.document = initialDocument;
    if (initialWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = initialWorker;
  });
  globalThis.document = {
    createElement: () => ({
      duration: 5, videoWidth: 1920, videoHeight: 1080,
      removeAttribute() {}, load() {},
      set src(url) {
        reads++;
        if (reads === 2) return this.onerror();
        if (reads === 4) this.videoWidth = 0;
        this.onloadeddata();
      },
    }),
  };
  globalThis.Worker = class {
    terminate() {}
    postMessage() {
      conversions++;
      this.onmessage({ data: { blob: new Blob(['copy']) } });
    }
  };
  for (const expected of [0, 1, 2]) {
    const part = await prepareVideo(original, new AbortController().signal, () => {});
    assert.equal(conversions, expected);
    assert.equal(part.original || part.file, original);
    assert.equal(part.width, 1920);
    assert.equal(part.file.name, original.name);
    URL.revokeObjectURL(part.url);
  }
});
