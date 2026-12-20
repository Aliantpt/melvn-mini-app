import { ghostData, passedPoint } from './sectors.js?v=dev';
import { progress } from './loading.js?v=dev';
import { fmtDelta, fmtLap, fmtClock, stateAt, totalTime } from './laps.js?v=dev';
import { drawOverlay } from './overlay.js?v=dev';
import { readFrameRate, comparisonFrames, pickTarget, saveComparison } from './export.js?v=dev';

const $ = id => document.getElementById(id);
export const frameCount = (duration, fps) => Math.max(1, Math.ceil(duration * fps - 1e-7));

// Устраняем погрешность округления временных меток контейнера.
// 59,94 и 60 остаются разными частотами. Для нестандартных значений нет потолка.
export function commonRate(rates) {
  const raw = Math.max(...rates);
  const integer = Math.round(raw);
  const fractional = [24, 30, 48, 60, 120, 240].includes(integer) ? integer * 1000 / 1001 : integer;
  const nearest = Math.abs(raw - integer) < Math.abs(raw - fractional) ? integer : fractional;
  return Math.abs(nearest - raw) < raw * 0.00045 ? nearest : raw;
}

export function interval(p, whole) {
  const i = whole ? 0 : p.selected;
  const start = p.markers[i];
  const end = p.markers[whole ? p.laps.length : i + 1];
  if (!(start >= 0 && end > start && end <= p.meta.duration + 0.001)) return null;
  return { start, end, duration: end - start, result: whole ? totalTime(p.laps) : p.laps[i].t };
}

export function geometry(n, layout) {
  const cols = layout === 'column' ? 1 : layout === 'row' ? n : 2;
  const rows = Math.ceil(n / cols);
  const unit = Math.floor(Math.min(1920 / cols / 32, 1920 / rows / 18, Math.sqrt(2073600 / (cols * rows * 576))));
  const w = unit * 32, h = unit * 18;
  return { cols, rows, w, h };
}

function paint(ctx, img, entry, t, w, h, assets, fps) {
  const { p, range, info, label } = entry;
  const scale = Math.min(w / img.width, h / img.height);
  const width = img.width * scale, height = img.height * scale;
  ctx.beginPath();
  ctx.rect(1, 1, w - 2, h - 2);
  ctx.clip();
  ctx.drawImage(img, (w - width) / 2, (h - height) / 2, width, height);
  if ($('hud').checked) {
    const time = Math.min(range.end - 0.000001, range.start + t);
    const state = stateAt(time, p.laps, p.markers, { final: p.style.bestMode === 'final' });
    drawOverlay(ctx, w, h, state, info, p.style, assets);
  }
  if ($('names').checked) {
    const size = Math.round(w / 40);
    ctx.font = '600 ' + size + 'px Onest, sans-serif';
    const title = label + '  ·  ' + fmtLap(range.result) + (t + 1/fps >= range.duration - 1e-7 ? '  ·  Финиш' : '');
    const x = size * 0.65;
    const y = p.style.anchor?.startsWith('t') ? h - 2.5 * size : x;
    ctx.fillStyle = '#101011dc';
    const available = entry.ghost ? w * 0.53 : w - 2*x;
    ctx.fillRect(x, y, Math.min(available, ctx.measureText(title).width + 2*x), size * 1.8);
    ctx.fillStyle = '#ff5a00';
    ctx.fillRect(x, y, 4, size * 1.8);
    ctx.fillStyle = 'white';
    ctx.fillText(title, 2*x, y + 1.24*size, available - 2*x);
  }
  if (entry.ghost) drawGhost(ctx, entry, t, w, h, fps);
}

const tone = d => d == null || Math.abs(d) < 0.0005 ? '#fff' : d < 0 ? '#3ddc84' : '#ff7378';

