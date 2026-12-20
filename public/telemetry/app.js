import { drawLayers, comparisonEntry } from './ghost.js?v=dev';
import { lapAt, placeCut, splitLap, ghostData } from './sectors.js?v=dev';
import { beginLoading, progress, endLoading } from './loading.js?v=dev';
import { inspectFile } from './input.js?v=dev';
// M-ELVN · телеметрия на видео. Главный файл страницы: состояние, шаги, предпросмотр и экспорт.
import { parseLapTime, fmtLap, fmtClock, fitMarkers, fitRatio, stateAt, moveMarker, bestOf, totalTime } from './laps.js?v=dev';
import { normalizeHeatUrl, fetchHeat, parseHeat } from './heat.js?v=dev';
import { drawOverlay, DEFAULT_STYLE, mergeStyle } from './overlay.js?v=dev';
import { Timeline } from './timeline.js?v=dev';
import { GOOGLE_FONTS, loadGoogleFont, loadCustomFonts, addCustomFont } from './fonts.js?v=dev';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};

let comparing = false;
let S = {
  segs: [],           // части видео подряд: { file, url, duration, offset, width, height }
  meta: null,         // { width, height, duration, fps, codec, decodable }
  heat: null,
  kart: '',
  driver: null,       // столбец заезда с выбранным картом
  laps: [],
  origLaps: [],
  cuts: [],
  markers: [],
  trim: { a: null, b: null }, // обрезка: что войдёт в готовое видео (время на общей дорожке)
  style: mergeStyle(store.get('tele:style')),
  step: 'video',
  exporting: null,
  gfonts: store.get('tele:gfonts', []),
  customFonts: [],
};

const nativeVideo = $('#video');
let video = nativeVideo;
const pv = $('#preview');
const pctx = pv.getContext('2d');
const assets = { logo: new Image() };
assets.logo.src = 'logo.png';
assets.logo.onload = () => scheduleRender();
let exportMod = null;
const loadExport = () => exportMod || (exportMod = import('./export.js?v=dev'));

// ---- Уведомления ----
let toastTimer = 0;
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast' + (err ? ' err' : '')), err ? 6000 : 2800);
}

// ---- Шаги ----
function showStep(step) {
  if (step === 'export' && comparing) return openGrid();
  S.step = step;
  if (comparing) scheduleRender();
  $$('#steps button').forEach((b) => b.classList.toggle('on', b.dataset.step === step));
  $$('.pane').forEach((p) => (p.hidden = p.dataset.pane !== step));
  if (step === 'export') renderExport();
  if (step === 'laps') renderLaps();
}
function markSteps() {
  if (comparing) tabs();
  const done = { video: !!S.meta, heat: S.laps.length > 0, laps: S.markers.length > 0, design: false, export: false };
  $$('#steps button').forEach((b) => b.classList.toggle('done', !!done[b.dataset.step]));
}
$$('#steps button').forEach((b) => (b.onclick = () => showStep(b.dataset.step)));

// ---- Сохранение работы в браузере ----
// Работа запоминается по набору файлов: имя и размер каждой части.
const projKey = () => (S.segs.length ? 'tele:proj:' + S.segs.map((x) => x.file.name + ':' + x.file.size).join('|') : '');
let saveTimer = 0, previewCache;
function saveProject() {
  previewCache = null;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, 400);
}
function persist() {
  saveTimer = 0;
  const k = projKey();
  const data = { heatUrl: $('#heat-url').value, heat: S.heat, kart: S.kart, laps: S.laps, origLaps: S.origLaps, markers: S.markers, cuts: S.cuts, trim: S.trim };
  store.set('tele:last', { heatUrl: data.heatUrl, kart: S.kart });
  if (k && store.set(k, data)) flashSaved();
}
function flashSaved() {
  const s = $('#saved');
  s.hidden = false;
  clearTimeout(flashSaved.t);
  flashSaved.t = setTimeout(() => (s.hidden = true), 1600);
}
let styleTimer = 0;
function saveStyle() {
  clearTimeout(styleTimer);
  const style = S.style;
  styleTimer = setTimeout(() => store.set('tele:style', style), 300);
}

