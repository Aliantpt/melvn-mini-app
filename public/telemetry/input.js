// Общий импорт для обоих режимов. Сам файл уже доступен плееру по blob URL.
export async function inspectFile(file, url) {
  if (!file.size) throw new Error('Файл пуст');
  const meta = await new Promise(resolve => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    const timer = setTimeout(() => done(null), 15000);
    function done(value) {
      clearTimeout(timer);
      v.onloadedmetadata = v.onerror = null;
      v.removeAttribute('src');
      v.load();
      resolve(value);
    }
    v.onloadedmetadata = () => done({
      duration: v.duration, width: v.videoWidth, height: v.videoHeight,
    });
    v.onerror = () => done(null);
    v.src = url;
  });
  if (meta?.width && meta.height && Number.isFinite(meta.duration) && meta.duration > 0) return meta;
  // MP4 с HEVC иногда открывается как аудио без видеодорожки.
  const { inspectHevc } = await import('./hevc.js?v=dev');
  return inspectHevc(file);
}
