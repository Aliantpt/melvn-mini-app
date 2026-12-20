import { progress } from './loading.js?v=dev';
import { decoderURL } from './decoder-download.js?v=dev';
// Читаем пакеты из исходного MP4. Результат декодирования — кадры в памяти,
// без промежуточного файла. Тот же декодер доступен сетке и экспорту.
import {
  Input, BlobSource, ALL_FORMATS, CanvasSink, VideoSample,
  CustomVideoDecoder, registerDecoder,
} from './vendor/mediabunny.min.mjs';

// Подключаем программный декодер только для кодека, который не открылся.
const software = new Set();
// Перемотка создаёт новые декодеры. Короткое повторное использование
// исключает загрузку 15 МБ WASM при каждом сдвиге ползунка.
const idle = new Map();
async function acquire(lib, codec) {
  const cached = idle.get(codec);
  if (cached) {
    idle.delete(codec);
    clearTimeout(cached.timer);
    return cached.av;
  }
  let timeout;
  const wasmurl = await decoderURL(codec);
  progress(85, 'Запускаем декодер', 1000);
  const pending = lib.LibAV({ wasmurl });
  try {
    return await Promise.race([pending, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Декодер не загрузился. Проверьте соединение.')), 30000);
    })]);
  } catch (error) {
    pending.then(av => av.terminate(), () => {});
    throw error;
  } finally { clearTimeout(timeout); }
}

class SoftwareDecoder extends CustomVideoDecoder {
  static supports(codec) { return software.has(codec); }

  async init() {
    progress(30, 'Подготовка декодера ' + (this.codec === 'avc' ? 'H.264' : 'H.265'));
    const { default: LibAV } = this.codec === 'avc'
      ? await import('./vendor/avc/libav-all.mjs')
      : await import('./vendor/hevc/libav-6.10.9.0-decoder-hevc.mjs');
    this.av = await acquire(LibAV, this.codec);
    this.durations = new Map();
    await this.allocate();
    progress(93, 'Декодируем кадр', 1000);
  }

  async allocate() {
    const av = this.av;
    const extra = new Uint8Array(this.config.description);
    if (this.codec === 'avc') {
      // Эта сборка libav.js принимает AVCodecParameters по указателю.
      // avcC содержит SPS/PPS и длину полей NAL исходного MP4.
      const par = await av.avcodec_parameters_alloc();
      if (!par) throw new Error('Недостаточно памяти для H.264');
      try {
        await av.AVCodecParameters_codec_type_s(par, 0);
        if (extra.length) {
          const padded = new Uint8Array(extra.length + 64);
          padded.set(extra);
          const ptr = await av.malloc(padded.length);
          if (!ptr) throw new Error('Недостаточно памяти для параметров H.264');
          await av.AVCodecParameters_extradata_s(par, ptr);
          await av.copyin_u8(ptr, padded);
          await av.AVCodecParameters_extradata_size_s(par, extra.length);
        }
        this.handles = (await av.ff_init_decoder('h264', par)).slice(1);
      } finally { await av.avcodec_parameters_free_js(par); }
    } else {
      this.handles = (await av.ff_init_decoder('hevc', {
        codecpar: { extradata: extra }, time_base: [1, 1000000],
      })).slice(1);
    }
  }

  async decode(packet) {
    if (!this.handles) await this.allocate();
    const stamp = Math.round(packet.timestamp * 1e6);
    this.durations.set(stamp, packet.duration);
    const pts = stamp | 0, ptshi = Math.floor(stamp / 4294967296);
    await this.read([{ data: packet.data, pts, ptshi, dts: pts, dtshi: ptshi }], false);
  }

  async read(packets, fin) {
    const frames = await this.av.ff_decode_multi(...this.handles, packets, { fin });
    for (const frame of frames) {
      // Кадры с B-frames выходят в порядке показа, а не поступления пакетов.
      const stamp = frame.ptshi * 4294967296 + (frame.pts >>> 0);
      const duration = this.durations.get(stamp) || 0;
      this.durations.delete(stamp);
      const { data, layout, width, height, format } = frame;
      const pixel = { 0: 'I420', 12: 'I420', 4: 'I422', 13: 'I422', 5: 'I444', 14: 'I444',
        62: 'I420', 64: 'I422', 68: 'I444' }[format];
      if (!pixel) throw new Error('Неподдерживаемый цветовой формат видео (' + format + ')');
      if (format >= 62) {
        // 10 бит. Для отображения используем старшие 8 бит.
        const words = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
        for (let i = 0; i < words.length; i++) data[i] = words[i] >> 2;
        for (const plane of layout) { plane.offset /= 2; plane.stride /= 2; }
      }
      this.onSample(new VideoSample(data, {
        format: pixel, codedWidth: width, codedHeight: height, layout,
        timestamp: stamp / 1e6, duration,
      }));
    }
  }

  async flush() {
    if (!this.handles) return;
    await this.read([], true);
    if (this.codec === 'avc') {
      await this.av.ff_free_decoder(...this.handles);
      this.handles = null;
    } else await this.av.avcodec_flush_buffers(this.handles[0]);
    this.durations.clear();
  }

