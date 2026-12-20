// Локальный файл не загружается на сервер. Доли относятся к подготовке
// просмотра. Для сетевых этапов доступен точный счётчик полученных байтов.
export function remaining(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'Оцениваем время…';
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return 'Осталось ≈ ' + seconds + ' с';
  return 'Осталось ≈ ' + Math.floor(seconds / 60) + ' мин ' + seconds % 60 + ' с';
}

export function transferTime(bytes, total, elapsed) {
  if (!(bytes > 0 && total >= bytes && elapsed > 0)) return null;
  return elapsed * (total - bytes) / bytes;
}

let active = null;
const node = id => document.getElementById(id);

export function beginLoading(name, label = 'Читаем данные видео') {
  if (active) endLoading();
  active = { start: performance.now(), percent: 0 };
  node('busy').hidden = false;
  node('loading-file').textContent = name;
  node('loading-file').title = name;
  progress(0, label);
  active.timer = setInterval(updateTime, 500);
}

function updateTime() {
  if (!active) return;
  const now = performance.now();
  const elapsed = now - active.start;
  const left = active.finish - now;
  node('loading-time').textContent = left > 0 ? remaining(left)
    : elapsed < 1500 ? 'Оцениваем время…' : 'Уточняем время · прошло ' + Math.floor(elapsed / 1000) + ' с';
}

export function progress(percent, label, eta) {
  if (!active) return;
  const now = performance.now();
  const p = Math.max(active.percent, Math.min(99, Math.floor(percent)));
  if (eta != null) active.finish = now + eta;
  else if (p > active.percent && p > 0) {
    active.finish = now + Math.max(1000, (now - active.start) * (100 - p) / p);
  }
  active.percent = p;
  node('loading-stage').textContent = label;
  node('loading-bar').value = p;
  node('loading-percent').textContent = p + '%';
  updateTime();
}

export function endLoading() {
  if (!active) return;
  clearInterval(active.timer);
  active = null;
  node('busy').hidden = true;
}