function drawGhost(ctx, entry, time, w, h, fps) {
  const { ghost, isReference, range, p } = entry;
  const end = time + 1/fps >= range.duration - 1e-7;
  const point = passedPoint(ghost.points, end ? range.duration : time);
  const size = w / 40;
  const left = w * 0.57, width = w - left - size * 0.65;
  const rows = [];
  if (isReference) {
    rows.push(['GHOST', 'ЭТАЛОН', '#46ded0']);
    if (point) rows.push([point.index ? 'К' + point.lap + ' · S' + point.index : 'Круг ' + point.lap, fmtLap(point.duration)]);
  } else {
    const delta = point ? point.delta : ghost.total;
    const label = !point ? 'Итог' : end && ghost.equalDistance ? 'Финиш' : 'От старта';
    rows.push([label, delta == null ? '—' : fmtDelta(delta), tone(delta)]);
    if (point?.sector) rows.push(['К' + point.lap + ' · S' + point.sector, fmtDelta(point.splitDelta), tone(point.splitDelta)]);
    else if (point?.lapDelta != null) rows.push(['Круг ' + point.lap, fmtDelta(point.lapDelta), tone(point.lapDelta)]);
    else if (!point) rows.push(['До отсечки', '—']);
    else rows.push(['Круг ' + point.lap, 'Нет пары']);
  }
  const height = size * (rows.length * 1.45 + 0.55);
  const y = p.style.anchor?.startsWith('t') ? h - height - size * 0.65 : size * 0.65;
  ctx.fillStyle = '#101011e8';
  ctx.fillRect(left, y, width, height);
  ctx.fillStyle = '#46ded0';
  ctx.fillRect(left, y, size * 0.15, height);
  rows.forEach(([key, value, color], i) => {
    const line = y + size * (1.3 + i * 1.45);
    ctx.textAlign = 'left';
    ctx.font = '600 ' + size * 0.92 + 'px Onest, sans-serif';
    ctx.fillStyle = '#d5d5db';
    ctx.fillText(key, left + size * 0.65, line, width * 0.48);
    ctx.textAlign = 'right';
    ctx.font = '700 ' + size * 1.12 + 'px Onest, sans-serif';
    ctx.fillStyle = color || '#fff';
    ctx.fillText(value, left + width - size * 0.65, line, width * 0.42);
  });
}

function setupGhost(entries, whole) {
  const enabled = $('ghost').checked;
  const select = $('reference');
  const last = Number(select.value);
  select.replaceChildren();
  for (const { p, label } of entries) {
    const name = label + (whole ? '' : ' · круг ' + (p.selected + 1));
    select.add(new Option(name, p.id, false, p.id === last));
  }
  const reference = entries.find(e => e.p.id === Number(select.value)) || entries[0];
  select.value = reference.p.id;
  $('reference-field').hidden = $('ghost-hint').hidden = !enabled;
  $('ghost-warning').hidden = true;
  $('splits').hidden = !enabled;
  $('results').replaceChildren();
  if (!enabled) return;
  const warnings = new Set();
  for (const entry of entries) {
    const data = ghostData(entry.p, reference.p, whole);
    entry.ghost = data;
    entry.isReference = entry === reference;
    if (data.mismatch) warnings.add(entry.label + ' · На кругах с разным числом границ доступна только дельта на финише круга.');
    if (!data.equalDistance) warnings.add('Число кругов различается. Общий итог заезда не сравнивается.');
    const table = document.createElement('table');
    table.createCaption().textContent = entry.label + (entry.isReference ? ' · Эталон' : '');
    const head = table.createTHead().insertRow();
    for (const label of ['Круг', 'Сектор', 'Время', 'Δ сектора', 'Δ круга', 'Δ от старта']) {
      const th = document.createElement('th');
      th.textContent = label;
      head.append(th);
    }
    const body = table.createTBody();
    for (const point of data.points) {
      const tr = body.insertRow();
      tr.insertCell().textContent = point.lap;
      tr.insertCell().textContent = point.index ? 'S' + point.index : 'Весь круг';
      tr.insertCell().textContent = fmtLap(point.duration);
      for (const d of [point.splitDelta, point.lapDelta, point.delta]) {
        const cell = tr.insertCell();
        cell.textContent = entry.isReference || d == null ? '—' : fmtDelta(d);
        cell.style.color = tone(d);
      }
    }
    $('results').append(table);
  }
  $('ghost-warning').textContent = [...warnings].join(' ');
  $('ghost-warning').hidden = !warnings.size;
}

