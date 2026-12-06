// Загрузка и разбор страницы заезда timing.batyrshin.name.
import { parseLapTime } from './laps.js?v=dev';

export const HEAT_RE = /^https?:\/\/timing\.batyrshin\.name\/tracks\/([a-z0-9_-]+)\/heats\/(\d+)/i;

// Приводит ссылку к виду https://timing.batyrshin.name/tracks/<трасса>/heats/<номер>.
export function normalizeHeatUrl(s) {
  const m = String(s || '').trim().match(HEAT_RE);
  return m ? 'https://timing.batyrshin.name/tracks/' + m[1].toLowerCase() + '/heats/' + m[2] : '';
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad2 = (n) => String(n).padStart(2, '0');
const clean = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

async function withTimeout(promise, ms, ctrl) {
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await promise; } finally { clearTimeout(timer); }
}

// Страницу пробуем взять напрямую (если сайт разрешит), потом через скрипт таблицы команды.
export async function fetchHeat(url, apiUrl) {
  const errors = [];
  try {
    const ctrl = new AbortController();
    const r = await withTimeout(fetch(url, { signal: ctrl.signal, credentials: 'omit' }), 7000, ctrl);
    if (r.ok) {
      const heat = parseHeat(await r.text(), url);
      if (heat.drivers.length) return heat;
    }
    errors.push('direct_' + r.status);
  } catch (e) {
    errors.push('direct');
  }
  if (apiUrl) {
    try {
      const ctrl = new AbortController();
      const r = await withTimeout(fetch(apiUrl + '?timing=' + encodeURIComponent(url), { signal: ctrl.signal }), 30000, ctrl);
      const data = await r.json();
      if (r.ok && data && data.html) return parseHeat(data.html, url);
      errors.push('proxy_' + ((data && data.error) || r.status));
    } catch (e) {
      errors.push('proxy');
    }
  }
  const err = new Error('Не получилось загрузить заезд');
  err.details = errors;
  throw err;
}

// В race-data круги сгруппированы по строкам таблицы. Пустая ячейка означает,
// что у этого пилота на данной строке нет круга.
export function driversFromRaceData(data) {
  if (!Array.isArray(data?.drivers) || !Array.isArray(data.laps)) return [];
  const stat = (name) => data.stats?.find((row) => row.name === name)?.values || [];
  const best = stat('Best');
  const avg = stat('Avg');
  const drivers = data.drivers.map((driver, i) => ({
    name: driver.name, kart: String(driver.kart ?? ''), pos: i + 1,
    best: parseLapTime(best[i]), avg: parseLapTime(avg[i]), laps: [],
  }));
  for (const row of data.laps) {
    row.forEach((cell, i) => {
      const t = parseLapTime(cell?.time);
      if (!drivers[i] || !Number.isFinite(t)) return;
      const p = /^P(\d+)$/i.exec(cell.p);
      drivers[i].laps.push({ t, pos: p ? Number(p[1]) : null, pit: cell.kind === 'pit' });
    });
  }
  return drivers;
}

// Сохранённая страница может содержать только видимые таблицы, без блока JSON.
function driversFromTable(doc) {
  const table = doc.querySelector('table#lap-table, table.heat-result');
  if (!table) return [];
  const modern = table.id === 'lap-table';
  const cells = (row) => row ? Array.from(row.cells).slice(1) : [];
  const rowBy = (table, label) => Array.from(table?.rows || []).find((row) => {
    const th = row.cells[0];
    return clean(th?.querySelector('.stat-label-full') || th) === label;
  });
  const names = cells(modern ? table.tHead?.rows[0] : rowBy(table, 'Driver'));
  const karts = modern ? names.map((th) => th.querySelector('.kart-badge')) : cells(rowBy(table, 'Kart'));
  const stats = modern ? doc.querySelector('#stats-table') : table;
  const stat = (label) => cells(rowBy(stats, label)).map((td) => {
    if (!modern) return parseLapTime(clean(td));
    // После времени в отдельном span может идти разница с лучшим результатом.
    const value = Array.from(td.childNodes).filter((n) => !n.matches?.('.stat-delta')).map((n) => n.textContent).join('');
    return parseLapTime(value);
  });
  const best = stat(modern ? 'Best lap' : 'Best');
  const avg = stat(modern ? 'Average lap' : 'Avg');
  const drivers = names.map((th, i) => ({
    name: clean(modern ? th.querySelector('.driver-title a') : th),
    kart: clean(karts[i]), pos: i + 1, best: best[i], avg: avg[i], laps: [],
  }));
  table.querySelectorAll('tbody tr').forEach((tr) => {
    cells(tr).forEach((td, i) => {
      if (!drivers[i]) return;
      let t;
      if (modern) {
        t = parseLapTime(clean(td.querySelector(':scope > span')));
      } else {
        const own = Array.from(td.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim();
        t = parseLapTime(own.split(/\s+/)[0]);
        if (!Number.isFinite(t)) t = parseLapTime(clean(td).split(/\s+/)[0]);
      }
      if (!Number.isFinite(t)) return;
      const p = clean(td.querySelector('.p, .aux')).match(/\bP(\d+)\b/i);
      const pit = modern ? td.classList.contains('pit') : /pitstop/i.test(td.className + ' ' + td.innerHTML);
      drivers[i].laps.push({ t, pos: p ? Number(p[1]) : null, pit });
    });
  });
  return drivers;
}

export function parseHeat(html, url) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let data;
  let drivers = [];
  const script = doc.querySelector('script.race-data[type="application/json"]');
  if (script) {
    try {
      data = JSON.parse(script.textContent);
      drivers = driversFromRaceData(data);
    } catch { /* Если JSON повреждён, читаем таблицу ниже. */ }
  }
  const og = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
  const dataUrl = data?.track && data.id && 'https://timing.batyrshin.name/tracks/' + data.track + '/heats/' + data.id;
  const src = normalizeHeatUrl(dataUrl) || normalizeHeatUrl(og) || normalizeHeatUrl(url);
  const m = src.match(HEAT_RE);
  const h = { url: src, track: m?.[1] || '', id: m?.[2] || '',
    name: data?.name || clean(doc.querySelector('#race-overview h1')) || clean(doc.querySelector('title')),
    date: '', time: '', drivers: drivers.length ? drivers : driversFromTable(doc) };
  const dateText = data?.startedAt || clean(doc.querySelector('#race-overview .meta, h4 small'));
  const when = String(dateText).match(/(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4}),?\s+(\d{1,2}):(\d{2})/);
  if (when && MON[when[2].toLowerCase()]) {
    h.date = when[3] + '-' + pad2(MON[when[2].toLowerCase()]) + '-' + pad2(when[1]);
    h.time = pad2(when[4]) + ':' + when[5];
  }
  h.drivers.forEach((d) => {
    if (!isFinite(d.best) && d.laps.length) d.best = Math.min.apply(null, d.laps.map((l) => l.t));
  });
  // Лучший круг всего заезда — для подписи «бест заезда».
  h.best = h.drivers.reduce((a, d) => (isFinite(d.best) && (!a || d.best < a.t) ? { t: d.best, name: d.name } : a), null);
  return h;
}
