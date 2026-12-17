'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { FitDecoder } = require('./decoder');

/**
 * Parse a .fit file from disk into the viewer data model.
 * Returns { session, laps, records, totals }. Throws on unreadable/invalid files.
 */
function parseFitFile(fsPath) {
  const buf = fs.readFileSync(fsPath);
  // FitDecoder expects an ArrayBuffer-backed view; Node Buffer works directly as Uint8Array.
  return new FitDecoder(new Uint8Array(buf)).parse();
}

/** Classify a .fit file path the same way the HTML app does. */
function classifyFile(fsPath) {
  const parts = fsPath.toLowerCase().split(path.sep);
  const hintsActivity = ['activity', 'activities'];
  const hintsMonitor = ['monitor'];
  for (const p of parts.slice(0, -1)) {
    if (hintsActivity.includes(p)) return 'activity';
    if (hintsMonitor.includes(p)) return 'monitor';
  }
  const topLevel = parts.length > 2 ? parts[parts.length - 2].toLowerCase() : '';
  const configDirs = ['settings', 'schedule', 'totals', 'records', 'location', 'goals',
    'courses', 'workouts', 'apps', 'adjustments', 'evntlogs', 'remotesw', 'sports',
    'mltsport', 'tempfit', 'text', 'wifi'];
  if (configDirs.includes(topLevel)) return topLevel;
  return 'activity';
}

/** Human-readable label for a classification bucket. */
function classifyLabel(kind) {
  if (kind === 'activity') return 'Activity';
  if (kind === 'monitor') return 'Monitor';
  return kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'Other';
}

/** Summarise a parsed file for the library table: message counts and best-effort session stats. */
function summarizeFile(act, fsPath, kind) {
  const s = act.session || {};
  return {
    name: path.basename(fsPath),
    dir: path.dirname(fsPath),
    kind,
    startTime: s.startTime ?? null,
    timerTime: s.timerTime ?? null,
    distance: s.distance ?? null,
    avgHr: s.avgHr ?? null,
    maxHr: s.maxHr ?? null,
    ascent: s.ascent ?? null,
    calories: s.calories ?? null,
    records: act.records ? act.records.length : 0,
    laps: act.laps ? act.laps.length : 0,
    messages: act.messageCount || (act.messages ? act.messages.length : 0),
    truncated: !!act.truncated,
  };
}

/** Recursively find .fit files under a folder. */
function scanForFitFiles(rootDir) {
  const found = [];
  const skip = new Set(['system volume information', '.git', 'node_modules', '$recycle.bin']);
  function walk(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skip.has(e.name.toLowerCase())) continue;
        walk(full);
      } else if (/\.fit$/i.test(e.name)) {
        found.push(full);
      }
    }
  }
  walk(rootDir);
  return found;
}