  async close() {
    const av = this.av;
    if (!av) return;
    if (this.codec !== 'avc' || idle.has(this.codec)) return av.terminate();
    try {
      if (this.handles) await av.ff_free_decoder(...this.handles);
    } catch { return av.terminate(); }
    if (idle.has(this.codec)) return av.terminate();
    const timer = setTimeout(() => { idle.delete(this.codec); av.terminate(); }, 15000);
    idle.set(this.codec, { av, timer });
  }
}

export function enableSoftware(codec) {
  if (!['avc', 'hevc'].includes(codec)) return false;
  if (!software.size) registerDecoder(SoftwareDecoder);
  software.add(codec);
  return true;
}

export async function chooseTrack(input) {
  const primary = await input.getPrimaryVideoTrack();
  const tracks = await input.getVideoTracks();
  const ordered = [primary, ...tracks.filter(t => t !== primary)].filter(Boolean);
  for (const track of ordered) {
    if (!track.displayWidth || !track.displayHeight) continue;
    if (track.codec === 'avc' || track.codec === 'hevc' || await track.canDecode().catch(() => false)) return track;
  }
  if (!ordered.length) throw new Error('В файле не найдена видеодорожка');
  const codecs = await Promise.all(ordered.map(t => t.getCodecParameterString().catch(() => null)));
  throw new Error('Не удалось прочитать видео. Кодек: ' + (codecs.filter(Boolean).join(', ') || 'не определён'));
}

export async function inspectTracks(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await chooseTrack(input);
    if (!await track.canDecode().catch(() => false)) enableSoftware(track.codec);
    const duration = await input.computeDuration();
    if (!(duration > 0 && Number.isFinite(duration))) throw new Error('Не удалось прочитать длительность');
    return { width: track.displayWidth, height: track.displayHeight, duration, useFrames: true, codec: track.codec };
  } finally { input.dispose(); }
}

// Адаптер для браузеров без встроенного декодера. Перемотка использует ближайший
// ключевой кадр, воспроизведение читает последовательный поток.
export class FramePlayer extends EventTarget {
  paused = true;
  ended = false;
  readyState = 0;
  time = 0;
  generation = 0;

  constructor(report) { super(); this.report = report; }

  async open(part, time) {
    this.input = new Input({ source: new BlobSource(part.file), formats: ALL_FORMATS });
    const track = await chooseTrack(this.input);
    this.origin = await track.getFirstTimestamp();
    this.sink = new CanvasSink(track, { poolSize: 3 });
    this.duration = part.duration;
    try {
      await this.seek(time);
    } catch (error) {
      // WebCodecs может объявить поддержку профиля, но не выдать первый кадр.
      if (software.has(track.codec) || !enableSoftware(track.codec)) throw error;
      this.sink = new CanvasSink(track, { poolSize: 3 });
      await this.seek(time);
    }
  }

  show(frame) {
    this.image = frame.canvas;
    this.videoWidth = this.image.width;
    this.videoHeight = this.image.height;
    this.readyState = 2;
  }

  get currentTime() { return this.time; }
  set currentTime(value) {
    this.seek(value).catch(this.report);
  }

  async seek(value) {
    const resume = !this.paused;
    this.pause();
    this.ended = false;
    this.time = Math.max(0, Math.min(value, this.duration - 0.0001));
    const id = ++this.generation;
    // Объединяем быстрые перемещения ползунка в один запрос.
    await new Promise(requestAnimationFrame);
    if (id !== this.generation) return;
    let frame;
    try {
      frame = await this.sink.getCanvas(this.origin + this.time);
    } catch (error) {
      // После переключения пилота старый источник уже закрыт.
      if (id !== this.generation) return;
      throw error;
    }
    if (id !== this.generation) return;
    if (!frame) throw new Error('Не удалось прочитать кадр');
    this.show(frame);
    this.dispatchEvent(new Event('seeked'));
    if (resume) await this.play();
  }

  pause() {
    this.generation++;
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }

  async play() {
    if (!this.paused) return;
    const id = ++this.generation;
    this.paused = this.ended = false;
    this.dispatchEvent(new Event('play'));
    const start = this.time;
    let wall;
    try {
      for await (const frame of this.sink.canvases(this.origin + start)) {
        if (id !== this.generation) return;
        wall ??= performance.now();
        const t = frame.timestamp - this.origin;
        const delay = (t - start) * 1000 + wall - performance.now();
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        if (id !== this.generation) return;
        this.time = Math.max(start, t);
        this.show(frame);
      }
      if (id !== this.generation) return;
      this.ended = true;
      this.pause();
      this.dispatchEvent(new Event('ended'));
    } catch (error) {
      if (id === this.generation) { this.pause(); this.report(error); }
    }
  }

  dispose() {
    this.pause();
    this.input?.dispose();
    this.image = null;
    this.readyState = 0;
  }
}
