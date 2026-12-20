import { progress, transferTime } from './loading.js?v=dev';

const binaries = new Map();

// Only decoder code is cached. The original video stays in the File object.
export function decoderURL(codec) {
  if (typeof DecompressionStream === 'undefined') return Promise.resolve(undefined);
  if (!binaries.has(codec)) {
    binaries.set(codec, download(codec).catch(error => {
      binaries.delete(codec);
      throw error;
    }));
  }
  return binaries.get(codec);
}

async function download(codec) {
  const label = 'Загружаем декодер ' + (codec === 'avc' ? 'H.264' : 'H.265');
  const controller = new AbortController();
  let timer;
  const watchdog = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 30000);
  };
  progress(30, label, null);
  watchdog();
  try {
    const url = new URL('./vendor/' + codec + '/decoder.bin?v=dev', import.meta.url);
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok || !response.body) return undefined;
    const total = Number(response.headers.get('content-length'));
    let received = 0;
    const start = performance.now();
    const counter = new TransformStream({
      transform(chunk, output) {
        watchdog();
        received += chunk.byteLength;
        const eta = transferTime(received, total, performance.now() - start);
        const mb = (received / 1e6).toFixed(1).replace('.', ',');
        progress(30 + (total ? 54 * Math.min(1, received / total) : 0),
          label + ' · ' + mb + ' МБ', eta == null ? null : eta + 1000);
        output.enqueue(chunk);
      },
    });
    const body = response.body.pipeThrough(counter).pipeThrough(new DecompressionStream('gzip'));
    const blob = await new Response(body, { headers: { 'Content-Type': 'application/wasm' } }).blob();
    progress(85, 'Запускаем декодер', 1000);
    return URL.createObjectURL(blob);
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Загрузка декодера прервалась. Проверьте соединение.');
    throw error;
  } finally { clearTimeout(timer); }
}