// ---- Видео: один файл или несколько частей подряд ----
// GoPro режет длинную запись на части: GX010123, GX020123… — номер части, потом номер записи.
// Старые модели: GOPR0123 (первая часть), GP010123, GP020123…
function partKey(name) {
  let m = name.match(/^G[HXL](\d{2})(\d{4})/i);
  if (m) return [Number(m[2]), Number(m[1])];
  m = name.match(/^GOPR(\d{4})/i);
  if (m) return [Number(m[1]), 0];
  m = name.match(/^GP(\d{2})(\d{4})/i);
  if (m) return [Number(m[2]), Number(m[1])];
  return null;
}
function sortParts(files) {
  return files.slice().sort((a, b) => {
    const ka = partKey(a.name);
    const kb = partKey(b.name);
    if (ka && kb) return ka[0] - kb[0] || ka[1] - kb[1];
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
}
const isVideoFile = (f) => /^video\//.test(f.type) || /\.(mp4|mov|m4v|mkv|webm|avi)$/i.test(f.name);

async function openVideos(files, append) {
  files = Array.from(files || []);
  if (!files.length || !$('#busy').hidden) return;
  if (S.exporting) return toast('Дождитесь окончания сохранения', true);
  const vids = files.filter(isVideoFile);
  if (!vids.length) return toast('Это не видео. Выберите файлы MP4 или MOV.', true);
  const prevKey = projKey();
  const known = append ? S.segs.map((x) => x.file) : [];
  const fresh = vids.filter((f) => !known.some((k) => k.name === f.name && k.size === f.size));
  const list = sortParts(known.concat(fresh));
  beginLoading(list[0].name);
  const segs = [];
  for (const f of list) {
    if (list.length > 1) progress(20 * segs.length / list.length, 'Читаем часть ' + (segs.length + 1) + ' из ' + list.length);
    const old = S.segs.find((x) => x.file === f);
    if (old) { segs.push(old); continue; }
    const url = URL.createObjectURL(f);
    try {
      // При первом открытии используем один плеер для метаданных и показа.
      const reuse = !S.meta && video === nativeVideo && !segs.length;
      const m = await inspectFile(f, url, reuse ? nativeVideo : null);
      segs.push({ file: f, url, ...m });
    } catch (e) {
      URL.revokeObjectURL(url);
      segs.forEach((x) => { if (!S.segs.includes(x)) URL.revokeObjectURL(x.url); });
      endLoading();
      return toast('«' + f.name + '». ' + e.message, true);
    }
  }
  await setSegments(segs, prevKey);
}

async function setSegments(segs, prevKey) {
  if (segs.length && $('#busy').hidden) beginLoading(segs[0].file.name);
  if (segs.length) progress(20, 'Открываем видео');
  const wasPlaying = !video.paused;
  video.pause();
  S.segs.forEach((x) => { if (!segs.includes(x)) URL.revokeObjectURL(x.url); });
  const before = S.segs;
  S.segs = segs;
  if (!segs.length) {
    S.meta = null;
    cur = -1;
    resetPlayer();
    $('#drop').hidden = false;
    endLoading();
    renderVideoInfo();
    markSteps();
    timeline.draw();
    return;
  }
  const prevFirst = prevKey && before.length ? before[0] : null;
  const keepT = S.meta ? curTime() : 0;
  let off = 0;
  segs.forEach((x) => { x.offset = off; off += x.duration; });
  // Добавили часть к уже открытым: метки остаются на своих кадрах, даже если новая часть встала перед ними.
  const kept = prevFirst && segs.includes(prevFirst) ? prevFirst.offset : null;
  cur = -1;
  try {
    await loadSeg(0, 0);
  } catch (e) {
    endLoading();
    S.meta = null;
    renderVideoInfo('Не удалось открыть запись. ' + e.message);
    $('#drop').hidden = false;
    return;
  }
  video.muted = $('#mute').classList.contains('muted');
  const first = S.meta;
  S.meta = { width: segs[0].width, height: segs[0].height, duration: off, fps: first ? first.fps : 30, codec: first ? first.codec : '', decodable: first ? first.decodable : null };
  endLoading();
  $('#drop').hidden = true;

  // Если этот набор файлов уже открывали — возвращаем метки и круги.
  const key = projKey();
  const saved = key !== prevKey ? store.get(key) : null;
  if (saved) {
    S.heat = saved.heat || null;
    S.kart = saved.kart || '';
    S.laps = saved.laps || [];
    S.origLaps = saved.origLaps || S.laps.map((l) => Object.assign({}, l));
    S.markers = saved.markers || [];
    S.cuts = Array.isArray(saved.cuts) ? saved.cuts.filter(Number.isFinite).sort((a,b) => a-b) : [];
    S.trim = saved.trim || { a: null, b: null };
    S.driver = S.heat ? S.heat.drivers.find((d) => d.kart === S.kart) || null : null;
    if (saved.heatUrl) $('#heat-url').value = saved.heatUrl;
    $('#heat-kart').value = S.kart;
    toast('Вернул круги и метки для этого видео');
  } else if (key !== prevKey) {
    if (kept == null) { S.cuts = []; S.markers = []; S.trim = { a: null, b: null }; }
    else if (kept) {
      S.markers = S.markers.map((m) => m + kept);
      S.cuts = S.cuts.map(t => t + kept);
      S.trim = { a: S.trim.a == null ? null : S.trim.a + kept, b: S.trim.b == null ? null : S.trim.b + kept };
    }
  }
  timeline.setView(0, S.meta.duration);
  if (S.markers.length) zoomToHeat();
  if (kept != null && keepT) seek(keepT + kept);
  if (wasPlaying) video.play().catch(() => {});
  sizePreview();
  renderVideoInfo();
  renderHeat();
  renderLaps();
  markSteps();
  saveProject();
  if (!S.laps.length) showStep('heat');
  else if (!S.markers.length) showStep('laps');

  // Частота кадров и кодек — из самого файла.
  const f0 = segs[0].file;
  loadExport().then(async (m) => {
    const info = await m.probeVideo(f0).catch(() => null);
    if (!info || !S.meta || !S.segs.length || S.segs[0].file !== f0) return;
    S.meta.fps = info.fps || 30;
    S.meta.codec = info.codec || '';
    S.meta.decodable = info.decodable;
    renderVideoInfo();
  });
}

const fmtSize = (bytes) => { const mb = bytes / 1048576; return mb > 1024 ? (mb / 1024).toFixed(2) + ' ГБ' : Math.round(mb) + ' МБ'; };
function renderVideoInfo(error) {
  const box = $('#video-info');
  if (error) { box.className = ''; box.innerHTML = '<div class="warn">' + esc(error) + '</div>'; return; }
  if (!S.meta) {
    box.className = 'empty-note';
    box.textContent = 'Выберите файл с камеры: MP4 или MOV. Если камера разрезала запись на части, выберите их все сразу — сайт поставит их по порядку на одну дорожку.';
    $('#video-pick').textContent = 'Выбрать видео';
    $('#video-add').hidden = true;
    return;
  }
  const m = S.meta;
  const n = S.segs.length;
  const size = S.segs.reduce((a, x) => a + x.file.size, 0);
  const mixed = S.segs.some((x) => x.width !== m.width || x.height !== m.height);
  box.className = '';
  box.innerHTML = '<dl class="facts">' +
    (n === 1 ? '<dt>Файл</dt><dd>' + esc(S.segs[0].file.name) + '</dd>' : '<dt>Частей</dt><dd>' + n + '</dd>') +
    '<dt>Размер кадра</dt><dd>' + m.width + '×' + m.height + '</dd>' +
    '<dt>Длительность</dt><dd>' + fmtClock(m.duration, 0) + '</dd>' +
    (m.codec ? '<dt>Кодек</dt><dd>' + esc(({ avc: 'H.264', hevc: 'H.265' })[m.codec] || m.codec) + '</dd>' : '') +
    '<dt>Кадров в секунду</dt><dd>' + (m.codec ? Math.round(m.fps * 100) / 100 : '…') + '</dd>' +
    '<dt>Вес</dt><dd>' + fmtSize(size) + '</dd>' +
    '</dl>' +
    (n > 1 ? '<ol class="parts">' + S.segs.map((x, i) => '<li>' +
      '<span class="p-name">' + esc(x.file.name) + '</span>' +
      '<span class="p-time">' + fmtClock(x.offset, 0) + ' – ' + fmtClock(x.offset + x.duration, 0) + '</span>' +
      '<span class="p-btns">' +
      '<button type="button" class="x" data-up="' + i + '"' + (i ? '' : ' disabled') + ' aria-label="Выше">↑</button>' +
      '<button type="button" class="x" data-down="' + i + '"' + (i < n - 1 ? '' : ' disabled') + ' aria-label="Ниже">↓</button>' +
      '<button type="button" class="x" data-rm="' + i + '" aria-label="Убрать часть">×</button></span></li>').join('') + '</ol>' +
      '<p class="note">Части стоят по порядку записи камеры. Если порядок неверный, поправьте стрелками.</p>' : '') +
    (S.segs.some(x => x.useFrames) ? '<div class="note">Покадровое чтение оригинала. Предпросмотр этой дорожки без звука.</div>' : '') +
    (mixed ? '<div class="warn">У частей разный размер кадра — в готовом видео они впишутся в кадр первой части.</div>' : '') +
    (m.decodable === false && comparing ? '<div class="note">Сравнение использует встроенный плеер браузера. Экспорт может занять больше времени.</div>' :
      m.decodable === false ? '<div class="warn">Видео в формате ' + esc(m.codec || '?') + ' браузер показывает, но не может пересобрать. Для экспорта откройте сайт в Chrome или Edge.</div>' : '');
  $('#video-pick').textContent = 'Выбрать другое видео';
  $('#video-add').hidden = false;
  const move = (i, j) => { const segs = S.segs.slice(); const [x] = segs.splice(i, 1); segs.splice(j, 0, x); reorder(segs); };
  $$('[data-up]', box).forEach((b) => (b.onclick = () => move(Number(b.dataset.up), Number(b.dataset.up) - 1)));
  $$('[data-down]', box).forEach((b) => (b.onclick = () => move(Number(b.dataset.down), Number(b.dataset.down) + 1)));
  $$('[data-rm]', box).forEach((b) => (b.onclick = () => { const segs = S.segs.slice(); segs.splice(Number(b.dataset.rm), 1); reorder(segs); }));
}
// Порядок частей поменялся — метки на дорожке уже не про те кадры, их нужно поставить заново.
async function reorder(segs) {
  if (locked()) return;
  const prevKey = projKey();
  const hadMarks = S.markers.length > 0;
  S.cuts = [];
  S.markers = [];
  S.trim = { a: null, b: null };
  await setSegments(segs, prevKey);
  if (hadMarks) toast('Порядок частей изменился — поставьте метки и обрезку заново');
}

$('#video-file').onchange = (e) => { openVideos(e.target.files, false); e.target.value = ''; };
$('#video-more').onchange = (e) => { openVideos(e.target.files, true); e.target.value = ''; };
$('#video-pick').onclick = () => $('#video-file').click();
$('#video-add').onclick = () => $('#video-more').click();
const vp = $('#viewport');
['dragenter', 'dragover'].forEach((ev) => vp.addEventListener(ev, (e) => { e.preventDefault(); $('#drop').classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => vp.addEventListener(ev, (e) => { e.preventDefault(); $('#drop').classList.remove('over'); }));
vp.addEventListener('drop', (e) => openVideos(e.dataTransfer.files, false));

// ---- Какая часть сейчас в плеере ----
let cur = -1;
const curTime = () => (cur >= 0 && S.segs[cur] ? S.segs[cur].offset + (video.currentTime || 0) : 0);
function segAt(t) {
  const i = S.segs.findIndex((x) => t < x.offset + x.duration);
  return i < 0 ? S.segs.length - 1 : i;
}
function resetPlayer() {
  if (video !== nativeVideo) video.dispose();
  video = nativeVideo;
  video.onloadeddata = video.onerror = null;
  video.removeAttribute('src');
  video.load();
}

async function loadSeg(i, local) {
  if (i === cur) { video.currentTime = local; return; }
  const part = S.segs[i];
  cur = i;
  if (video !== nativeVideo) resetPlayer();
  if (!part.useFrames) {
    try {
      progress(25, 'Читаем первый кадр');
      const player = nativeVideo;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(failed, 8000);
        function clear() {
          clearTimeout(timer);
          player.onloadeddata = player.onerror = null;
        }
        function failed() {
          clear();
          reject(new Error('Не удалось прочитать кадр'));
        }
        function loaded() {
          if (!player.videoWidth) return failed();
          clear();
          if (local || player.currentTime) player.currentTime = local;
          resolve();
        }
        player.onloadeddata = loaded;
        player.onerror = failed;
        if (player.src !== part.url) player.src = part.url;
        else if (player.error) failed();
        else if (player.readyState >= 2) loaded();
        else player.preload = 'auto';
      });
      return;
    } catch {
      const { inspectTracks } = await import('./hevc.js?v=dev');
      Object.assign(part, await inspectTracks(part.file));
    }
  }
  progress(28, 'Подготовка декодера');
  resetPlayer();
  const { FramePlayer } = await import('./hevc.js?v=dev');
  video = new FramePlayer(error => toast(error.message, true));
  listen(video);
  await video.open(part, local);
}

// ---- Предпросмотр ----
function sizePreview() {
  if (!S.meta) return;
  const r = vp.getBoundingClientRect();
  const ar = S.meta.width / S.meta.height;
  let w = r.width;
  let h = w / ar;
  if (h > r.height) { h = r.height; w = h * ar; }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  pv.style.width = Math.floor(w) + 'px';
  pv.style.height = Math.floor(h) + 'px';
  // Не больше самого видео: незачем рисовать больше пикселей, чем в кадре.
  const k = Math.min(dpr, S.meta.width / w);
  pv.width = Math.max(2, Math.round(w * k));
  pv.height = Math.max(2, Math.round(h * k));
  renderFrame();
}
new ResizeObserver(() => sizePreview()).observe(vp);

function overlayInfo() {
  const d = S.driver;
  return {
    name: d ? d.name : '',
    kart: S.kart,
    heatBest: S.heat ? S.heat.best : null,
    maxLap: S.laps.reduce((a, l) => Math.max(a, isFinite(l.t) ? l.t : 0), 0) || 59.99,
  };
}
const stateFor = (t) => stateAt(t, S.laps, S.markers, { final: S.style.bestMode === 'final' });

// Кадр части вписывается в кадр первой (если размеры разные).
function drawVideoFrame(ctx, W, H) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;
  if (Math.abs(vw / vh - W / H) < 0.01) { ctx.drawImage(video.image || video, 0, 0, W, H); return; }
  const k = Math.min(W / vw, H / vh);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(video.image || video, (W - vw * k) / 2, (H - vh * k) / 2, vw * k, vh * k);
}

let lastLapRow = -2;
function renderFrame(t) {
  if (t == null) t = curTime();
  if (S.meta && video.readyState >= 2) {
    drawVideoFrame(pctx, pv.width, pv.height);
    if (comparing) {
      drawLayers(pctx, pv.width, pv.height, editorEntry(t), t, assets, $('#hud').checked, $('#names').checked);
    } else drawOverlay(pctx, pv.width, pv.height, stateFor(t), overlayInfo(), S.style, assets);
  }
  $('#clock').textContent = fmtClock(t) + (S.meta ? ' / ' + fmtClock(S.meta.duration, 0) : '');
  timeline.draw();
  const st = stateFor(t);
  const row = st.phase === 'lap' ? st.lap : -1;
  if (row !== lastLapRow) {
    renderSectors(t);
    lastLapRow = row;
    $$('#laps-box tr[data-i]').forEach((tr) => tr.classList.toggle('cur', Number(tr.dataset.i) === row));
  }
}
let rafPending = false;
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; renderFrame(); });
}
let loopPrev = 0;
function loop() {
  if (video.paused || video.ended) { $('#play').classList.remove('playing'); renderFrame(); return; }
  // Дошли до конца обрезки — останавливаемся, как в готовом видео.
  const now = curTime();
  if (S.trim.b != null && loopPrev < S.trim.b && now >= S.trim.b) { video.pause(); loopPrev = now; return; }
  loopPrev = now;
  renderFrame();
  timeline.follow(curTime());
  requestAnimationFrame(loop);
}
function listen(player) {
  player.addEventListener('play', () => { $('#play').classList.add('playing'); requestAnimationFrame(loop); });
  player.addEventListener('pause', () => { $('#play').classList.remove('playing'); renderFrame(); });
  player.addEventListener('seeked', () => renderFrame());
  player.addEventListener('ended', () => {
    if (player === video && cur >= 0 && cur < S.segs.length - 1) {
      loadSeg(cur + 1, 0).then(() => video.play()).catch(e => toast(e.message, true));
    }
  });
}
listen(nativeVideo);

