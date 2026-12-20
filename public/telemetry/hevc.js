// Читаем пакеты из исходного MP4. Результат декодирования — кадры в памяти,
// без промежуточного файла. Тот же декодер доступен сетке и экспорту.
import {
  Input, BlobSource, ALL_FORMATS, CanvasSink, VideoSample,
  CustomVideoDecoder, registerDecoder,
} from './vendor/mediabunny.min.mjs';

class HevcDecoder extends CustomVideoDecoder {
  static supports(codec) { return codec === 'hevc'; }

  async init() {
    const { default: LibAV } = await import('./vendor/hevc/libav-6.10.9.0-decoder-hevc.mjs');
    this.av = await LibAV.LibAV();
    const [, context, packet, frame] = await this.av.ff_init_decoder('hevc', {
      codecpar: { extradata: new Uint8Array(this.config.description) },
      time_base: [1, 1000000],
    });
    this.handles = [context, packet, frame];
    this.durations = new Map();
  }

  async decode(packet) {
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
      if (format === 62) {
        // HEVC Main 10, YUV420P10LE. Для отображения используем старшие 8 бит.
        const words = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
        for (let i = 0; i < words.length; i++) data[i] = words[i] >> 2;
        for (const plane of layout) { plane.offset /= 2; plane.stride /= 2; }
      } else if (format !== 0 && format !== 12) {
        throw new Error('Неподдерживаемый цветовой формат HEVC (' + format + ')');
      }
      this.onSample(new VideoSample(data, {
        format: 'I420', codedWidth: width, codedHeight: height, layout,
        timestamp: stamp / 1e6, duration,
      }));
    }
  }

  async flush() {
    await this.read([], true);
    await this.av.avcodec_flush_buffers(this.handles[0]);
    this.durations.clear();
  }

  close() { this.av?.terminate(); }
}

let installed = false;
export async function inspectHevc(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (track?.codec !== 'hevc') throw new Error('Нет доступной видеодорожки H.265');
    if (!installed && !await track.canDecode().catch(() => false)) {
      registerDecoder(HevcDecoder);
      installed = true;
    }
    const duration = await input.computeDuration();
    if (!(duration > 0 && Number.isFinite(duration))) throw new Error('Не удалось прочитать длительность');
    return { width: track.displayWidth, height: track.displayHeight, duration, useFrames: true };
  } finally { input.dispose(); }
}

// Адаптер для браузеров без встроенного HEVC. Перемотка использует ближайший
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
    const track = await this.input.getPrimaryVideoTrack();
    this.origin = await track.getFirstTimestamp();
    this.sink = new CanvasSink(track, { poolSize: 3 });
    this.duration = part.duration;
    await this.seek(time);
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
    const frame = await this.sink.getCanvas(this.origin + this.time);
    if (id !== this.generation) return;
    if (!frame) throw new Error('Не удалось прочитать кадр H.265');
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
