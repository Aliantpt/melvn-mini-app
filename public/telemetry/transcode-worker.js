// Локальное преобразование запускается только при отказе встроенного плеера.
// Рабочий поток освобождается вместе с памятью WASM после каждого файла.
import createCore from './vendor/ffmpeg-core.js';

// MP4 записывается блоками. При закрытии контейнера FFmpeg возвращается
// к заголовку, чтобы записать размер данных. Не копируем весь ролик в WASM.
function outputFile(fs, path) {
  const node = fs.create(path);
  const blocks = [];
  let size = 0;
  node.stream_ops = {
    ...node.stream_ops,
    write(_stream, bytes, offset, length, position) {
      const block = new Blob([bytes.subarray(offset, offset + length)]);
      if (position === size) {
        blocks.push(block);
      } else {
        if (position > size) throw new Error('Некорректное смещение в MP4');
        const old = new Blob(blocks);
        blocks.length = 0;
        blocks.push(old.slice(0, position), block, old.slice(position + length));
      }
      node.usedBytes = size = Math.max(size, position + length);
      return length;
    },
  };
  return () => new Blob(blocks, { type: 'video/mp4' });
}

self.onmessage = async ({ data: { file, duration } }) => {
  try {
    const core = await createCore();
    const fs = core.FS;
    fs.mkdir('/source');
    fs.mount(fs.filesystems.WORKERFS, { blobs: [{ name: 'video', data: file }] }, '/source');
    const result = outputFile(fs, '/copy.mp4');
    let percent = -1;
    core.setProgress(({ time }) => {
      const value = duration ? Math.min(99, Math.floor(time / 10000 / duration)) : 0;
      if (value > percent) self.postMessage({ percent: percent = value });
    });
    const status = core.exec('-loglevel', 'error', '-i', '/source/video',
      '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'ultrafast',
      '-crf', '18', '-pix_fmt', 'yuv420p', '-threads', '1', '-fps_mode', 'passthrough',
      '-c:a', 'aac', '-b:a', '160k', '/copy.mp4');
    const blob = result();
    if (status !== 0 || !blob.size) throw new Error('Не удалось преобразовать дорожку');
    self.postMessage({ blob });
  } catch (error) {
    self.postMessage({ error: error.message || 'Ошибка преобразования' });
  }
};