// ---- Управление воспроизведением ----
function seek(t) {
  if (!S.meta) return;
  t = Math.max(0, Math.min(S.meta.duration - 0.001, t));
  const i = segAt(t);
  if (i === cur) {
    video.currentTime = t - S.segs[i].offset;
    renderFrame(t);
    return;
  }
  const playing = !video.paused;
  loadSeg(i, t - S.segs[i].offset).then(() => { if (playing) video.play().catch(() => {}); renderFrame(); }, () => {});
  renderFrame(t);
}
function togglePlay() {
  if (!S.meta) return;
  if (video.paused) {
    // В конце последней части — начинаем сначала.
    if (curTime() >= S.meta.duration - 0.05) seek(0);
    video.play().catch(() => {});
  } else video.pause();
}
function step(frames) {
  if (!S.meta) return;
  video.pause();
  seek(curTime() + frames / (S.meta.fps || 30));
}
$('#play').onclick = togglePlay;
$('#back').onclick = () => step(-1);
$('#fwd').onclick = () => step(1);
$('#mute').onclick = () => { const m = $('#mute').classList.toggle('muted'); video.muted = m; };
$('#mute').classList.add('muted');

// ---- Таймлайн ----
const timeline = new Timeline($('#timeline'), () => ({
  duration: S.meta ? S.meta.duration : 0,
  time: curTime(),
  laps: S.laps,
  markers: S.markers,
  cuts: comparing && S.markers.length ? S.cuts : [],
  bestIdx: (bestOf(S.laps) || { i: -1 }).i,
  joints: S.segs.slice(1).map((x) => x.offset),
  trim: S.trim,
}), {
  seek: (t) => { video.pause(); seek(t); },
  moveEdge: (idx, t) => {
    previewCache = null;
    const end = S.markers[S.markers.length - 1];
    S.markers = idx === 0 ? fitMarkers(S.laps, Math.min(t, end - 1), end) : fitMarkers(S.laps, S.markers[0], Math.max(t, S.markers[0] + 1));
    scheduleRender();
  },
  moveMarker: (idx, t) => { previewCache = null; S.markers = moveMarker(S.markers, idx, t); scheduleRender(); },
  moveCut: (idx, t) => {
    previewCache = null;
    if (t <= (S.cuts[idx - 1] ?? -1) || t >= (S.cuts[idx + 1] ?? Infinity)) return;
    if (placeCut(S, t, idx)) { video.pause(); seek(t); }
  },
  moveTrim: (k, t) => { setTrim(k, t, true); },
  dragEnd: () => { saveProject(); renderLaps(); },
});

