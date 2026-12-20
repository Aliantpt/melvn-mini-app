// Общий импорт для обоих режимов. Сам файл уже доступен плееру по blob URL.
export async function inspectFile(file, url, player = null) {
  if (!file.size) throw new Error('Файл пуст');
  const meta = await new Promise(resolve => {
    const v = player || document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    const timer = setTimeout(() => done(null), 5000);
    function done(value) {
      clearTimeout(timer);
      v.onloadedmetadata = v.onerror = null;
      if (!player || !value?.width || !value.height) {
        v.removeAttribute('src');
        v.load();
      } else {
        v.preload = 'auto';
      }
      resolve(value);
    }
    v.onloadedmetadata = () => done({
      duration: v.duration, width: v.videoWidth, height: v.videoHeight,
    });
    v.onerror = () => done(null);
    v.src = url;
  });
  if (meta?.width && meta.height && Number.isFinite(meta.duration) && meta.duration > 0) return meta;
  // MP4 иногда открывается как аудио без видеодорожки.
  const { inspectTracks } = await import('./hevc.js?v=dev');
  return inspectTracks(file);
}
