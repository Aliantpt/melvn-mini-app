// Проверяем первый кадр, поскольку MP4 с неподдерживаемым HEVC иногда
// загружается как аудиофайл с нулевым размером видео.
function firstFrame(url) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    const timer = setTimeout(fail, 20000);
    function release() {
      clearTimeout(timer);
      v.onloadeddata = v.onerror = null;
      v.removeAttribute('src');
      v.load();
    }
    function fail() {
      release();
      reject(new Error('Браузер не смог прочитать первый кадр'));
    }
    v.preload = 'auto';
    v.muted = v.playsInline = true;
    v.onerror = fail;
    v.onloadeddata = () => {
      if (!v.videoWidth || !v.videoHeight || !(v.duration > 0) || !Number.isFinite(v.duration)) return fail();
      resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
      release();
    };
    v.src = url;
  });
}

function transcode(file, duration, signal, progress) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./transcode-worker.js?v=dev', import.meta.url), { type: 'module' });
    function finish(error, blob) {
      worker.terminate();
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve(new File([blob], file.name, { type: 'video/mp4', lastModified: file.lastModified }));
    }
    const cancel = () => finish(signal.reason);
    signal.addEventListener('abort', cancel);
    worker.onerror = () => finish(new Error('Не удалось загрузить модуль преобразования видео'));
    worker.onmessage = ({ data }) => {
      if ('percent' in data) progress(data.percent);
      else if (data.error) finish(new Error(data.error));
      else finish(null, data.blob);
    };
    worker.postMessage({ file, duration });
  });
}

async function open(file) {
  const url = URL.createObjectURL(file);
  try { return { file, url, ...await firstFrame(url) }; }
  catch (error) { URL.revokeObjectURL(url); throw error; }
}

export async function prepareVideo(file, signal, progress) {
  if (!file.size) throw new Error('Файл пуст');
  try { return await open(file); }
  catch {
    signal.throwIfAborted();
    progress(null);
    const { probeVideo } = await import('./export.js?v=dev');
    const info = await probeVideo(file).catch(() => null);
    const copy = await transcode(file, info?.duration, signal, progress);
    const part = await open(copy);
    if (info?.duration && part.duration + 0.5 < info.duration) {
      URL.revokeObjectURL(part.url);
      throw new Error('Не удалось прочитать запись до конца');
    }
    return { ...part, original: file };
  }
}