// ---- Обрезка ----
// Начало и конец готового видео. Между ними должно оставаться хотя бы 2 секунды.
function setTrim(k, t, quiet) {
  if (!S.meta) return;
  const d = S.meta.duration;
  t = Math.max(0, Math.min(d, t));
  if (k === 'a') {
    if (S.trim.b != null && t > S.trim.b - 2) { if (!quiet) toast('Начало должно быть раньше конца', true); t = Math.max(0, S.trim.b - 2); }
    S.trim.a = t < 0.05 ? null : t;
  } else {
    if (S.trim.a != null && t < S.trim.a + 2) { if (!quiet) toast('Конец должен быть позже начала', true); t = Math.min(d, S.trim.a + 2); }
    S.trim.b = t > d - 0.05 ? null : t;
  }
  if (quiet) { scheduleRender(); renderTrim(); return; }
  afterTrim(k === 'a' ? 'Начало видео: ' + fmtClock(t, 1) : 'Конец видео: ' + fmtClock(t, 1));
}
function trimToHeat() {
  if (S.markers.length < 2) return toast('Сначала поставьте старт и финиш заезда', true);
  const pad = 5;
  S.trim = { a: null, b: null };
  setTrim('a', S.markers[0] - pad, true);
  setTrim('b', S.markers[S.markers.length - 1] + pad, true);
  afterTrim('Видео обрезано по заезду, по 5 секунд до старта и после финиша');
}
function afterTrim(msg) {
  if (msg) toast(msg);
  saveProject();
  renderTrim();
  scheduleRender();
}
function renderTrim() {
  const box = $('#trim-box');
  if (!box) return;
  if (!S.meta) { box.innerHTML = ''; return; }
  const d = S.meta.duration;
  const a = S.trim.a == null ? 0 : S.trim.a;
  const b = S.trim.b == null ? d : S.trim.b;
  const cut = S.trim.a != null || S.trim.b != null;
  box.innerHTML = '<section class="trim">' +
    '<h3>Обрезка видео</h3>' +
    '<p class="note">Уберите посадку в карт и выход из него: отметьте, с какого кадра начать готовое видео и на каком закончить. Ручки обрезки можно двигать на таймлайне.</p>' +
    '<div class="fit' + (cut ? ' good' : '') + '">' + (cut
      ? 'В готовое видео войдёт <b>' + fmtClock(a, 1) + ' – ' + fmtClock(b, 1) + '</b>, это <b>' + fmtClock(b - a, 0) + '</b> из ' + fmtClock(d, 0) + '.'
      : 'Видео не обрезано: войдёт целиком, <b>' + fmtClock(d, 0) + '</b>.') + '</div>' +
    '<div class="btn-row trim-btns">' +
    '<button class="btn ghost small" type="button" id="trim-a" title="Клавиша I"><i class="brk a"></i>Начало здесь</button>' +
    '<button class="btn ghost small" type="button" id="trim-b" title="Клавиша O">Конец здесь<i class="brk b"></i></button>' +
    (S.markers.length > 1 ? '<button class="btn ghost small" type="button" id="trim-heat">По заезду ±5 с</button>' : '') +
    (cut ? '<button class="btn ghost small" type="button" id="trim-go">К началу</button><button class="btn ghost small" type="button" id="trim-clear">Без обрезки</button>' : '') +
    '</div></section>';
  $('#trim-a').onclick = () => setTrim('a', curTime());
  $('#trim-b').onclick = () => setTrim('b', curTime());
  if ($('#trim-heat')) $('#trim-heat').onclick = trimToHeat;
  if ($('#trim-go')) $('#trim-go').onclick = () => { video.pause(); seek(a); };
  if ($('#trim-clear')) $('#trim-clear').onclick = () => { S.trim = { a: null, b: null }; afterTrim('Обрезка убрана'); };
}
function zoomToHeat() {
  if (!S.markers.length || !S.meta) return;
  const a = S.markers[0];
  const b = S.markers[S.markers.length - 1];
  const pad = Math.max(3, (b - a) * 0.04);
  timeline.setView(a - pad, b + pad);
}
$('#zoom-in').onclick = () => timeline.zoomBy(0.6, curTime());
$('#zoom-out').onclick = () => timeline.zoomBy(1 / 0.6, curTime());
$('#zoom-fit').onclick = () => (S.markers.length ? zoomToHeat() : S.meta && timeline.setView(0, S.meta.duration));

// ---- Старт и финиш ----
function needLaps() {
  if (!S.meta) { toast('Сначала откройте видео', true); return true; }
  if (!S.laps.length) { toast('Загрузите заезд или введите круги на шаге 2', true); showStep('heat'); return true; }
  return false;
}
function setStart() {
  if (needLaps()) return;
  const t = curTime();
  const end = S.markers.length ? S.markers[S.markers.length - 1] : NaN;
  S.markers = fitMarkers(S.laps, t, end > t + 1 ? end : NaN);
  afterMarkers(isFinite(end) && end > t + 1 ? 'Старт поставлен, круги подогнаны' : 'Старт поставлен. Теперь найдите финиш последнего круга');
}
function setEnd() {
  if (needLaps()) return;
  const t = curTime();
  if (!S.markers.length) {
    S.markers = fitMarkers(S.laps, Math.max(0, t - totalTime(S.laps)), t);
    afterMarkers('Финиш поставлен. Старт стоит по сумме кругов — проверьте его');
    return;
  }
  if (t <= S.markers[0] + 1) return toast('Финиш должен быть позже старта', true);
  S.markers = fitMarkers(S.laps, S.markers[0], t);
  afterMarkers('Финиш поставлен, круги подогнаны');
}
function afterMarkers(msg) {
  if (msg) toast(msg);
  saveProject();
  markSteps();
  renderLaps();
  scheduleRender();
  if (S.step !== 'laps' && S.step !== 'design') showStep('laps');
}
$('#set-start').onclick = setStart;
$('#set-end').onclick = setEnd;

// ---- Заезд ----
async function loadHeat() {
  const url = normalizeHeatUrl($('#heat-url').value);
  if (!url) return toast('Вставьте ссылку на заезд вида https://timing.batyrshin.name/tracks/…/heats/…', true);
  $('#heat-url').value = url;
  const btn = $('#heat-load');
  btn.disabled = true;
  btn.textContent = 'Загружаю…';
  try {
    applyHeat(await fetchHeat(url, window.MELVN_API_URL));
  } catch (e) {
    toast('Сайт хронометража не ответил. Сохраните страницу заезда и откройте её ниже.', true);
    $('#heat-fallback').open = true;
  }
  btn.disabled = false;
  btn.textContent = 'Загрузить круги';
}
function applyHeat(h) {
  if (!h.drivers.length) return toast('На странице нет таблицы кругов. Это точно страница заезда?', true);
  S.heat = h;
  if (h.url && /heats\/\d+/.test(h.url)) $('#heat-url').value = h.url;
  const k = $('#heat-kart').value.trim() || S.kart;
  S.kart = '';
  S.driver = null;
  if (k && h.drivers.some((d) => d.kart === k)) pickKart(k, true);
  else {
    if (k) toast('Карта ' + k + ' в этом заезде нет. Выберите свой ниже.', true);
    S.laps = [];
    renderHeat();
    markSteps();
  }
  saveProject();
}
$('#heat-load').onclick = loadHeat;
$('#heat-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#heat-kart').focus(); } });
$('#heat-kart').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (S.heat && normalizeHeatUrl($('#heat-url').value) === S.heat.url) pickKart($('#heat-kart').value.trim());
  else loadHeat();
});
$('#heat-file').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const owner = S;
  const html = await f.text();
  if (owner !== S) return;
  applyHeat(parseHeat(html, normalizeHeatUrl($('#heat-url').value)));
};

function pickKart(k, quiet, driverIdx) {
  if (!S.heat) return;
  k = String(k || '').trim();
  const list = S.heat.drivers.filter((d) => d.kart === k);
  if (!list.length) return toast('Карта ' + k + ' нет в этом заезде', true);
  const d = list[driverIdx || 0];
  const sameLaps = S.laps.length === d.laps.length;
  S.kart = k;
  S.driver = d;
  $('#heat-kart').value = k;
  S.laps = d.laps.map((l) => ({ t: l.t, on: true, pos: l.pos }));
  S.origLaps = S.laps.map((l) => Object.assign({}, l));
  // Если старт и финиш уже стоят — пересчитываем круги между ними.
  if (S.markers.length) S.markers = fitMarkers(S.laps, S.markers[0], sameLaps ? S.markers[S.markers.length - 1] : NaN);
  renderHeat();
  renderLaps();
  markSteps();
  saveProject();
  scheduleRender();
  if (!quiet) toast('Карт ' + k + ': ' + d.laps.length + ' кругов');
  else toast('Загружено: карт ' + k + ', ' + d.laps.length + ' кругов');
}