/* ---------- formatting helpers (mirrored into the webview scripts too) ---------- */
function fmtDuration(sec) {
  if (sec == null || !isFinite(sec)) return '–';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function fmtDistance(m) { return m == null ? '–' : (m / 1000).toFixed(2); }
function fmtDate(tsSec) {
  if (!tsSec) return '–';
  return new Date(tsSec * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
function fmtDateTime(tsSec) {
  if (!tsSec) return '–';
  return new Date(tsSec * 1000).toLocaleString();
}

/* ---------- HTML shells ---------- */
const CSS = `
:root { color-scheme: dark; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background:#0f1117; color:#e7eaf0; font-family:"Segoe UI",system-ui,sans-serif; font-size:14px; line-height:1.5; min-height:100vh; }
header { display:flex; align-items:center; gap:16px; padding:14px 24px; background:#161a23; border-bottom:1px solid #2a3140; position:sticky; top:0; z-index:50; }
header h1 { font-size:18px; font-weight:600; letter-spacing:.5px; }
header h1 .accent { color:#60a5fa; }
header .spacer { flex:1; }
main { padding:24px; max-width:1400px; margin:0 auto; display:flex; flex-direction:column; gap:24px; }
.panel { background:#171b25; border:1px solid #2a3140; border-radius:10px; box-shadow:0 2px 8px rgba(0,0,0,.35); }
.panel h2 { font-size:13px; text-transform:uppercase; letter-spacing:1px; color:#9aa4b5; padding:12px 16px; border-bottom:1px solid #2a3140; }
.chart-title { font-size:13px; color:#9aa4b5; padding:12px 16px 4px; text-transform:uppercase; letter-spacing:1px; }
canvas { display:block; width:100%; border-radius:0 0 10px 10px; }
table { width:100%; border-collapse:collapse; font-size:13px; }
th,td { padding:8px 12px; text-align:right; white-space:nowrap; }
th:first-child, td:first-child { text-align:left; }
thead th { color:#9aa4b5; font-weight:600; border-bottom:1px solid #2a3140; background:#171b25; cursor:pointer; user-select:none; }
tbody tr { border-bottom:1px solid rgba(42,49,64,.5); }
tbody tr:hover { background:rgba(59,130,246,.15); }
td.num { font-family:"Cascadia Code",Consolas,monospace; }
.badge { display:inline-block; padding:1px 8px; border-radius:999px; font-size:11px; background:#1e2430; color:#9aa4b5; border:1px solid #2a3140; }
.detail-header { display:flex; align-items:baseline; gap:16px; flex-wrap:wrap; padding:16px 16px 0; }
.detail-header h2 { font-size:20px; border:none; padding:0; text-transform:none; letter-spacing:0; color:#e7eaf0; }
.detail-header .meta { color:#9aa4b5; font-family:"Cascadia Code",Consolas,monospace; font-size:13px; }
.stat-strip { display:grid; grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); gap:12px; padding:14px 16px 16px; }
.stat { background:#161a23; border:1px solid #2a3140; border-radius:10px; padding:12px 14px; }
.stat .label { font-size:11px; text-transform:uppercase; letter-spacing:.8px; color:#6b7688; }
.stat .value { font-size:20px; font-weight:600; font-family:"Cascadia Code",Consolas,monospace; margin-top:2px; }
.grid-2 { display:grid; grid-template-columns:1fr 1fr; gap:24px; }
@media (max-width:900px){ .grid-2 { grid-template-columns:1fr; } }
.hint { color:#6b7688; font-size:12px; padding:4px 16px 12px; }
footer { text-align:center; color:#6b7688; font-size:12px; padding:24px; }
.toolbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:10px 16px; border-bottom:1px solid #2a3140; }
.toolbar input[type=search] { background:#0f1117; color:#e7eaf0; border:1px solid #2a3140; border-radius:8px; padding:6px 10px; font-size:13px; min-width:220px; outline:none; }
.toolbar input[type=search]:focus { border-color:#3b82f6; }
.btn { background:#1e2430; color:#e7eaf0; border:1px solid #2a3140; border-radius:8px; padding:6px 12px; font-size:12px; cursor:pointer; white-space:nowrap; }
.btn:hover { background:#263042; border-color:#3b82f6; }
.count { color:#9aa4b5; font-size:12px; margin-left:auto; font-family:"Cascadia Code",Consolas,monospace; }
.table-wrap { max-height:70vh; overflow:auto; }
.table-wrap thead th { position:sticky; top:0; z-index:1; }
.ctx-menu { position:fixed; z-index:100; background:#1e2430; border:1px solid #2a3140; border-radius:8px; box-shadow:0 6px 20px rgba(0,0,0,.5); padding:4px; display:flex; flex-direction:column; min-width:220px; }
.ctx-menu button { background:none; border:none; color:#e7eaf0; text-align:left; padding:8px 12px; font-size:13px; border-radius:6px; cursor:pointer; white-space:nowrap; }
.ctx-menu button:hover { background:rgba(59,130,246,.25); }
.ctx-menu .sep { height:1px; background:#2a3140; margin:4px 6px; }
`;

function renderViewerShell({ title, body, script }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(title)}</title>
<style>${CSS}</style>
</head>
<body>
<header><h1>FIT<span class="accent">Vis</span></h1></header>
<main>
${body}
</main>
<footer>FitVis · parsed locally by the FitVis VS Code extension</footer>
<script>
'use strict';
${script}
<\/script>
</body>
</html>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- detail body ---------- */
function detailBodyHtml(act, s, title, meta) {
  const movingSpeed = s.timerTime && s.distance ? (s.distance / 1000) / (s.timerTime / 3600) : null;
  const stats = [
    ['Duration', fmtDuration(s.timerTime)],
    ['Distance', fmtDistance(s.distance) + ' km'],
    ['Avg speed', movingSpeed ? (movingSpeed * 3.6).toFixed(1) + ' km/h' : '–'],
    ['Max speed', s.maxSpeed ? (s.maxSpeed * 3.6).toFixed(1) + ' km/h' : '–'],
    ['Ascent', (s.ascent ?? '–') + ' m'],
    ['Avg HR', s.avgHr ?? '–'],
    ['Max HR', s.maxHr ?? '–'],
    ['Calories', s.calories ?? '–'],
  ];
  const statHtml = stats.map(([label, value]) =>
    `<div class="stat"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`).join('');

  return `
<div class="panel">
  <div class="detail-header"><h2>${escapeHtml(title)}</h2><span class="meta">${escapeHtml(meta)}</span></div>
  <div id="detail-stats" class="stat-strip">${statHtml}</div>
</div>

<div class="panel">
  <div class="chart-title">Route (GPS track, coloured by altitude)</div>
  <canvas id="map-chart" height="360"></canvas>
  <div class="hint">Drawn offline from the recorded GPS points – no map tiles, no network.</div>
</div>

<div class="panel">
  <div class="chart-title">Altitude &amp; speed over distance</div>
  <canvas id="alt-chart" height="260"></canvas>
</div>

<div class="grid-2">
  <div class="panel"><div class="chart-title">Heart rate (coloured by zone)</div><canvas id="hr-chart" height="220"></canvas></div>
  <div class="panel"><div class="chart-title">Cadence &amp; power</div><canvas id="cad-power-chart" height="220"></canvas></div>
</div>

<div class="grid-2">
  <div class="panel">
    <div class="chart-title">Laps</div>
    <table id="lap-table"><thead><tr><th>#</th><th>Time</th><th>Distance</th><th>Avg HR</th><th>Max HR</th><th>Ascent</th></tr></thead>
    <tbody id="lap-tbody"></tbody></table>
  </div>
  <div class="panel"><div class="chart-title">This activity – time in HR zones</div><canvas id="detail-zones-chart" height="200"></canvas></div>
</div>`;
}

/* ---------- library body (all .fit files, not just activities) ---------- */
function libraryBodyHtml(files) {
  return `
<div class="panel">
  <h2>All FIT files (${files.length})</h2>
  <div class="toolbar">
    <input id="filter" type="search" placeholder="Filter by name, folder or kind…" title="Matches file names and paths as substrings">
    <span id="row-count" class="count"></span>
  </div>
  <div class="table-wrap"><table id="activity-table"><thead><tr>
    <th data-sort="date">Date ▾</th><th data-sort="kind">Kind</th><th data-sort="name">File</th>
    <th data-sort="duration">Duration</th><th data-sort="distance">Distance</th>
    <th data-sort="avgHr">Avg HR</th><th data-sort="maxHr">Max HR</th>
    <th data-sort="ascent">Ascent</th><th data-sort="calories">kcal</th>
    <th data-sort="messages">Messages</th>
  </tr></thead><tbody id="activity-tbody"></tbody></table></div>
  <div class="hint">Click a header to sort · click a row for details.</div>
</div>
<div class="grid-2">
  <div class="panel"><div class="chart-title">Weekly distance (km) – last 16 weeks</div><canvas id="weekly-chart" height="220"></canvas></div>
  <div class="panel"><div class="chart-title">Time in HR zones – all activities</div><canvas id="zones-chart" height="220"></canvas></div>
</div>`;
}

/* Runs inside the webview: renders the all-files library table with sorting + filtering. */
const LIBRARY_JS = `
let FILES = [];   // { name, dir, kind, startTime, timerTime, distance, avgHr, maxHr, ascent, calories, records, laps, messages, truncated }
let sortCol = 'date', sortDir = -1;

function fileMatchesFilter(f, q) {
  if (!q) return true;
  const hay = (f.name + ' ' + f.dir + ' ' + f.kind).toLowerCase();
  return hay.includes(q.toLowerCase());
}

function renderFiles() {
  const q = (document.getElementById('filter').value || '').trim();
  let rows = FILES.filter(f => fileMatchesFilter(f, q));
  rows.sort((a, b) => {
    let av, bv;
    switch (sortCol) {
      case 'date': av = a.startTime || 0; bv = b.startTime || 0; break;
      case 'kind': return sortDir * String(a.kind).localeCompare(String(b.kind));
      case 'name': return sortDir * String(a.name).localeCompare(String(b.name));
      case 'duration': av = a.timerTime || 0; bv = b.timerTime || 0; break;
      case 'distance': av = a.distance || 0; bv = b.distance || 0; break;
      case 'avgHr': av = a.avgHr || 0; bv = b.avgHr || 0; break;
      case 'maxHr': av = a.maxHr || 0; bv = b.maxHr || 0; break;
      case 'ascent': av = a.ascent || 0; bv = b.ascent || 0; break;
      case 'calories': av = a.calories || 0; bv = b.calories || 0; break;
      case 'messages': av = a.messages || 0; bv = b.messages || 0; break;
      default: return 0;
    }
    if (av === bv) return String(a.name).localeCompare(String(b.name));
    return sortDir * (av - bv);
  });
  const tbody = document.getElementById('activity-tbody');
  const frag = document.createDocumentFragment();
  for (const f of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>' + fmtDate(f.startTime) + '</td>' +
      '<td><span class="badge">' + escapeHtmlCell(f.kind) + '</span></td>' +
      '<td title="' + escapeHtmlAttr(f.dir) + '">' + escapeHtmlCell(f.name) + (f.truncated ? ' ⚠' : '') + '</td>' +
      '<td class="num">' + fmtDuration(f.timerTime) + '</td>' +
      '<td class="num">' + fmtDistance(f.distance) + ' km</td>' +
      '<td class="num">' + (f.avgHr ?? '–') + '</td>' +
      '<td class="num">' + (f.maxHr ?? '–') + '</td>' +
      '<td class="num">' + (f.ascent ?? '–') + ' m</td>' +
      '<td class="num">' + (f.calories ?? '–') + '</td>' +
      '<td class="num">' + f.messages + '</td>';
    frag.appendChild(tr);
  }
  tbody.replaceChildren(frag);
  document.getElementById('row-count').textContent = rows.length === FILES.length ? FILES.length + ' files' : rows.length + ' / ' + FILES.length + ' files';
}

function escapeHtmlCell(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function escapeHtmlAttr(s) { return escapeHtmlCell(s); }

function initLibrary(files) {
  FILES = files;
  renderFiles();
  document.getElementById('filter').addEventListener('input', renderFiles);
  for (const th of document.querySelectorAll('#activity-table thead th')) {
    th.addEventListener('click', () => {
      const col = th.dataset.sort;
      if (sortCol === col) sortDir = -sortDir; else { sortCol = col; sortDir = 1; }
      renderFiles();
    });
  }
}
`;

/* ---------- data table body (all records, common format) ---------- */
const DATA_COLUMNS = [
  ['time', 'Time'], ['distance', 'Distance (km)'], ['speed', 'Speed (km/h)'],
  ['hr', 'HR'], ['cadence', 'Cadence'], ['power', 'Power (W)'],
  ['altitude', 'Altitude (m)'], ['lat', 'Lat'], ['lon', 'Lon'], ['temp', 'Temp (°C)'],
];

/* Runs inside the webview: flattens records into a common row format, renders the table,
   and wires up sorting, filtering, right-click actions and exports. */
const DATA_TABLE_JS = `
const DATA_COLUMNS = ${safeJson(DATA_COLUMNS)};
let ROWS = [];        // { time, distanceKm, speedKmh, hr, cadence, power, altitudeM, lat, lon, temp }
let sortCol = null, sortDir = 1;

function fmtCell(key, v) {
  if (v == null || !isFinite(v)) return '';
  switch (key) {
    case 'time': return fmtDuration(v);
    case 'distance': return (v / 1000).toFixed(3);
    case 'speed': return (v * 3.6).toFixed(1);
    case 'altitude': return v.toFixed(1);
    case 'lat': case 'lon': return v.toFixed(6);
    default: return String(v);
  }
}

function buildRows(act) {
  const t0 = act.session && act.session.startTime;
  ROWS = (act.records || []).map(r => ({
    time: r.timestamp != null && t0 != null ? Math.max(0, r.timestamp - t0) : null,
    distanceKm: r.distance != null ? r.distance / 1000 : null,
    speedKmh: r.speed != null ? r.speed * 3.6 : null,
    hr: r.hr != null && r.hr > 0 ? r.hr : null,
    cadence: r.cadence || null,
    power: r.power != null ? r.power : null,
    altitudeM: r.altitude != null ? r.altitude : null,
    lat: r.lat != null ? r.lat : null,
    lon: r.lon != null ? r.lon : null,
    temp: r.temp != null ? r.temp : null,
  }));
}

function rowMatchesFilter(row, q) {
  if (!q) return true;
  const num = parseFloat(q.replace(',', '.'));
  for (const [key] of DATA_COLUMNS) {
    const v = row[key];
    if (v == null) continue;
    if (isFinite(num)) { if (String(v).includes(q)) return true; }
    else if (String(v).toLowerCase().includes(q.toLowerCase())) return true;
  }
  return false;
}

function renderRows() {
  const q = (document.getElementById('filter').value || '').trim();
  let rows = ROWS.filter(r => rowMatchesFilter(r, q));
  if (sortCol) {
    rows = rows.slice().sort((a, b) => {
      const av = a[sortCol], bv = b[sortCol];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return (av < bv ? -1 : av > bv ? 1 : 0) * sortDir;
    });
  }
  const tbody = document.getElementById('data-tbody');
  const frag = document.createDocumentFragment();
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = DATA_COLUMNS.map(([key]) => '<td class="num" data-col="' + key + '">' + fmtCell(key, r[key]) + '</td>').join('');
    frag.appendChild(tr);
  }
  tbody.replaceChildren(frag);
  const total = ROWS.length;
  document.getElementById('row-count').textContent = rows.length === total ? total + ' rows' : rows.length + ' / ' + total + ' rows';
}

function exportRows(ext) {
  const q = (document.getElementById('filter').value || '').trim();
  let rows = ROWS.filter(r => rowMatchesFilter(r, q));
  if (sortCol) {
    rows = rows.slice().sort((a, b) => {
      const av = a[sortCol], bv = b[sortCol];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return (av < bv ? -1 : av > bv ? 1 : 0) * sortDir;
    });
  }
  const header = DATA_COLUMNS.map(c => c[1]).join(ext === 'tsv' ? '\\t' : ',');
  const lines = rows.map(r => DATA_COLUMNS.map(([key]) => {
    const v = r[key];
    if (v == null) return '';
    if (ext === 'json') return JSON.stringify(v);
    const s = String(v);
    return /[",\\t]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(ext === 'tsv' ? '\\t' : ','));
  return header + '\\n' + lines.join('\\n');
}

function downloadText(text, filename, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
  const ta = document.createElement('textarea');
  ta.value = text; document.body.appendChild(ta); ta.select();
  document.execCommand('copy'); ta.remove();
  return Promise.resolve();
}

function showContextMenu(x, y, items) {
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  for (const it of items) {
    if (it === '-') { const sep = document.createElement('div'); sep.className = 'sep'; menu.appendChild(sep); continue; }
    const b = document.createElement('button');
    b.textContent = it.label;
    b.onclick = () => { menu.remove(); it.run(); };
    menu.appendChild(b);
  }
  menu.style.left = Math.min(x, window.innerWidth - 240) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - items.length * 36 - 16) + 'px';
  document.body.appendChild(menu);
  const close = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('mousedown', close, true); } };
  setTimeout(() => document.addEventListener('mousedown', close, true), 0);
}

function cellMenu(e, td) {
  e.preventDefault();
  const col = td.dataset.col;
  const label = DATA_COLUMNS.find(c => c[0] === col)[1];
  const value = td.textContent;
  const items = [
    { label: 'Copy cell', run: () => copyText(value) },
    { label: 'Copy column (' + label + ')', run: () => copyText(exportRows('tsv').split('\\n').slice(1).map(l => l.split('\\t')[DATA_COLUMNS.findIndex(c => c[0] === col)].join('\\t')).join('\\n')) },
    '-',
    { label: 'Export all rows – CSV', run: () => exportViaCommand('csv') },
    { label: 'Export all rows – JSON', run: () => exportViaCommand('json') },
    { label: 'Copy all rows (TSV)', run: () => copyText(exportRows('tsv')) },
  ];
  showContextMenu(e.clientX, e.clientY, items);
}

function initDataTable(act) {
  buildRows(act);
  renderRows();
  document.getElementById('filter').addEventListener('input', renderRows);
  for (const th of document.querySelectorAll('#data-table thead th')) {
    th.addEventListener('click', () => {
      const col = th.dataset.col;
      if (sortCol === col) sortDir = -sortDir; else { sortCol = col; sortDir = 1; }
      renderRows();
    });
    th.addEventListener('contextmenu', e => cellMenu(e, th));
  }
  document.getElementById('data-tbody').addEventListener('contextmenu', e => {
    const td = e.target.closest('td');
    if (td) cellMenu(e, td);
  });
  for (const btn of document.querySelectorAll('.toolbar [data-export]')) {
    btn.addEventListener('click', () => {
      const ext = btn.dataset.export;
      if (ext === 'tsv') copyText(exportRows('tsv'));
      else exportViaCommand(ext);
    });
  }
}

/* Webviews block programmatic downloads, so exports go through the extension host. */
function exportViaCommand(ext) {
  const vscode = acquireVsCodeApi();
  vscode.postMessage({ command: 'exportData', ext, text: exportRows(ext) });
}
`;

function dataBodyHtml(act, fsPath) {
  const s = act.session || {};
  const headCells = DATA_COLUMNS.map(([key, label]) => `<th data-col="${key}">${escapeHtml(label)}</th>`).join('');
  return `
<div class="panel">
  <div class="detail-header"><h2>${escapeHtml(path.basename(fsPath))}</h2><span class="meta">${escapeHtml(fmtDateTime(s.startTime))}${act.truncated ? ' · ⚠ file truncated / partially unreadable' : ''}</span></div>
  <div class="toolbar">
    <input id="filter" type="search" placeholder="Filter rows (e.g. &gt;150, run, 42.)…" title="Filters every column: numbers compare numerically, text matches substrings">
    <button class="btn" data-export="csv">Export CSV</button>
    <button class="btn" data-export="json">Export JSON</button>
    <button class="btn" data-export="tsv">Copy TSV</button>
    <span id="row-count" class="count"></span>
  </div>
  <div class="table-wrap"><table id="data-table"><thead><tr>${headCells}</tr></thead><tbody id="data-tbody"></tbody></table></div>
  <div class="hint">Click a header to sort · right-click any cell for copy / export options.</div>
</div>`;
}

/* ---------- scripts (run inside the webview) ---------- */
function safeJson(v) {
  return JSON.stringify(v);
}

/* Shared charting code injected into both webviews. Kept as a string so it runs client-side. */
const CHART_LIB_JS = `
const HR_ZONE_COLORS = ['#3b82f6','#22c55e','#eab308','#f97316','#ef4444'];

function setupCanvas(canvas, cssHeight) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = rect.width || (canvas.parentElement ? canvas.parentElement.clientWidth - 2 : 800);
  const h = cssHeight || canvas.height;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}
function drawAxes(ctx, w, h, pad) {
  ctx.strokeStyle = '#2a3140'; ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.left, pad.top);
  ctx.lineTo(pad.left, h - pad.bottom);
  ctx.lineTo(w - pad.right, h - pad.bottom);
  ctx.stroke();
}
function fmtNum(v) { return Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1); }
function niceStep(raw) {
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * pow;
}
function fmtDuration(sec) {
  if (sec == null || !isFinite(sec)) return '–';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? h + ':' + String(m).padStart(2,'0') + ':' + String(s).padStart(2,'0') : m + ':' + String(s).padStart(2,'0');
}
function fmtDistance(m) { return m == null ? '–' : (m / 1000).toFixed(2); }
function fmtDate(tsSec) { if (!tsSec) return '–'; return new Date(tsSec * 1000).toLocaleDateString(undefined, { year:'numeric', month:'short', day:'numeric' }); }

function altitudeColor(t) {
  const r = Math.round(255 * Math.min(1, t * 2));
  const g = Math.round(200 * Math.min(1, (1 - t) * 2 + 0.3));
  return 'rgb(' + r + ',' + g + ',60)';
}

function hrZoneIndex(hr, act) {
  const vals = (act.records || []).map(r => r.hr).filter(v => v != null && v > 0);
  if (!vals.length) return 0;
  const lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi === lo) return 2;
  return Math.min(4, Math.floor((hr - lo) / ((hi - lo) / 5)));
}

function drawMap(act) {
  const canvas = document.getElementById('map-chart');
  const { ctx, w, h } = setupCanvas(canvas, 360);
  ctx.clearRect(0, 0, w, h);
  const pts = (act.records || []).filter(r => r.lat != null && r.lon != null);
  if (!pts.length) {
    ctx.fillStyle = '#6b7688'; ctx.font = '14px Segoe UI'; ctx.textAlign = 'center';
    ctx.fillText('No GPS positions in this file.', w / 2, h / 2);
    return;
  }
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const p of pts) { if (p.lat < minLat) minLat = p.lat; if (p.lat > maxLat) maxLat = p.lat; if (p.lon < minLon) minLon = p.lon; if (p.lon > maxLon) maxLon = p.lon; }
  const latSpan = Math.max(maxLat - minLat, 1e-6), lonSpan = Math.max(maxLon - minLon, 1e-6);
  const scale = Math.min((w - 40) / lonSpan, (h - 40) / latSpan);
  const ox = (w - lonSpan * scale) / 2, oy = (h - latSpan * scale) / 2;
  ctx.lineWidth = 2.5; ctx.lineJoin = 'round';
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i-1], b = pts[i];
    const alt = b.altitude ?? b.enhancedAltitude ?? 0;
    const alts = pts.map(p => p.altitude ?? p.enhancedAltitude).filter(a2 => a2 != null);
    const minAlt = Math.min(...alts), maxAlt = Math.max(...alts);
    const t = maxAlt > minAlt ? (alt - minAlt) / (maxAlt - minAlt) : 0.5;
    ctx.strokeStyle = altitudeColor(t);
    ctx.beginPath();
    ctx.moveTo(ox + (a.lon - minLon) * scale, oy + (maxLat - a.lat) * scale);
    ctx.lineTo(ox + (b.lon - minLon) * scale, oy + (maxLat - b.lat) * scale);
    ctx.stroke();
  }
}

function drawSeriesChart(canvasId, act, seriesDefs, cssHeight) {
  const canvas = document.getElementById(canvasId);
  const { ctx, w, h } = setupCanvas(canvas, cssHeight);
  ctx.clearRect(0, 0, w, h);
  const pad = { left: 48, right: 16, top: 12, bottom: 24 };
  const recs = act.records || [];
  if (!recs.length) return;
  const maxDist = Math.max(...recs.map(r => r.distance || 0), 1);
  drawAxes(ctx, w, h, pad);
  for (const s of seriesDefs) {
    const vals = recs.map(r => ({ x: r.distance || 0, y: s.get(r) })).filter(p => p.y != null && isFinite(p.y));
    if (!vals.length) continue;
    let minY = Infinity, maxY = -Infinity;
    for (const p of vals) { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    if (s.yMin != null) minY = s.yMin;
    if (s.yMax != null) maxY = s.yMax;
    if (maxY === minY) maxY = minY + 1;
    ctx.strokeStyle = s.color; ctx.lineWidth = s.width || 1.5;
    ctx.beginPath();
    vals.forEach((p, i) => {
      const x = pad.left + (p.x / maxDist) * (w - pad.left - pad.right);
      const y = h - pad.bottom - ((p.y - minY) / (maxY - minY)) * (h - pad.top - pad.bottom);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    if (s.label && seriesDefs.indexOf(s) === 0) {
      ctx.fillStyle = '#6b7688'; ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'right';
      ctx.fillText(fmtNum(maxY), pad.left - 6, pad.top + 8);
      ctx.fillText(fmtNum(minY), pad.left - 6, h - pad.bottom);
    }
  }
  ctx.fillStyle = '#6b7688'; ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'center';
  const stepKm = niceStep(maxDist / 1000 / 6);
  for (let km = 0; km <= maxDist / 1000; km += stepKm) {
    const x = pad.left + ((km * 1000) / maxDist) * (w - pad.left - pad.right);
    ctx.fillText(km.toFixed(stepKm < 1 ? 1 : 0), x, h - 8);
  }
}

function drawHrChart(act) {
  const canvas = document.getElementById('hr-chart');
  const { ctx, w, h } = setupCanvas(canvas, 220);
  ctx.clearRect(0, 0, w, h);
  const pad = { left: 48, right: 16, top: 12, bottom: 24 };
  drawAxes(ctx, w, h, pad);
  const recs = act.records || [];
  const hrVals = recs.map(r => r.hr).filter(v => v != null && v > 0);
  if (!hrVals.length) return;
  const maxDist = Math.max(...recs.map(r => r.distance || 0), 1);
  const minHr = Math.min(...hrVals), maxHr = Math.max(...hrVals);
  const lo = Math.max(0, minHr - 10), hi = maxHr + 10;
  ctx.globalAlpha = 0.08;
  for (let z = 0; z < 5; z++) {
    const y0 = h - pad.bottom - ((hi - (lo + (z+1)*(hi-lo)/5)) / (hi - lo)) * (h - pad.top - pad.bottom);
    ctx.fillStyle = HR_ZONE_COLORS[z];
    ctx.fillRect(pad.left, y0, w - pad.left - pad.right, (h - pad.top - pad.bottom) / 5);
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.5;
  let prevX = null, prevY = null;
  for (const r of recs) {
    if (r.hr == null || r.hr <= 0) continue;
    const x = pad.left + ((r.distance || 0) / maxDist) * (w - pad.left - pad.right);
    const y = h - pad.bottom - ((r.hr - lo) / (hi - lo)) * (h - pad.top - pad.bottom);
    if (prevX != null) { ctx.strokeStyle = HR_ZONE_COLORS[hrZoneIndex(r.hr, act)]; ctx.beginPath(); ctx.moveTo(prevX, prevY); ctx.lineTo(x, y); ctx.stroke(); }
    prevX = x; prevY = y;
  }
  ctx.fillStyle = '#6b7688'; ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'right';
  ctx.fillText(String(hi), pad.left - 6, pad.top + 8);
  ctx.fillText(String(lo), pad.left - 6, h - pad.bottom);
}

function drawZoneBars(ctx, w, h, fractions) {
  const pad = { left: 48, right: 16, top: 12, bottom: 24 };
  const maxF = Math.max(...fractions, 0.0001);
  const barW = (w - pad.left - pad.right) / 5;
  for (let z = 0; z < 5; z++) {
    const bh = (fractions[z] / maxF) * (h - pad.top - pad.bottom) * 0.85;
    ctx.fillStyle = HR_ZONE_COLORS[z]; ctx.globalAlpha = 0.85;
    ctx.fillRect(pad.left + z*barW + barW*0.15, h - pad.bottom - bh, barW*0.7, bh);
    ctx.globalAlpha = 1; ctx.fillStyle = '#9aa4b5'; ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'center';
    ctx.fillText('Z' + (z+1), pad.left + z*barW + barW/2, h - 8);
    if (fractions[z] > 0) ctx.fillText((fractions[z]*100).toFixed(0) + '%', pad.left + z*barW + barW/2, h - pad.bottom - bh - 4);
  }
}

function drawDetailZones(act) {
  const canvas = document.getElementById('detail-zones-chart');
  const { ctx, w, h } = setupCanvas(canvas, 200);
  ctx.clearRect(0, 0, w, h);
  const recs = act.records || [];
  const counts = [0,0,0,0,0];
  for (const r of recs) if (r.hr != null && r.hr > 0) counts[hrZoneIndex(r.hr, act)]++;
  const total = counts.reduce((a,b)=>a+b,0) || 1;
  drawZoneBars(ctx, w, h, counts.map(c => c/total));
}

function renderDetail(act) {
  // Laps table
  const lapTbody = document.getElementById('lap-tbody');
  if (lapTbody) {
    lapTbody.innerHTML = '';
    (act.laps || []).forEach((lap, i) => {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td class="num">' + (i+1) + '</td><td>' + fmtDuration(lap.timerTime) + '</td>' +
        '<td class="num">' + fmtDistance(lap.distance) + ' km</td><td class="num">' + (lap.avgHr ?? '–') + '</td>' +
        '<td class="num">' + (lap.maxHr ?? '–') + '</td><td class="num">' + (lap.ascent ?? '–') + ' m</td>';
      lapTbody.appendChild(tr);
    });
  }
  drawMap(act);
  drawSeriesChart('alt-chart', act, [
    { get: r => r.enhancedAltitude ?? r.altitude, color: '#6366f1', width: 2 },
    { get: r => r.speed != null ? r.speed * 3.6 : null, color: 'rgba(56,189,248,0.7)', width: 1 },
  ], 260);
  drawHrChart(act);
  const hasPower = (act.records || []).some(r => r.power != null);
  const cadSeries = [];
  if ((act.records || []).some(r => r.cadence)) cadSeries.push({ get: r => r.cadence, color: '#22c55e', width: 1 });
  if (hasPower) cadSeries.push({ get: r => r.power, color: '#f97316', width: 1.5 });
  drawSeriesChart('cad-power-chart', act, cadSeries.length ? cadSeries : [{ get: () => null, color: '#000' }], 220);
  drawDetailZones(act);
}

/* Library charts are drawn from the activity-kind files only (see initLibraryCharts). */
function renderLibraryCharts(activities) {
  // Weekly chart
  const canvas = document.getElementById('weekly-chart');
  if (canvas) {
    const { ctx, w, h } = setupCanvas(canvas, 220);
    ctx.clearRect(0, 0, w, h);
    const pad = { left: 48, right: 16, top: 12, bottom: 24 };
    const now = Date.now(); const weekMs = 7*24*3600*1000;
    const buckets = new Array(16).fill(0);
    for (const act of activities) {
      const t = act.session && act.session.startTime; if (!t) continue;
      const weeksAgo = Math.floor((now - t*1000)/weekMs);
      if (weeksAgo >= 0 && weeksAgo < 16) buckets[15-weeksAgo] += (act.session.distance||0)/1000;
    }
    const maxV = Math.max(...buckets, 1);
    drawAxes(ctx, w, h, pad);
    const barW = (w - pad.left - pad.right)/16;
    for (let i=0;i<16;i++){ const bh=(buckets[i]/maxV)*(h-pad.top-pad.bottom)*0.9; ctx.fillStyle=buckets[i]>0?'#3b82f6':'#1e2430'; ctx.fillRect(pad.left+i*barW+barW*0.15,h-pad.bottom-bh,barW*0.7,bh); }
    ctx.fillStyle='#6b7688'; ctx.font='11px Consolas, monospace'; ctx.textAlign='right';
    ctx.fillText(maxV.toFixed(0)+' km', pad.left-6, pad.top+8);
  }
  // Zones chart
  const zcanvas = document.getElementById('zones-chart');
  if (zcanvas) {
    const { ctx, w, h } = setupCanvas(zcanvas, 220);
    ctx.clearRect(0,0,w,h);
    const counts=[0,0,0,0,0];
    for (const act of activities) for (const r of act.records||[]) if (r.hr!=null&&r.hr>0) counts[hrZoneIndex(r.hr,act)]++;
    const total=counts.reduce((a,b)=>a+b,0);
    drawZoneBars(ctx,w,h,counts.map(c=>total?c/total:0));
  }
}
`;

/* ---------- commands ---------- */
async function openFitFile(fsPath) {
  let act;
  try {
    act = parseFitFile(fsPath);
  } catch (e) {
    vscode.window.showErrorMessage('FitVis: could not parse ' + path.basename(fsPath) + ' – ' + (e && e.message ? e.message : e));
    return;
  }
  const s = act.session || {};
  const meta = [fmtDateTime(s.startTime), classifyLabel(classifyFile(fsPath)),
    (act.messageCount || 0) + ' messages', (act.records ? act.records.length : 0) + ' records'];
  if (act.truncated) meta.push('⚠ truncated');
  const html = renderViewerShell({
    title: 'FitVis – ' + path.basename(fsPath),
    body: detailBodyHtml(act, s, fmtDate(s.startTime) + ' – ' + fmtDistance(s.distance) + ' km', meta.join(' · ')),
    script: `const ACT = ${safeJson(act)};\n${CHART_LIB_JS}\nrenderDetail(ACT);`,
  });
  const panel = vscode.window.createWebviewPanel('fitvis.detail', path.basename(fsPath), vscode.ViewColumn.One, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panel.webview.html = html;
}

/** Open a plain data view: every record in one common-format table with export options. */
function showDataView(fsPath) {
  let act;
  try {
    act = parseFitFile(fsPath);
  } catch (e) {
    vscode.window.showErrorMessage('FitVis: could not parse ' + path.basename(fsPath) + ' – ' + (e && e.message ? e.message : e));
    return;
  }
  const html = renderViewerShell({
    title: 'FitVis Data – ' + path.basename(fsPath),
    body: dataBodyHtml(act, fsPath),
    script: `const ACT = ${safeJson(act)};\n${DATA_TABLE_JS}\ninitDataTable(ACT);`,
  });
  const panel = vscode.window.createWebviewPanel('fitvis.data', 'FitVis Data – ' + path.basename(fsPath), vscode.ViewColumn.One, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panel.webview.onDidReceiveMessage(async (msg) => {
    if (!msg || msg.command !== 'exportData') return;
    const ext = msg.ext === 'json' ? 'json' : 'csv';
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.dirname(fsPath), `fitvis-${path.basename(fsPath, path.extname(fsPath))}.${ext}`)),
      filters: ext === 'json' ? { JSON: ['json'] } : { CSV: ['csv', 'txt'] },
      title: `Export ${ext.toUpperCase()} – ${path.basename(fsPath)}`,
    });
    if (!target) return;
    try {
      await fs.promises.writeFile(target.fsPath, msg.text || '', 'utf8');
      const rowCount = Math.max(0, String(msg.text || '').split('\n').length - 1);
      vscode.window.showInformationMessage(`FitVis: exported ${rowCount} rows to ${target.fsPath}`);
    } catch (e) {
      vscode.window.showErrorMessage('FitVis: export failed – ' + (e && e.message ? e.message : e));
    }
  });
  panel.webview.html = html;
}

async function scanFolder(uri) {
  const folder = uri ? uri.fsPath : (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0] && vscode.workspace.workspaceFolders[0].uri.fsPath);
  if (!folder) { vscode.window.showErrorMessage('FitVis: no folder selected.'); return; }
  const files = scanForFitFiles(folder);
  if (!files.length) { vscode.window.showInformationMessage('FitVis: no .fit files found under ' + folder); return; }

  // Every .fit file is listed, whatever its kind (activity, monitor, settings, …).
  const summaries = [];
  const chartActivities = [];   // activity-kind files only, for the weekly/zones charts
  let unreadable = 0;
  for (const f of files) {
    try {
      const act = parseFitFile(f);
      const kind = classifyFile(f);
      summaries.push(summarizeFile(act, f, kind));
      if (kind === 'activity') chartActivities.push({ session: act.session, records: act.records ? act.records.slice(0, 5000) : [] });
    } catch { unreadable++; }
  }
  if (!summaries.length) { vscode.window.showErrorMessage('FitVis: no readable .fit files.'); return; }

  const html = renderViewerShell({
    title: 'FitVis – ' + summaries.length + ' FIT files',
    body: libraryBodyHtml(summaries),
    script: `${CHART_LIB_JS}\n${LIBRARY_JS}\ninitLibrary(${safeJson(summaries)});\nrenderLibraryCharts(${safeJson(chartActivities)});`,
  });
  const panel = vscode.window.createWebviewPanel('fitvis.library', `FitVis – Library (${summaries.length}${unreadable ? ', ' + unreadable + ' unreadable' : ''})`, vscode.ViewColumn.One, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panel.webview.html = html;
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('fitvis.openFile', async (uri) => {
      let fsPath;
      if (typeof uri === 'string') fsPath = uri;
      else if (uri && uri.fsPath) fsPath = uri.fsPath;
      else {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
          filters: { FIT: ['fit'] }, title: 'Open FIT file',
        });
        if (!picked || !picked[0]) return;
        fsPath = picked[0].fsPath;
      }
      await openFitFile(fsPath);
    }),
    vscode.commands.registerCommand('fitvis.scanFolder', async (uri) => {
      let folderUri = uri && uri.fsPath ? uri : undefined;
      if (!folderUri) {
        const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: 'Choose a folder to scan for .fit files' });
        if (!picked || !picked[0]) return;
        folderUri = picked[0];
      }
      await scanFolder(folderUri);
    }),
    vscode.commands.registerCommand('fitvis.showData', async (uri) => {
      let fsPath;
      if (typeof uri === 'string') fsPath = uri;
      else if (uri && uri.fsPath) fsPath = uri.fsPath;
      else {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
          filters: { FIT: ['fit'] }, title: 'Show data for FIT file',
        });
        if (!picked || !picked[0]) return;
        fsPath = picked[0].fsPath;
      }
      showDataView(fsPath);
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };