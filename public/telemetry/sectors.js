// Метки привязаны к кадрам исходного видео. Номер сектора определяется
// порядком пересечений внутри круга. Последняя граница — финиш круга.
export function lapAt(markers, time) {
  const next = markers.findIndex(t => t > time);
  return next > 0 ? next - 1 : -1;
}

export function splitLap(p, lap) {
  const start = p.markers[lap], end = p.markers[lap + 1];
  if (!(end > start) || !p.laps[lap]) return [];
  const cuts = (p.cuts || []).filter(t => t > start && t < end);
  let previous = 0;
  // Тот же масштаб времени, что у таймера обычного режима.
  return [...cuts, end].map((at, i) => {
    const elapsed = i === cuts.length ? p.laps[lap].t : p.laps[lap].t * ((at - start) / (end - start));
    const duration = elapsed - previous;
    previous = elapsed;
    return { at, elapsed, duration, sector: i + 1, finish: i === cuts.length };
  });
}

export function placeCut(p, time, replace = -1) {
  const lap = lapAt(p.markers, time);
  if (lap < 0 || !Number.isFinite(time) || time >= p.meta.duration) return false;
  const gap = 0.5 / (p.meta.fps || 30);
  if (p.markers.some(t => Math.abs(t - time) < gap)) return false;
  if (replace >= 0 && lapAt(p.markers, p.cuts[replace]) !== lap) return false;
  if (p.cuts.some((t, i) => i !== replace && Math.abs(t - time) < gap)) return false;
  if (replace >= 0) p.cuts[replace] = time;
  else p.cuts.push(time);
  p.cuts.sort((a, b) => a - b);
  return true;
}

// Сравниваем одни и те же контрольные точки. Если разметка расходится,
// сравниваем только финиш круга. Отсутствующий круг не равен нулю.
export function ghostData(p, reference, whole) {
  const first = whole ? 0 : p.selected;
  const count = whole ? p.laps.length : 1;
  const points = [];
  let elapsed = 0, refElapsed = 0;
  let mismatch = false;
  for (let offset = 0; offset < count; offset++) {
    const lap = first + offset;
    const refLap = whole ? offset : reference.selected;
    const ours = splitLap(p, lap);
    const theirs = splitLap(reference, refLap);
    const same = ours.length === theirs.length;
    if (!same) mismatch = true;
    for (const part of ours) {
      const ref = same ? theirs[part.sector - 1] : part.finish ? theirs.at(-1) : null;
      const sector = same && ours.length > 1 ? part.sector : null;
      const at = part.at - p.markers[first];
      points.push({
        at, lap: lap + 1, sector, finish: part.finish, duration: part.duration,
        index: ours.length > 1 ? part.sector : null,
        splitDelta: sector ? part.duration - ref.duration : null,
        delta: ref ? elapsed + part.elapsed - refElapsed - ref.elapsed : null,
        lapDelta: part.finish && ref ? part.elapsed - ref.elapsed : null,
      });
    }
    elapsed += p.laps[lap].t;
    if (theirs.length) refElapsed += reference.laps[refLap].t;
  }
  const equalDistance = !whole || p.laps.length === reference.laps.length;
  return { points, mismatch, equalDistance, total: equalDistance ? elapsed - refElapsed : null };
}

// Поиск по времени работает и при перемотке назад, и при экспорте с нуля.
export function passedPoint(points, time) {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].at <= time + 1e-7) lo = mid + 1;
    else hi = mid;
  }
  return points[lo - 1];
}