const ruDate = (iso) => {
  if (!iso) return '';
  const m = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const p = iso.split('-');
  return Number(p[2]) + ' ' + m[Number(p[1]) - 1] + ' ' + p[0];
};
function renderHeat() {
  const box = $('#heat-box');
  const h = S.heat;
  if (!h) { box.innerHTML = ''; return; }
  const karts = h.drivers.slice().sort((a, b) => (Number(a.kart) || 0) - (Number(b.kart) || 0));
  const d = S.driver;
  box.innerHTML = '<div class="heat-card">' +
    '<div class="heat-title">' + esc(h.name || 'Заезд') + '</div>' +
    '<div class="heat-meta">' + esc([h.track, ruDate(h.date), h.time].filter(Boolean).join(', ')) + '</div>' +
    (d ? '<div class="picked"><div class="big">Карт ' + esc(d.kart) + '</div><div class="best">' + fmtLap(d.best) + '</div>' +
      '<div class="sub">' + esc(d.name) + ', P' + d.pos + ' из ' + h.drivers.length + ', ' + d.laps.length + ' кругов</div><div class="sub">лучший</div></div>' : '') +
    '<h3 style="margin:16px 0 8px">' + (d ? 'Другой карт' : 'Выберите свой карт') + '</h3>' +
    '<div class="karts">' + karts.map((x) => {
      const idx = h.drivers.filter((y) => y.kart === x.kart).indexOf(x);
      return '<button type="button" class="kart' + (d === x ? ' on' : '') + '" data-kart="' + esc(x.kart) + '" data-idx="' + idx + '"><b>' + esc(x.kart || '?') + '</b><span>P' + x.pos + ' · ' + fmtLap(x.best) + '</span></button>';
    }).join('') + '</div>' +
    (d ? '<button class="btn wide" style="margin-top:16px" type="button" id="to-laps">Дальше: отметить круги на видео</button>' : '') +
    '</div>';
  $$('[data-kart]', box).forEach((b) => (b.onclick = () => pickKart(b.dataset.kart, false, Number(b.dataset.idx))));
  const next = $('#to-laps');
  if (next) next.onclick = () => showStep('laps');
}

// ---- Круги ----
function refit() {
  if (!S.markers.length) return;
  S.markers = fitMarkers(S.laps, S.markers[0], S.markers[S.markers.length - 1]);
}
function renderSectors(time = curTime()) {
  $('#sector-panel').hidden = !comparing;
  if (!comparing) return;
  const lap = lapAt(S.markers, time);
  const list = $('#cut-list');
  $('#cut-lap').textContent = lap < 0 ? '' : '· Круг ' + (lap + 1);
  if (lap < 0) {
    list.textContent = 'Поставьте старт и выберите кадр внутри круга.';
    return;
  }
  list.innerHTML = splitLap(S, lap).map(part => {
    const index = S.cuts.indexOf(part.at);
    const buttons = part.finish ? '<small>Финиш</small>' :
      '<button data-recut="' + index + '" title="Перенести границу на текущий кадр">Сюда</button>' +
      '<button data-uncut="' + index + '" aria-label="Удалить границу S' + part.sector + '">×</button>';
    return '<div><b>S' + part.sector + '</b><span>' + fmtLap(part.duration) + '</span>' +
      '<button data-jump="' + part.at + '" title="Перейти к границе">' + fmtClock(part.at) + '</button>' + buttons + '</div>';
  }).join('');
}
function editCut(index = -1) {
  if (!comparing || locked()) return;
  video.pause();
  if (!S.meta || !S.markers.length) return toast('Загрузите видео и поставьте старт первого круга', true);
  if (!placeCut(S, curTime(), index)) return toast('Выберите другой кадр внутри этого круга, между метками', true);
  showStep('laps');
  saveProject();
  scheduleRender();
}
$('#cut').onclick = () => editCut();
$('#cut-list').onclick = event => {
  const b = event.target.closest('button');
  if (!b) return;
  if (b.hasAttribute('data-jump')) { video.pause(); seek(Number(b.dataset.jump)); }
  if (b.hasAttribute('data-recut')) editCut(Number(b.dataset.recut));
  if (b.hasAttribute('data-uncut')) {
    S.cuts.splice(Number(b.dataset.uncut), 1);
    renderSectors();
    scheduleRender();
    saveProject();
  }
};
function renderLaps() {
  renderSectors();
  renderTrim();
  const fit = $('#fit-box');
  const box = $('#laps-box');
  if (!S.laps.length) {
    fit.innerHTML = '<div class="fit">Загрузите заезд или введите времена вручную на шаге 2.</div>';
    box.innerHTML = '';
    return;
  }
  const total = totalTime(S.laps);
  if (S.markers.length === S.laps.length + 1) {
    const span = S.markers[S.markers.length - 1] - S.markers[0];
    const ratio = fitRatio(S.laps, S.markers);
    const diff = span - total;
    const bad = Math.abs(ratio - 1) > 0.02;
    fit.innerHTML = '<div class="fit ' + (bad ? 'bad' : 'good') + '">' +
      'На видео от старта до финиша <b>' + fmtClock(span) + '</b>, по хронометражу <b>' + fmtClock(total) + '</b>' +
      (bad ? '. Разница ' + Math.abs(diff).toFixed(1) + ' с — похоже, старт или финиш стоит не на том круге.' : '. Совпадает, разница ' + Math.abs(diff).toFixed(2) + ' с.') +
      '<div class="btn-row"><button class="btn ghost small" type="button" id="refit">Расставить круги заново</button>' +
      '<button class="btn ghost small" type="button" id="go-start">К старту</button>' +
      '<button class="btn ghost small" type="button" id="clear-marks">Убрать метки</button></div></div>';
    $('#refit').onclick = () => { refit(); afterMarkers('Круги расставлены по времени из хронометража'); };
    $('#go-start').onclick = () => { video.pause(); seek(S.markers[0]); };
    $('#clear-marks').onclick = () => { S.markers = []; afterMarkers('Метки убраны'); };
  } else {
    fit.innerHTML = '<div class="fit">Кругов: <b>' + S.laps.length + '</b>, всего <b>' + fmtClock(total) + '</b>. Меток на видео пока нет.</div>';
  }
  const best = bestOf(S.laps);
  const has = S.markers.length === S.laps.length + 1;
  box.innerHTML = '<table class="laps"><thead><tr><th>Круг</th><th>Время</th><th>На видео</th><th title="Учитывать в лучшем круге">Учёт</th><th></th></tr></thead><tbody>' +
    S.laps.map((l, i) => '<tr data-i="' + i + '" class="' + (best && best.i === i ? 'best' : '') + (l.on === false ? ' off' : '') + '">' +
      '<td class="no">' + (i + 1) + '</td>' +
      '<td><input class="lt" value="' + fmtLap(l.t) + '" data-lt="' + i + '" aria-label="Время круга ' + (i + 1) + '"></td>' +
      '<td>' + (has ? '<button class="at" type="button" data-at="' + i + '">' + fmtClock(S.markers[i], 2) + '</button>' : '—') + '</td>' +
      '<td><input type="checkbox" data-on="' + i + '"' + (l.on === false ? '' : ' checked') + ' aria-label="Учитывать круг ' + (i + 1) + '"></td>' +
      '<td><button class="x" type="button" data-del="' + i + '" aria-label="Удалить круг ' + (i + 1) + '">×</button></td></tr>').join('') +
    '</tbody></table>' +
    '<div class="btn-row" style="margin-top:12px"><button class="btn ghost small" type="button" id="lap-add">Добавить круг</button>' +
    '<button class="btn ghost small" type="button" id="lap-reset">Вернуть исходные времена</button></div>' +
    '<p class="note">Снимите галочку «Учёт» у круга с пит-стопом или аварией, чтобы он не считался лучшим.</p>';
  lastLapRow = -2;
  $$('[data-lt]', box).forEach((inp) => (inp.onchange = () => {
    const i = Number(inp.dataset.lt);
    const v = parseLapTime(inp.value);
    if (!(v > 0)) { inp.value = fmtLap(S.laps[i].t); return toast('Время круга пишется так: 37.322 или 1:09.311', true); }
    S.laps[i].t = v;
    refit();
    afterLapsChange();
  }));
  $$('[data-on]', box).forEach((c) => (c.onchange = () => { S.laps[Number(c.dataset.on)].on = c.checked; afterLapsChange(); }));
  $$('[data-at]', box).forEach((b) => (b.onclick = () => { video.pause(); seek(S.markers[Number(b.dataset.at)]); }));
  $$('[data-del]', box).forEach((b) => (b.onclick = () => {
    const i = Number(b.dataset.del);
    const n = S.laps.length;
    S.laps.splice(i, 1);
    if (S.markers.length === n + 1) {
      // Первый круг убрали — старт переезжает на следующую метку, последний — финиш на предыдущую.
      if (i === 0) S.markers.splice(0, 1);
      else if (i === n - 1) S.markers.splice(n, 1);
      else { S.markers.splice(i + 1, 1); refit(); }
    }
    if (!S.laps.length) S.markers = [];
    afterLapsChange();
  }));
  $('#lap-add').onclick = () => {
    const avg = totalTime(S.laps) / S.laps.length || 40;
    S.laps.push({ t: Math.round(avg * 1000) / 1000, on: true, pos: null });
    if (S.markers.length) S.markers.push(S.markers[S.markers.length - 1] + avg);
    afterLapsChange();
  };
  $('#lap-reset').onclick = () => {
    S.laps = S.origLaps.map((l) => Object.assign({}, l));
    if (S.markers.length) S.markers = fitMarkers(S.laps, S.markers[0], NaN);
    afterLapsChange();
    toast('Исходные времена восстановлены');
  };
}
function afterLapsChange() {
  saveProject();
  markSteps();
  renderLaps();
  scheduleRender();
}