export async function compare(pilots, title, assets, download, tabsChanged) {
  let done = 0;
  const total = pilots.reduce((n, p) => n + p.segs.length, 0);
  await Promise.all(pilots.map(async p => {
    for (const part of p.segs) {
      await readFrameRate(part);
      progress(95 * ++done / total, 'Проверяем частоту кадров · ' + done + ' из ' + total);
    }
  }));
  let fps, hint;
  const dialog = $('comparison'), canvas = $('mosaic'), ctx = canvas.getContext('2d');
  // Отдельный холст нужен для размытия фона под телеметрией текущего пилота.
  const tile = document.createElement('canvas'), local = tile.getContext('2d');
  const cursor = $('cursor'), run = $('run'), movie = $('movie'), notice = $('notice');
  let entries, grid, count, job, saving = false, playing = false;
  const controls = [...dialog.querySelectorAll('select,input,button')].filter(el => el !== movie);
  const clock = i => {
    cursor.value = i / fps;
    $('elapsed').textContent = fmtClock(i / fps, 2) + ' / ' + fmtClock((count-1) / fps, 2);
  };
  function stop() {
    job?.abort();
    playing = false;
    run.textContent = 'Старт';
  }
  async function* render(first, limit, signal) {
    const { w, h, cols } = grid;
    const list = entries;
    const streams = list.map(({p, range}) => comparisonFrames(p.segs, range.start, range.end,
      Math.min(first, frameCount(range.duration, fps) - 1), limit, fps, signal, !saving && limit - first > 1));
    // Перемотка за финиш короткого видео требует лишь его последнего кадра.
    const frozen = [];
    let origin, lastPaint;
    try {
      for (let i = first; i < limit && !signal.aborted; i++) {
        const frames = await Promise.all(streams.map(async (s, k) => {
          if (frozen[k]) return frozen[k];
          const { value } = await s.next();
          if (i + 1 >= frameCount(list[k].range.duration, fps)) frozen[k] = value;
          return value;
        }));
        if (!saving && limit - first > 1) {
          origin ??= performance.now();
          const delay = origin + (i - first) * 1000 / fps - performance.now();
          // При перегрузке пропускаем только отрисовку просроченных кадров
          // предпросмотра. В MP4 попадает каждый кадр независимо от скорости ПК.
          if (delay < -1000 / fps && i + 1 < limit && performance.now() - lastPaint < 80) continue;
          if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        }
        if (signal.aborted) return;
        ctx.fillStyle = '#09090a';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        frames.forEach((img, k) => {
          const center = list.length === 3 && cols === 2 && k === 2 ? w/2 : 0;
          local.clearRect(0, 0, w, h);
          local.save();
          try {
            paint(local, img, list[k], i / fps, w, h, assets, fps);
          } finally { local.restore(); }
          ctx.drawImage(tile, k % cols * w + center, Math.floor(k / cols) * h);
        });
        lastPaint = performance.now();
        clock(i);
        yield i;
      }
    } finally { await Promise.all(streams.map(s => s.return())); }
  }
  async function preview(play = false) {
    stop();
    job = new AbortController();
    const { signal } = job;
    playing = play;
    if (play) run.textContent = 'Пауза';
    let first = Math.round(cursor.value * fps);
    if (play && first >= count - 1) first = 0;
    notice.textContent = hint;
    try {
      for await (const i of render(first, play ? count : first + 1, signal)) {
        if (signal.aborted) break;
      }
    } catch (e) {
      if (!signal.aborted) notice.textContent = e.message;
    } finally { if (!signal.aborted) stop(); }
  }
  function refresh(reset = true) {
    stop();
    const whole = $('scope').value === 'heat';
    $('positions').replaceChildren();
    entries = pilots.map((p, i) => {
      if (!(p.selected >= 0 && p.selected < p.laps.length)) p.selected = 0;
      const label = title(p);
      const box = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = label;
      const pos = document.createElement('select');
      pos.className = 'input';
      pos.setAttribute('aria-label', 'Окно — ' + label);
      pilots.forEach((_, j) => pos.add(new Option('№ ' + (j+1), j, false, j === i)));
      pos.onchange = () => {
        const j = Number(pos.value);
        [pilots[i], pilots[j]] = [pilots[j], p];
        tabsChanged();
        refresh(false);
      };
      box.append(pos, b);
      if (!whole) {
        const lap = document.createElement('select');
        lap.className = 'input';
        lap.setAttribute('aria-label', 'Круг — ' + label);
        p.laps.forEach((l, j) => lap.add(new Option('Круг ' + (j+1) + ' · ' + fmtLap(l.t), j, false, j === p.selected)));
        lap.onchange = () => { p.selected = Number(lap.value); refresh(); };
        box.append(lap);
      } else box.append(p.laps.length + ' кр. · ' + fmtLap(totalTime(p.laps)));
      $('positions').append(box);
      return { p, range: interval(p, whole), label, info: { name: label, kart: p.kart,
        heatBest: p.heat?.best, maxLap: Math.max(...p.laps.map(l => l.t)) } };
    });
    setupGhost(entries, whole);
    grid = geometry(entries.length, $('layout').value);
    tile.width = grid.w;
    tile.height = grid.h;
    canvas.width = grid.w * grid.cols;
    canvas.height = grid.h * grid.rows;
    const invalid = entries.find(e => !e.range);
    run.disabled = movie.disabled = cursor.disabled = !!invalid;
    if (invalid) {
      $('elapsed').textContent = '';
      notice.textContent = invalid.label + ' — проверьте метки. Отрезок выходит за границы видео.';
      return;
    }
    const rates = entries.flatMap(({ p, range }) => p.segs
      .filter(part => part.offset < range.end && part.offset + part.duration > range.start)
      .map(part => part.measuredFps));
    fps = commonRate(rates);
    const rate = fps.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
    hint = 'Общий старт по меткам. После финиша кадр останавливается. MP4 · ' + rate + ' кадров/с · без звука.';
    count = Math.max(...entries.map(e => frameCount(e.range.duration, fps)));
    cursor.max = (count - 1) / fps;
    if (reset) cursor.value = 0;
    preview();
  }
  run.onclick = () => playing ? stop() : preview(true);
  cursor.oninput = () => preview();
  $('ghost').onchange = $('reference').onchange = () => refresh(false);
  $('scope').onchange = () => refresh();
  $('layout').onchange = () => refresh(false);
  $('names').onchange = $('hud').onchange = () => { if (!run.disabled) preview(); };
  $('back-edit').onclick = () => dialog.close();
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  dialog.onclose = stop;
  dialog.onkeydown = e => {
    if (e.code === 'Space' && e.target === dialog) { e.preventDefault(); run.click(); }
  };
  movie.onclick = async () => {
    if (saving) return job.abort();
    stop();
    const name = 'M-ELVN_' + $('scope').value + '.mp4';
    job = new AbortController();
    const { signal } = job;
    saving = true;
    const fields = [...controls, ...$('positions').querySelectorAll('select')];
    fields.forEach(el => el.disabled = true);
    movie.textContent = 'Отмена';
    const prevent = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', prevent);
    try {
      const target = await pickTarget(name);
      if (!target) return;
      notice.textContent = 'Сохраняю видео…';
      const blob = await saveComparison(target, canvas, render(0, count, signal), fps, signal);
      if (blob) download(blob, name);
      notice.textContent = 'Готово · ' + name;
    } catch (e) { notice.textContent = signal.aborted ? 'Отменено' : e.message; }
    finally {
      window.removeEventListener('beforeunload', prevent);
      saving = false;
      fields.forEach(el => el.disabled = false);
      movie.textContent = 'Скачать MP4';
    }
  };
  dialog.showModal();
  refresh();
}
