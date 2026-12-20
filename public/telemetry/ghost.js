import { fmtDelta, fmtLap } from './laps.js?v=dev';
import { lapAt, splitLap, passedPoint } from './sectors.js?v=dev';

export function miniState(p, time) {
  if (!p.cuts?.length) return null;
  const lap = lapAt(p.markers, time);
  if (lap < 0) return null;
  const parts = splitLap(p, lap);
  if (parts.length < 2) return null;
  const index = parts.findIndex(part => part.at > time);
  const start = index ? parts[index - 1].at : p.markers[lap];
  const progress = (time - start) / (parts[index].at - start);
  return { parts, index, progress, lap };
}

export function position(p) {
  const anchor = p.style.ghost.anchor;
  return /^[tmb][lcr]$/.test(anchor) ? anchor : p.style.anchor?.startsWith('t') ? 'br' : 'tr';
}

// Одинаковая геометрия в редакторе, сетке и MP4. Время видео абсолютное,
// а время контрольных точек Ghost отсчитывается от начала выбранного отрезка.
export function drawComparison(ctx, w, h, p, time, entry, end = false, demo = false) {
  const s = p.style.ghost;
  const mini = s.minis && miniState(p, time);
  const rows = [];
  const tone = d => d == null || Math.abs(d) < 0.0005 ? s.text : d < 0 ? s.faster : s.slower;
  if (demo) {
    rows.push(['ПРИМЕР · Δ', fmtDelta(-0.324), s.faster]);
    if (s.split) rows.push(['Δ сектора', fmtDelta(0.156), s.slower]);
  } else if (entry?.ghost) {
    const { ghost, range, isReference } = entry;
    const point = passedPoint(ghost.points, end ? range.duration : time - range.start);
    if (isReference) {
      rows.push(['GHOST', 'ЭТАЛОН', s.accent]);
      if (point && s.split) rows.push([point.index ? 'К' + point.lap + ' · S' + point.index : 'Круг ' + point.lap, fmtLap(point.duration)]);
    } else {
      const d = point ? point.delta : ghost.total;
      rows.push([!point ? 'Итог' : end && ghost.equalDistance ? 'Финиш' : 'От старта', d == null ? '—' : fmtDelta(d), tone(d)]);
      if (s.split) {
        if (point?.sector) rows.push(['Δ К' + point.lap + ' · S' + point.sector, fmtDelta(point.splitDelta), tone(point.splitDelta)]);
        else if (point?.lapDelta != null) rows.push(['Круг ' + point.lap, fmtDelta(point.lapDelta), tone(point.lapDelta)]);
        else rows.push([point ? 'Нет пары' : 'До отсечки', '—']);
      }
    }
  }
  if (!mini && !rows.length) return;
  const anchor = position(p);
  const scale = Math.min(w / 40, h / 12) * Math.max(60, Math.min(145, s.size)) / 100;
  const times = mini && s.times && mini.parts.length <= 5;
  const width = 16, height = rows.length * 1.42 + (mini ? 2.05 : 0) + (times ? 1.2 : 0) + 0.56;
  const dx = w * s.marginX / 100, dy = h * s.marginY / 100;
  const x = anchor[1] === 'c' ? (w - width*scale)/2 : anchor[1] === 'l' ? dx : w - dx - width*scale;
  const y = anchor[0] === 'm' ? (h - height*scale)/2 : anchor[0] === 't' ? dy : h - dy - height*scale;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.roundRect(0, 0, width, height, Math.max(0, s.radius / 48));
  ctx.clip();
  ctx.globalAlpha = s.panelAlpha / 100;
  ctx.fillStyle = s.panel;
  ctx.fillRect(0, 0, width, height);
  ctx.globalAlpha = 1;
  ctx.fillStyle = s.accent;
  ctx.fillRect(0, 0, 0.14, height);
  ctx.textBaseline = 'middle';
  function line(key, value, color, i) {
    const cy = 1 + i * 1.42;
    ctx.textAlign = 'left';
    ctx.font = '600 0.9px "' + s.font + '", sans-serif';
    ctx.fillStyle = s.text;
    ctx.fillText(key, 0.62, cy, 7.4);
    ctx.textAlign = 'right';
    ctx.font = '700 1.08px "' + s.font + '", sans-serif';
    ctx.fillStyle = color || s.text;
    ctx.fillText(value, width - 0.55, cy, 7.15);
  }
  rows.forEach(([key, value, color], i) => line(key, value, color, i));
  if (mini) {
    const { parts, index, progress, lap } = mini;
    line('К' + (lap+1) + ' · S' + (index+1) + '/' + parts.length, fmtLap(parts[index].duration), s.accent, rows.length);
    const step = (width - 1.2) / parts.length;
    const bar = step - Math.min(0.1, step * 0.15);
    const top = height - 0.7 - (times ? 1.2 : 0);
    parts.forEach((part, i) => {
      const left = 0.62 + step * i;
      if (times) {
        ctx.globalAlpha = 1;
        ctx.textAlign = 'center';
        ctx.fillStyle = i === index ? s.accent : s.text;
        ctx.font = '600 0.77px "' + s.font + '", sans-serif';
        ctx.fillText(fmtLap(part.duration), left + bar/2, top + 1, bar - 0.12);
      }
      ctx.fillStyle = s.text;
      ctx.globalAlpha = i < index ? 0.85 : 0.26;
      ctx.fillRect(left, top, bar, 0.3);
      if (i === index) {
        ctx.globalAlpha = 0.52;
        ctx.fillStyle = s.accent;
        ctx.fillRect(left, top - 0.06, bar, 0.42);
        ctx.globalAlpha = 1;
        ctx.fillRect(left, top - 0.06, bar * progress, 0.42);
      }
    });
  }
  ctx.restore();
}