// ---- Дизайн ----
const PRESETS = [
  { name: 'M-ELVN', dot: '#ff5a00', set: { panel: '#101011', panelAlpha: 78, accent: '#ff5a00', text: '#ffffff', muted: '#a1a1a8', record: '#ff5a00', faster: '#3ddc84', slower: '#ff5257' } },
  { name: 'Светлая', dot: '#ffffff', set: { panel: '#ffffff', panelAlpha: 94, accent: '#ff5a00', text: '#101011', muted: '#6b6b73', record: '#ff5a00', faster: '#0f9d58', slower: '#e5383b' } },
  { name: 'Карбон', dot: '#3a3a3f', set: { panel: '#000000', panelAlpha: 55, accent: '#ffffff', text: '#ffffff', muted: '#c4c4ca', record: '#ffffff', faster: '#3ddc84', slower: '#ff5257' } },
  { name: 'Оранжевая', dot: '#ff5a00', ring: true, set: { panel: '#ff5a00', panelAlpha: 92, accent: '#101011', text: '#ffffff', muted: '#ffe0cc', record: '#101011', faster: '#101011', slower: '#ffffff' } },
];
const getPath = (k) => k.split('.').reduce((o, p) => (o ? o[p] : undefined), S.style);
function setPath(k, v) {
  const parts = k.split('.');
  let o = S.style;
  while (parts.length > 1) o = o[parts.shift()];
  o[parts[0]] = v;
}
const OUT = { size: '%', marginX: '%', marginY: '%', panelAlpha: '%', shade: '%', blur: '', radius: '' };

function fontOptions() {
  const custom = S.customFonts.map((f) => '<option value="' + esc(f) + '">' + esc(f) + '</option>').join('');
  const extra = S.gfonts.filter((f) => !GOOGLE_FONTS.some((g) => g.name === f));
  return (custom ? '<optgroup label="Мои шрифты">' + custom + '</optgroup>' : '') +
    '<optgroup label="С кириллицей">' + GOOGLE_FONTS.filter((g) => g.cyr).map((g) => '<option>' + esc(g.name) + '</option>').join('') + '</optgroup>' +
    '<optgroup label="Только латиница и цифры">' + GOOGLE_FONTS.filter((g) => !g.cyr).map((g) => '<option>' + esc(g.name) + '</option>').join('') + '</optgroup>' +
    (extra.length ? '<optgroup label="Подключённые">' + extra.map((f) => '<option>' + esc(f) + '</option>').join('') + '</optgroup>' : '');
}
function fillDesign() {
  $$('[data-fonts]').forEach((sel) => {
    sel.innerHTML = fontOptions();
    const v = getPath(sel.dataset.k);
    if (!$$('option', sel).some((o) => o.value === v)) sel.insertAdjacentHTML('afterbegin', '<option>' + esc(v) + '</option>');
  });
  $$('.design [data-k]').forEach((el) => {
    const v = getPath(el.dataset.k);
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v;
  });
  $$('[data-out]').forEach((o) => (o.textContent = getPath(o.dataset.out) + (OUT[o.dataset.out.split('.').at(-1)] || '')));
  $$('[data-layout]').forEach((b) => { b.classList.toggle('on', b.dataset.layout === S.style.layout); b.setAttribute('aria-checked', b.dataset.layout === S.style.layout); });
  $$('[data-anchor]').forEach((b) => { b.classList.toggle('on', b.dataset.anchor === S.style.anchor); b.setAttribute('aria-checked', b.dataset.anchor === S.style.anchor); });
}
function styleChanged() { saveStyle(); scheduleRender(); }
function ensureFonts() {
  [S.style.numFont, S.style.labelFont, S.style.ghost.font].forEach((f) => loadGoogleFont(f).then(() => scheduleRender()));
}

$$('.design [data-k]').forEach((el) => {
  const ev = el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input';
  el.addEventListener(ev, () => {
    const k = el.dataset.k;
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.type === 'range' || el.hasAttribute('data-num')) v = Number(v);
    setPath(k, v);
    const out = $('[data-out="' + k + '"]');
    if (out) out.textContent = v + (OUT[k.split('.').at(-1)] || '');
    if (k === 'numFont' || k === 'labelFont' || k === 'ghost.font') ensureFonts();
    styleChanged();
  });
});
$$('[data-layout]').forEach((b) => (b.onclick = () => { S.style.layout = b.dataset.layout; fillDesign(); styleChanged(); }));
$$('[data-anchor]').forEach((b) => (b.onclick = () => { S.style.anchor = b.dataset.anchor; fillDesign(); styleChanged(); }));
$('#presets').innerHTML = PRESETS.map((p, i) => '<button type="button" class="preset" data-preset="' + i + '"><i style="background:' + p.dot + (p.ring ? ';box-shadow:inset 0 0 0 4px #101011' : ';box-shadow:inset 0 0 0 1px #3a3a3f') + '"></i>' + esc(p.name) + '</button>').join('');
$$('[data-preset]').forEach((b) => (b.onclick = () => { Object.assign(S.style, PRESETS[Number(b.dataset.preset)].set); fillDesign(); styleChanged(); }));

$('#font-file').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const name = await addCustomFont(f);
    if (S.customFonts.indexOf(name) < 0) S.customFonts.push(name);
    S.style.numFont = name;
    fillDesign();
    styleChanged();
    toast('Шрифт «' + name + '» добавлен и выбран для цифр');
  } catch (err) {
    toast('Не получилось прочитать шрифт. Подойдут файлы OTF, TTF или WOFF.', true);
  }
};
$('#gfont-form').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('#gfont-name').value.trim().replace(/\s+/g, ' ');
  if (!name) return;
  const ok = await loadGoogleFont(name);
  if (!ok) return toast('Шрифт «' + name + '» не нашёлся в Google Fonts. Проверьте написание, как на fonts.google.com.', true);
  if (S.gfonts.indexOf(name) < 0) { S.gfonts.push(name); store.set('tele:gfonts', S.gfonts); }
  S.style.numFont = name;
  $('#gfont-name').value = '';
  fillDesign();
  styleChanged();
  toast('Шрифт «' + name + '» подключён и выбран для цифр');
};
$('#style-save').onclick = () => {
  const blob = new Blob([JSON.stringify({ melvnTelemetryStyle: 1, style: S.style }, null, 2)], { type: 'application/json' });
  download(blob, 'm-elvn-telemetry-style.json');
};
$('#style-file').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    S.style = mergeStyle(data.style || data);
    fillDesign();
    ensureFonts();
    styleChanged();
    toast('Стиль загружен');
  } catch (err) {
    toast('Это не файл стиля', true);
  }
};
$('#style-reset').onclick = () => { S.style = mergeStyle(DEFAULT_STYLE); fillDesign(); ensureFonts(); styleChanged(); toast('Стиль M-ELVN'); };

// ---- Экспорт ----
function exportRange() {
  const mode = $('#ex-range').value;
  if (mode === 'trim') return { from: S.trim.a == null ? 0 : S.trim.a, to: S.trim.b == null ? S.meta.duration : S.trim.b };
  const all = mode === 'all' || S.markers.length < 2;
  if (all) return { from: 0, to: S.meta.duration };
  const pad = Number($('#ex-pad').value);
  return { from: Math.max(0, S.markers[0] - pad), to: Math.min(S.meta.duration, S.markers[S.markers.length - 1] + pad) };
}
function outSize() {
  const want = Number($('#ex-size').value);
  let W = S.meta.width;
  let H = S.meta.height;
  if (want && want < Math.min(W, H)) { const k = want / Math.min(W, H); W = Math.round((W * k) / 2) * 2; H = Math.round((H * k) / 2) * 2; }
  return { W, H };
}
let rangeTouched = false;
function renderExport() {
  const sel = $('#ex-range');
  const cut = S.trim.a != null || S.trim.b != null;
  sel.querySelector('[value="trim"]').disabled = !cut;
  // По умолчанию сохраняем то, что обрезали на шаге 3.
  if (!rangeTouched || (sel.value === 'trim' && !cut)) sel.value = cut ? 'trim' : 'heat';
  $('#ex-pad-out').textContent = $('#ex-pad').value + ' с';
  $('#ex-pad-row').hidden = sel.value !== 'heat';
  const sum = $('#ex-summary');
  const go = $('#ex-go');
  if (!S.meta) { sum.textContent = 'Сначала откройте видео.'; go.disabled = true; return; }
  go.disabled = !!S.exporting;
  const r = exportRange();
  const { W, H } = outSize();
  const warn = !S.markers.length ? '<br>Меток кругов нет — телеметрии на видео не будет. Отметьте старт и финиш на шаге 3.' : '';
  sum.innerHTML = 'Будет сохранено <b>' + fmtClock(r.to - r.from, 0) + '</b> видео, с ' + fmtClock(r.from, 0) + ' по ' + fmtClock(r.to, 0) + ', кадр <b>' + W + '×' + H + '</b>.' + warn;
}
['ex-range', 'ex-pad', 'ex-size', 'ex-quality', 'ex-mode'].forEach((id) => $('#' + id).addEventListener('input', renderExport));
$('#ex-range').addEventListener('input', () => { rangeTouched = true; });

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const baseName = () => (S.segs.length ? S.segs[0].file.name.replace(/\.[^.]+$/, '') : 'video');

$('#ex-go').onclick = async () => {
  if (!S.meta || S.exporting) return;
  video.pause();
  const mode = $('#ex-mode').value;
  const name = baseName() + (mode === 'green' ? '_telemetry_green' : '_telemetry') + '.mp4';
  const mod = await loadExport();
  const target = await mod.pickTarget(name);
  if (!target) return;
  const r = exportRange();
  const style = mergeStyle(S.style);
  const info = overlayInfo();
  const laps = S.laps.map((l) => Object.assign({}, l));
  const markers = S.markers.slice();
  const opts = { final: style.bestMode === 'final' };
  S.exporting = { conv: null, started: performance.now() };
  $('#ex-go').disabled = true;
  $('#ex-progress').hidden = false;
  $('#ex-bar').style.width = '0%';
  $('#ex-status').textContent = 'Готовлю…';
  try {
    const res = await mod.exportVideo({
      segments: S.segs.map((x) => ({ file: x.file, offset: x.offset, duration: x.duration })),
      target,
      from: r.from,
      to: r.to,
      height: Number($('#ex-size').value),
      quality: $('#ex-quality').value,
      mode,
      draw: (ctx, W, H, t) => drawOverlay(ctx, W, H, stateAt(t, laps, markers, opts), info, style, assets),
      onConversion: (c) => { if (S.exporting) S.exporting.conv = c; },
      onProgress: (p) => {
        $('#ex-bar').style.width = (p * 100).toFixed(1) + '%';
        const spent = (performance.now() - S.exporting.started) / 1000;
        const left = p > 0.02 ? (spent / p) * (1 - p) : NaN;
        $('#ex-status').textContent = Math.floor(p * 100) + '%' + (isFinite(left) ? ', осталось около ' + (left > 90 ? Math.round(left / 60) + ' мин' : Math.max(1, Math.round(left)) + ' с') : '');
      },
    });
    if (res.blob) download(res.blob, name);
    $('#ex-bar').style.width = '100%';
    $('#ex-status').textContent = 'Готово: ' + name;
    toast('Видео сохранено');
  } catch (e) {
    const canceled = e && /cancel/i.test(e.name + ' ' + e.message);
    $('#ex-status').textContent = canceled ? 'Отменено' : 'Ошибка';
    if (!canceled) toast((e && e.message) || 'Не получилось сохранить видео', true);
  }
  S.exporting = null;
  renderExport();
};
$('#ex-cancel').onclick = () => {
  if (S.exporting && S.exporting.conv) S.exporting.conv.cancel();
};
window.addEventListener('beforeunload', (e) => { if (S.exporting) { e.preventDefault(); e.returnValue = ''; } });

$('#ex-frame').onclick = () => {
  if (!S.meta) return;
  const c = document.createElement('canvas');
  c.width = S.meta.width;
  c.height = S.meta.height;
  const ctx = c.getContext('2d');
  if ($('#ex-mode').value === 'green') { ctx.fillStyle = '#00b140'; ctx.fillRect(0, 0, c.width, c.height); }
  else drawVideoFrame(ctx, c.width, c.height);
  const t = curTime();
  drawOverlay(ctx, c.width, c.height, stateFor(t), overlayInfo(), S.style, assets);
  c.toBlob((b) => b && download(b, baseName() + '_' + fmtClock(t, 0).replace(/:/g, '-') + '.png'), 'image/png');
};

// ---- Клавиши ----
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if ($('#help').open || $('#comparison').open) return;
  const k = e.key;
  if (comparing && ['d', 'в'].includes(k.toLowerCase())) { e.preventDefault(); if (!e.repeat) editCut(); return; }
  if (k === ' ' || k === 'k' || k === 'л') { e.preventDefault(); togglePlay(); }
  else if (k === 'ArrowLeft') { e.preventDefault(); step(e.shiftKey ? -(S.meta ? S.meta.fps : 30) : -1); }
  else if (k === 'ArrowRight') { e.preventDefault(); step(e.shiftKey ? (S.meta ? S.meta.fps : 30) : 1); }
  else if (k === 's' || k === 'S' || k === 'ы' || k === 'Ы') { e.preventDefault(); setStart(); }
  else if (k === 'f' || k === 'F' || k === 'а' || k === 'А') { e.preventDefault(); setEnd(); }
  else if (k === 'i' || k === 'I' || k === 'ш' || k === 'Ш') { e.preventDefault(); setTrim('a', curTime()); }
  else if (k === 'o' || k === 'O' || k === 'щ' || k === 'Щ') { e.preventDefault(); setTrim('b', curTime()); }
  else if (k === '[' || k === ']' || k === 'х' || k === 'ъ') {
    if (!S.markers.length) return;
    e.preventDefault();
    const t = curTime();
    const fwd = k === ']' || k === 'ъ';
    const m = fwd ? S.markers.find((x) => x > t + 0.01) : S.markers.slice().reverse().find((x) => x < t - 0.01);
    if (m != null) { video.pause(); seek(m); }
  }
});

// ---- Справка ----
$('#help-btn').onclick = () => $('#help').showModal();
if (!store.get('tele:seenHelp')) {
  store.set('tele:seenHelp', true);
  setTimeout(() => $('#help').showModal(), 400);
}

// ---- Старт страницы ----
(async function init() {
  const last = store.get('tele:last');
  if (last) {
    if (last.heatUrl) $('#heat-url').value = last.heatUrl;
    if (last.kart) $('#heat-kart').value = last.kart;
  }
  S.customFonts = await loadCustomFonts();
  S.gfonts.forEach((f) => loadGoogleFont(f));
  fillDesign();
  ensureFonts();
  renderLaps();
  renderExport();
  markSteps();
  timeline.resize();
})();

// Один редактор работает с выбранным пилотом. Файлы и разметка остаются у владельца.

const pilots = [S];
let nextId = 1;
S.id = nextId++;
const pilotTitle = p => p.alias || p.driver?.name || (p.kart ? 'Карт ' + p.kart : 'Пилот ' + p.id);
const locked = () => S.exporting || !$('#busy').hidden || $('#heat-load').disabled;
function tabs() {
  $('#tabs').replaceChildren();
  for (const p of pilots) {
    const b = document.createElement('button');
    b.className = 'btn small' + (S === p ? '' : ' ghost');
    b.textContent = 'Пилот ' + p.id + (p.markers.length && p.meta ? ' ✓' : '');
    b.onclick = () => activate(p);
    $('#tabs').append(b);
  }
  if (pilots.length < 4) {
    const add = document.createElement('button');
    add.className = 'btn small ghost';
    add.textContent = '+ Пилот';
    add.onclick = () => {
      if (locked()) return;
      const p = {
        id: nextId++, segs: [], meta: null, heat: null, kart: '', driver: null,
        laps: [], origLaps: [], cuts: [], markers: [], trim: { a: null, b: null },
        style: mergeStyle(S.style), step: 'video', exporting: null,
        gfonts: S.gfonts, customFonts: S.customFonts, url: $('#heat-url').value,
      };
      pilots.push(p);
      activate(p);
    };
    $('#tabs').append(add);
  }
  $('#remove').disabled = pilots.length === 1;
  $('#pilot-name').value = S.alias || '';
  if (comparing) syncLayers();
}
async function activate(p) {
  if (p === S || locked()) return;
  video.pause();
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; persist(); }
  Object.assign(S, { time: curTime(), url: $('#heat-url').value, number: $('#heat-kart').value, times: $('#times').value });
  S = p;
  lastLapRow = -2;
  cur = -1;
  resetPlayer();
  pctx.clearRect(0, 0, pv.width, pv.height);
  $('#heat-url').value = p.url || '';
  $('#heat-kart').value = p.number || '';
  $('#times').value = p.times || '';
  $('#drop').hidden = !!p.meta;
  tabs();
  renderVideoInfo();
  renderHeat();
  renderLaps();
  fillDesign();
  ensureFonts();
  markSteps();
  showStep(p.step);
  timeline.setView(0, p.meta?.duration || 1);
  if (p.meta) {
    const i = segAt(p.time);
    beginLoading(p.segs[i].file.name, 'Возвращаемся к выбранному кадру');
    try {
      await loadSeg(i, p.time - p.segs[i].offset);
      sizePreview();
    } catch { toast('Откройте видео пилота заново', true); }
    finally { endLoading(); }
    renderSectors();
  }
  scheduleRender();
}
$('#pilot-name').oninput = e => { S.alias = e.target.value.trim(); syncLayers(); };
$('#remove').onclick = async () => {
  if (locked() || pilots.length === 1) return;
  if (S.segs.length && !confirm('Убрать онборд из сравнения? Исходные файлы останутся на устройстве.')) return;
  const old = S;
  pilots.splice(pilots.indexOf(old), 1);
  await activate(pilots[0]);
  old.segs.forEach(s => URL.revokeObjectURL(s.url));
};
function mode(on) {
  if (locked()) return toast('Дождитесь завершения текущей операции');
  comparing = on;
  $('#cut').hidden = !on;
  $('#ghost-design').hidden = $('#comparison-design').hidden = !on;
  scheduleRender();
  renderSectors();
  timeline.draw();
  if (S.meta) renderVideoInfo();
  $('#pilots').hidden = !on;
  $('#solo').classList.toggle('ghost', on);
  $('#compare').classList.toggle('ghost', !on);
  $('[data-step="export"]').lastChild.textContent = on ? 'Сетка' : 'Экспорт';
  if (on && S.step === 'export') showStep('video');
  tabs();
}
// Одна настройка каждого слоя для редактора, сетки и экспорта.
let ghostChosen = false;
function syncLayers() {
  previewCache = null;
  for (const id of ['hud', 'names', 'ghost']) $('#edit-' + id).checked = $('#' + id).checked;
  const ref = $('#reference');
  const last = Number(ref.value);
  const selected = pilots.find(p => p.id === last) || pilots[0];
  for (const select of [ref, $('#edit-ref')]) {
    select.replaceChildren(...pilots.map(p => new Option(pilotTitle(p), p.id)));
    select.value = selected.id;
  }
  $('#edit-ref-field').hidden = !$('#ghost').checked;
  $('#edit-status').textContent = !$('#ghost').checked ? 'Ghost выключен. Минисекторы можно показывать отдельно.'
    : pilots.length < 2 ? 'Добавьте второго пилота для сравнения.'
    : 'Дельты рассчитываются по разметке. Круг эталона и весь заезд выбираются в сетке.';
  scheduleRender();
}
for (const id of ['hud', 'names', 'ghost']) {
  $('#edit-' + id).onchange = e => {
    $('#' + id).checked = e.target.checked;
    if (id === 'ghost') ghostChosen = true;
    syncLayers();
  };
}
$('#edit-ref').onchange = e => { $('#reference').value = e.target.value; syncLayers(); };
$('#ghost').addEventListener('change', () => { ghostChosen = true; });
$('#comparison').addEventListener('close', syncLayers);
$('#ghost-design').ontoggle = () => {
  if ($('#ghost-design').open && !ghostChosen) {
    $('#ghost').checked = true;
    ghostChosen = true;
    syncLayers();
  }
};
function editorEntry(time) {
  const whole = $('#scope').value === 'heat';
  const lap = lapAt(S.markers, time);
  const key = whole && lap >= 0 ? 'heat' : lap;
  if (previewCache?.p === S && previewCache.key === key) return previewCache;
  const entry = comparisonEntry(S, pilotTitle(S), null);
  entry.key = key;
  previewCache = entry;
  if (lap < 0 || !S.laps[lap]) return entry;
  const start = S.markers[whole ? 0 : lap];
  const end = S.markers[whole ? S.laps.length : lap + 1];
  entry.range = { start, end, duration: end - start, result: whole ? totalTime(S.laps) : S.laps[lap].t };
  if (!$('#ghost').checked) return entry;
  const ref = pilots.find(p => p.id === Number($('#reference').value));
  if (!ref?.laps.length || ref.markers.length !== ref.laps.length + 1) return entry;
  const current = { ...S, selected: lap };
  const selected = ref.selected >= 0 && ref.selected < ref.laps.length ? ref.selected : 0;
  entry.isReference = ref === S;
  entry.ghost = ghostData(current, entry.isReference ? current : { ...ref, selected }, whole);
  return entry;
}
$('#ghost-apply').onclick = () => {
  for (const pilot of pilots) pilot.style.ghost = { ...S.style.ghost };
  styleChanged();
  toast('Оформление Ghost применено ко всем пилотам');
};
$('#ghost-reset').onclick = () => {
  S.style.ghost = { ...DEFAULT_STYLE.ghost };
  fillDesign();
  ensureFonts();
  styleChanged();
};
$('#compare').onclick = () => mode(true);
$('#solo').onclick = () => mode(false);
$('#apply-times').onclick = () => {
  const times = $('#times').value.trim().split(/[\s;]+/).map(parseLapTime);
  if (times.some(t => !Number.isFinite(t) || t <= 0)) return toast('Проверьте времена. Пример ввода: 37.322 36,812', true);
  if (S.laps.length && !confirm('Заменить круги и пересчитать метки от старта?')) return;
  S.heat = S.driver = null;
  S.kart = $('#heat-kart').value.trim();
  S.laps = times.map(t => ({ t, on: true, pos: null }));
  S.origLaps = S.laps.map(l => ({ ...l }));
  if (S.markers.length) S.markers = fitMarkers(S.laps, S.markers[0], NaN);
  renderHeat();
  afterLapsChange();
  showStep('laps');
};
async function openGrid() {
  if (locked()) return;
  if (pilots.length < 2) return toast('Добавьте второго пилота кнопкой «+ Пилот»');
  for (const p of pilots) {
    if (!p.meta || !p.laps.length || p.markers.length !== p.laps.length + 1) {
      await activate(p);
      showStep(!p.meta ? 'video' : !p.laps.length ? 'heat' : 'laps');
      return toast(pilotTitle(p) + ' — ' + (!p.meta ? 'откройте видео' : !p.laps.length ? 'добавьте круги' : 'отметьте старт'), true);
    }
  }
  video.pause();
  beginLoading('Онборды · ' + pilots.length, 'Подготовка сравнения');
  $('.editor').inert = $('#pilots').inert = true;
  try {
    const { compare } = await import('./compare.js?v=dev');
    const time = curTime();
    const lap = lapAt(S.markers, time);
    const whole = $('#scope').value === 'heat';
    let initialTime = 0;
    if (S.step === 'design' && lap >= 0) {
      if (!whole && S.selected == null) S.selected = lap;
      if (whole || S.selected === lap) initialTime = time - S.markers[whole ? 0 : lap];
    }
    await compare(pilots, pilotTitle, assets, download, tabs, initialTime);
  } catch (e) { toast(e.message, true); }
  finally {
    endLoading();
    $('.editor').inert = $('#pilots').inert = false;
  }
}
$('#grid').onclick = openGrid;
