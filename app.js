'use strict';

// ═══════════════════════════════════════════════════════
// DATABASE
// ═══════════════════════════════════════════════════════

const DB_NAME = 'KrafttrainerDB';
const DB_VERSION = 1;
let db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains('users')) {
        d.createObjectStore('users', { keyPath: 'id', autoIncrement: true });
      }
      if (!d.objectStoreNames.contains('exercises')) {
        d.createObjectStore('exercises', { keyPath: 'id', autoIncrement: true });
      }
      if (!d.objectStoreNames.contains('records_1rm')) {
        const r = d.createObjectStore('records_1rm', { keyPath: 'id', autoIncrement: true });
        r.createIndex('by_user', 'userId', { unique: false });
        r.createIndex('by_user_ex', ['userId', 'exercise'], { unique: false });
      }
      if (!d.objectStoreNames.contains('training_log')) {
        const t = d.createObjectStore('training_log', { keyPath: 'id', autoIncrement: true });
        t.createIndex('by_user', 'userId', { unique: false });
        t.createIndex('by_user_ex', ['userId', 'exercise'], { unique: false });
      }
    };
    req.onsuccess = e => resolve(e.target.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGetAll(store) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGetByIndex(store, idx, key) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).index(idx).getAll(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbAdd(store, data) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).add(data);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbDelete(store, key) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function dbDeleteByIndex(store, idx, key) {
  const items = await dbGetByIndex(store, idx, key);
  if (!items.length) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    items.forEach(item => os.delete(item.id));
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

// ═══════════════════════════════════════════════════════
// STATE
// ═══════════════════════════════════════════════════════

let currentUserId = null;
let currentUserName = '';
let currentView = 'dashboard';
let chartInstance = null;
let _verlaufExercise = null;

// ═══════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════

function epley(weight, reps) {
  if (reps <= 0 || weight <= 0) return 0;
  if (reps === 1) return weight;
  return weight * (1 + reps / 30);
}

function round2_5(w) { return Math.round(w / 2.5) * 2.5; }
function round1(w) { return Math.round(w * 10) / 10; }

function todayStr() { return new Date().toISOString().split('T')[0]; }
function daysAgoStr(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().split('T')[0]; }

function fmtDate(s) {
  if (!s) return '';
  const [y, m, d] = s.split('-');
  return `${d}.${m}.${y.slice(2)}`;
}

// ═══════════════════════════════════════════════════════
// DATA ACCESS
// ═══════════════════════════════════════════════════════

async function getUsers() { return dbGetAll('users'); }

async function addUser(name) {
  const all = await getUsers();
  if (all.some(u => u.name.toLowerCase() === name.toLowerCase())) throw new Error('Nutzer existiert bereits');
  return dbAdd('users', { name, createdAt: new Date().toISOString() });
}

async function deleteUser(id) {
  await dbDelete('users', id);
  await dbDeleteByIndex('records_1rm', 'by_user', id);
  await dbDeleteByIndex('training_log', 'by_user', id);
}

async function getExercises() { return dbGetAll('exercises'); }

async function addExercise(name, category) {
  const all = await getExercises();
  if (all.some(e => e.name.toLowerCase() === name.toLowerCase())) throw new Error('Übung existiert bereits');
  return dbAdd('exercises', { name, category, createdAt: new Date().toISOString() });
}

async function deleteExercise(id) { return dbDelete('exercises', id); }

async function getRecords1RM(userId, exercise) {
  const all = await dbGetByIndex('records_1rm', 'by_user_ex', [userId, exercise]);
  return all.sort((a, b) => a.date > b.date ? 1 : -1);
}

async function getLatest1RM(userId, exercise) {
  const recs = await getRecords1RM(userId, exercise);
  return recs.length ? recs[recs.length - 1] : null;
}

async function save1RMRecord(userId, exercise, date, weight, bodyWeight) {
  return dbAdd('records_1rm', { userId, exercise, date, weight: +weight, bodyWeight: +(bodyWeight || 0), createdAt: new Date().toISOString() });
}

async function getTrainingLog(userId, exercise) {
  const all = await dbGetByIndex('training_log', 'by_user_ex', [userId, exercise]);
  return all.sort((a, b) => a.date > b.date ? 1 : -1);
}

async function saveTrainingSets(userId, exercise, date, sets, notes) {
  let saved = 0;
  for (let i = 0; i < sets.length; i++) {
    const { reps, weight } = sets[i];
    if (reps > 0 && weight > 0) {
      const theorRM = (reps >= 1 && reps <= 12) ? epley(weight, reps) : 0;
      await dbAdd('training_log', { userId, exercise, date, setNum: i + 1, reps, weight, theorRM, notes, createdAt: new Date().toISOString() });
      saved++;
    }
  }
  return saved;
}

async function getTheorRM(userId, exercise) {
  const cutoff = daysAgoStr(90);
  const logs = await getTrainingLog(userId, exercise);
  let best = 0;
  for (const l of logs) {
    if (l.date >= cutoff && l.reps >= 1 && l.reps <= 12) {
      const rm = epley(l.weight, l.reps);
      if (rm > best) best = rm;
    }
  }
  return best > 0 ? best : null;
}

// ═══════════════════════════════════════════════════════
// UI PRIMITIVES
// ═══════════════════════════════════════════════════════

function setHeaderTitle(t) { document.getElementById('header-title').textContent = t; }

function showToast(msg, ms = 2200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), ms);
}

function openSheet(html) {
  document.getElementById('sheet-content').innerHTML = html;
  document.getElementById('overlay').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeSheet() {
  document.getElementById('overlay').classList.remove('open');
  document.body.style.overflow = '';
}

function showAlert(title, msg, confirmLabel, onConfirm, cancelLabel = 'Abbrechen', danger = true) {
  const id = 'al' + Date.now();
  const confirmClass = danger ? 'btn-danger' : 'btn-primary';
  document.getElementById('alert-container').innerHTML = `
    <div class="alert-overlay" id="${id}">
      <div class="alert-box">
        <h3>${title}</h3>
        <p>${msg}</p>
        <div class="alert-btns">
          <button class="btn btn-secondary" onclick="document.getElementById('${id}').remove()">${cancelLabel}</button>
          <button class="btn ${confirmClass}" id="${id}ok">${confirmLabel}</button>
        </div>
      </div>
    </div>`;
  document.getElementById(id + 'ok').onclick = () => {
    document.getElementById(id).remove();
    onConfirm();
  };
}

// ═══════════════════════════════════════════════════════
// NAVIGATION
// ═══════════════════════════════════════════════════════

function navigate(view) {
  if (view === currentView && view !== 'add') return;

  if (chartInstance) { chartInstance.destroy(); chartInstance = null; }

  document.querySelectorAll('.nav-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.view === view)
  );

  currentView = view;
  switch (view) {
    case 'dashboard': renderDashboard(); break;
    case 'add':       showAddChoice(); break;
    case 'zonen':     renderZonen(); break;
    case 'verlauf':   renderVerlauf(); break;
    case 'settings':  renderSettings(); break;
  }
}

// ═══════════════════════════════════════════════════════
// VIEW: DASHBOARD
// ═══════════════════════════════════════════════════════

async function renderDashboard() {
  setHeaderTitle('💪 Krafttrainer');
  const content = document.getElementById('content');

  if (!currentUserId) {
    content.innerHTML = `<div class="empty">
      <div class="empty-icon">👤</div>
      <h3>Kein Nutzer gewählt</h3>
      <p>Erstelle unter Einstellungen einen Nutzer,<br>um loszulegen.</p>
      <br><button class="btn btn-primary" style="margin:0 auto" onclick="navigate('settings')">Zu den Einstellungen</button>
    </div>`;
    return;
  }

  const exercises = await getExercises();
  if (!exercises.length) {
    content.innerHTML = `<div class="empty">
      <div class="empty-icon">🏋️</div>
      <h3>Noch keine Übungen</h3>
      <p>Füge zuerst Übungen hinzu.</p>
      <br><button class="btn btn-primary" style="margin:0 auto" onclick="navigate('settings')">Zu den Einstellungen</button>
    </div>`;
    return;
  }

  const rows = await Promise.all(exercises.map(async ex => {
    const [latest, theor, records] = await Promise.all([
      getLatest1RM(currentUserId, ex.name),
      getTheorRM(currentUserId, ex.name),
      getRecords1RM(currentUserId, ex.name)
    ]);
    const realRM = latest ? latest.weight : null;
    const bw = latest ? latest.bodyWeight : 0;
    const ratio = realRM && bw ? (realRM / bw).toFixed(2) : null;
    let trend = '—', trendCls = 'trend-eq';
    if (records.length >= 2) {
      const p = records[records.length - 2].weight, c = records[records.length - 1].weight;
      if (c > p) { trend = '↑'; trendCls = 'trend-up'; }
      else if (c < p) { trend = '↓'; trendCls = 'trend-dn'; }
      else { trend = '→'; }
    }
    return { ex, realRM, theor, ratio, trend, trendCls };
  }));

  const tableRows = rows.map(r => {
    const real = r.realRM !== null ? `<span class="val-real">${r.realRM} kg</span>` : `<span class="trend-eq">–</span>`;
    const theor = r.theor !== null ? `<span class="val-theor">${round1(r.theor)} kg</span>` : `<span class="trend-eq">–</span>`;
    const ratio = r.ratio ? `<span class="lg-badge">${r.ratio}</span>` : '';
    return `<tr onclick="openInVerlauf('${escHtml(r.ex.name)}')">
      <td style="font-weight:600;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.ex.name)}</td>
      <td>${real}</td>
      <td>${theor}</td>
      <td><span class="${r.trendCls}">${r.trend}</span></td>
      <td>${ratio}</td>
    </tr>`;
  }).join('');

  content.innerHTML = `
    <div class="card" style="padding:10px;overflow:hidden">
      <table class="rm-table">
        <thead><tr>
          <th>Übung</th><th>1RM</th><th>Theor.✦</th><th>↑↓</th><th>Lstg.</th>
        </tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
    <p class="hint">✦ Epley (90 Tage) &nbsp;·&nbsp; Lstg. = 1RM ÷ KG</p>
    <div class="quick-grid">
      <button class="quick-card" onclick="openAddSheet('1rm')">
        <svg viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="2"><path d="M12 2a6 6 0 1 0 0 12A6 6 0 0 0 12 2z"/><path d="M12 6v4l2 2"/><path d="M5 20h14"/></svg>
        <span>1RM eintragen</span>
      </button>
      <button class="quick-card" onclick="openAddSheet('training')">
        <svg viewBox="0 0 24 24" fill="none" stroke="var(--teal)" stroke-width="2"><path d="M6.5 6.5h11"/><path d="M6.5 17.5h11"/><path d="M3 6.5h1.5"/><path d="M19.5 6.5H21"/><path d="M3 17.5h1.5"/><path d="M19.5 17.5H21"/><path d="M12 6.5v11"/></svg>
        <span>Training erfassen</span>
      </button>
    </div>`;
}

function openInVerlauf(exName) {
  _verlaufExercise = exName;
  navigate('verlauf');
}

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ═══════════════════════════════════════════════════════
// VIEW: ADD CHOICE + FORMS
// ═══════════════════════════════════════════════════════

function showAddChoice() {
  openSheet(`
    <p class="sheet-title">Was möchtest du eintragen?</p>
    <div style="display:flex;flex-direction:column;gap:10px">
      <button class="btn btn-primary btn-full" style="font-size:16px;padding:15px" onclick="closeSheet();openAddSheet('1rm')">
        🏆&nbsp; Bestätigtes 1RM
      </button>
      <button class="btn btn-teal btn-full" style="font-size:16px;padding:15px" onclick="closeSheet();openAddSheet('training')">
        💪&nbsp; Training erfassen
      </button>
    </div>`);
  currentView = 'dashboard';
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === 'dashboard'));
}

async function openAddSheet(type) {
  if (!currentUserId) { showToast('Bitte zuerst Nutzer wählen (Einstellungen)'); return; }
  const exercises = await getExercises();
  if (!exercises.length) { showToast('Bitte zuerst Übungen hinzufügen (Einstellungen)'); return; }

  const opts = exercises.map(e => `<option value="${escHtml(e.name)}">${escHtml(e.name)}</option>`).join('');
  const today = todayStr();

  if (type === '1rm') {
    openSheet(`
      <p class="sheet-title">🏆 Bestätigtes 1RM</p>
      <div class="form-group">
        <label class="form-label">Übung</label>
        <select class="form-select" id="f_ex" onchange="rm_loadPrev()">${opts}</select>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">1RM (kg)</label>
          <input class="form-input" type="number" inputmode="decimal" id="f_w" step="0.5" min="1" placeholder="100" oninput="rm_preview()">
        </div>
        <div class="form-group">
          <label class="form-label">Datum</label>
          <input class="form-input" type="date" id="f_date" value="${today}">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">Körpergewicht kg (optional)</label>
        <input class="form-input" type="number" inputmode="decimal" id="f_bw" step="0.1" min="1" placeholder="80">
      </div>
      <div class="forecast-box neutral" id="rm_hint" style="display:none"></div>
      <div style="height:14px"></div>
      <button class="btn btn-primary btn-full" onclick="doSave1RM()">Speichern</button>`);
    rm_loadPrev();
  } else {
    const rows = Array.from({length: 5}, (_, i) => `
      <div class="set-row">
        <div class="set-num">S${i+1}</div>
        <input class="set-input" type="number" inputmode="numeric" id="tr_w${i}" placeholder="Wdh" min="1" max="30" oninput="tr_epley()">
        <input class="set-input" type="number" inputmode="decimal" id="tr_g${i}" placeholder="kg" min="0.5" step="0.5" oninput="tr_epley()">
        <div class="set-epley" id="tr_e${i}">—</div>
      </div>`).join('');

    openSheet(`
      <p class="sheet-title">💪 Training erfassen</p>
      <div class="input-row" style="margin-bottom:2px">
        <div class="form-group">
          <label class="form-label">Übung</label>
          <select class="form-select" id="tr_ex" onchange="tr_loadCompare()">${opts}</select>
        </div>
        <div class="form-group">
          <label class="form-label">Datum</label>
          <input class="form-input" type="date" id="tr_date" value="${today}">
        </div>
      </div>
      <div class="sets-header">
        <span></span><span>WDH</span><span>KG</span><span style="text-align:right;color:var(--teal)">THEOR.</span>
      </div>
      ${rows}
      <div class="forecast-box best" id="tr_best"></div>
      <div class="forecast-box" id="tr_fc"></div>
      <div class="form-group" style="margin-top:12px">
        <label class="form-label">Notiz (optional)</label>
        <input class="form-input" type="text" id="tr_notes" placeholder="z.B. PR-Versuch, müde...">
      </div>
      <button class="btn btn-teal btn-full" onclick="doSaveTraining()">Speichern</button>`);
    tr_loadCompare();
  }
}

async function rm_loadPrev() {
  const ex = document.getElementById('f_ex');
  if (!ex) return;
  const hint = document.getElementById('rm_hint');
  if (!hint) return;
  const latest = await getLatest1RM(currentUserId, ex.value);
  if (latest) {
    hint.textContent = `Aktuelles 1RM: ${latest.weight} kg (${fmtDate(latest.date)})`;
    hint.style.display = 'block';
  } else {
    hint.style.display = 'none';
  }
  rm_preview();
}

async function rm_preview() {
  const w = parseFloat(document.getElementById('f_w')?.value);
  const hint = document.getElementById('rm_hint');
  if (!hint) return;
  if (!w) return;
  const ex = document.getElementById('f_ex')?.value;
  const latest = ex ? await getLatest1RM(currentUserId, ex) : null;
  const cur = latest ? latest.weight : 0;
  if (cur) {
    const diff = w - cur;
    hint.textContent = `Aktuell: ${cur} kg → Neu: ${w} kg (${diff >= 0 ? '+' : ''}${round1(diff)} kg)`;
    hint.className = `forecast-box ${diff > 0 ? 'up' : diff < 0 ? 'down' : 'neutral'}`;
  } else {
    hint.textContent = `Kein vorheriger 1RM für diese Übung.`;
    hint.className = 'forecast-box neutral';
  }
  hint.style.display = 'block';
}

async function doSave1RM() {
  const ex = document.getElementById('f_ex').value;
  const w = parseFloat(document.getElementById('f_w').value);
  const date = document.getElementById('f_date').value;
  const bw = parseFloat(document.getElementById('f_bw').value) || 0;
  if (!w || w <= 0) { showToast('Bitte gültiges Gewicht eingeben'); return; }
  if (!date) { showToast('Bitte Datum wählen'); return; }
  await save1RMRecord(currentUserId, ex, date, w, bw);
  closeSheet();
  showToast(`✓ ${ex}: ${w} kg gespeichert`);
  renderDashboard();
}

let _trCompareRM = 0;

async function tr_loadCompare() {
  const ex = document.getElementById('tr_ex');
  if (!ex) return;
  const latest = await getLatest1RM(currentUserId, ex.value);
  _trCompareRM = latest ? latest.weight : 0;
  tr_epley();
}

function tr_epley() {
  let bestRM = 0, bestSet = -1, bestW = 0, bestR = 0;
  for (let i = 0; i < 5; i++) {
    const r = parseInt(document.getElementById('tr_w' + i)?.value) || 0;
    const g = parseFloat(document.getElementById('tr_g' + i)?.value) || 0;
    const el = document.getElementById('tr_e' + i);
    if (!el) continue;
    if (r > 0 && g > 0 && r <= 12) {
      const rm = epley(g, r);
      el.textContent = round1(rm) + ' kg';
      if (rm > bestRM) { bestRM = rm; bestSet = i + 1; bestW = g; bestR = r; }
    } else {
      el.textContent = r > 12 ? '> 12' : '—';
    }
  }

  const bestEl = document.getElementById('tr_best');
  const fcEl = document.getElementById('tr_fc');
  if (!bestEl || !fcEl) return;

  if (bestRM > 0) {
    bestEl.textContent = `Bester Satz S${bestSet}: ${bestW} kg × ${bestR} → Theor. 1RM ${round1(bestRM)} kg`;
    bestEl.style.display = 'block';
    if (_trCompareRM > 0) {
      const diff = bestRM - _trCompareRM;
      if (diff > 0.5) {
        fcEl.className = 'forecast-box up';
        fcEl.textContent = `↑ Theor. 1RM liegt ${round1(diff)} kg über deinem bestätigten 1RM (${_trCompareRM} kg) — Zeit für einen PR-Versuch!`;
      } else if (diff < -0.5) {
        fcEl.className = 'forecast-box down';
        fcEl.textContent = `↓ Theor. 1RM (${round1(bestRM)} kg) noch unter dem best. 1RM (${_trCompareRM} kg)`;
      } else {
        fcEl.className = 'forecast-box neutral';
        fcEl.textContent = `→ Theor. 1RM entspricht in etwa dem bestätigten 1RM (${_trCompareRM} kg)`;
      }
      fcEl.style.display = 'block';
    } else {
      fcEl.style.display = 'none';
    }
  } else {
    bestEl.style.display = 'none';
    fcEl.style.display = 'none';
  }
}

async function doSaveTraining() {
  const ex = document.getElementById('tr_ex').value;
  const date = document.getElementById('tr_date').value;
  const notes = document.getElementById('tr_notes').value;
  const sets = Array.from({length: 5}, (_, i) => ({
    reps: parseInt(document.getElementById('tr_w' + i).value) || 0,
    weight: parseFloat(document.getElementById('tr_g' + i).value) || 0
  }));
  const saved = await saveTrainingSets(currentUserId, ex, date, sets, notes);
  if (!saved) { showToast('Mindestens einen Satz ausfüllen (Wdh + kg)'); return; }
  closeSheet();
  showToast(`✓ ${saved} Satz/Sätze für ${ex} gespeichert`);
  renderDashboard();
}

// ═══════════════════════════════════════════════════════
// VIEW: TRAININGSZONEN
// ═══════════════════════════════════════════════════════

async function renderZonen() {
  setHeaderTitle('📊 Trainingszonen');
  const exercises = await getExercises();
  const opts = exercises.map(e => `<option value="${escHtml(e.name)}">${escHtml(e.name)}</option>`).join('');
  document.getElementById('content').innerHTML = `
    <div class="card">
      <div class="input-row" style="margin-bottom:0">
        <div class="form-group" style="margin-bottom:0">
          <label class="form-label">Übung</label>
          <select class="form-select" id="z_ex" onchange="z_loadRM()">${opts || '<option value="">–</option>'}</select>
        </div>
        <div class="form-group" style="margin-bottom:0">
          <label class="form-label">1RM (kg)</label>
          <input class="form-input" type="number" inputmode="decimal" id="z_rm" step="0.5" min="1" placeholder="100" oninput="z_render()">
        </div>
      </div>
    </div>
    <div id="z_table"></div>`;
  if (exercises.length && currentUserId) await z_loadRM();
}

async function z_loadRM() {
  const ex = document.getElementById('z_ex')?.value;
  const rmEl = document.getElementById('z_rm');
  if (!rmEl) return;
  if (ex && currentUserId) {
    const latest = await getLatest1RM(currentUserId, ex);
    if (latest) rmEl.value = latest.weight;
  }
  z_render();
}

function z_render() {
  const rm = parseFloat(document.getElementById('z_rm')?.value);
  const tbl = document.getElementById('z_table');
  if (!tbl) return;
  if (!rm || rm <= 0) {
    tbl.innerHTML = `<div class="card" style="text-align:center;color:var(--muted);padding:24px">Bitte 1RM eingeben</div>`;
    return;
  }
  const zones = [
    { pct: 1.00, wdh: 1 }, { pct: 0.95, wdh: 2 }, { pct: 0.90, wdh: 3 },
    { pct: 0.85, wdh: 5 }, { pct: 0.80, wdh: 8 }, { pct: 0.75, wdh: 10 },
    { pct: 0.70, wdh: 12 }, { pct: 0.65, wdh: 15 }, { pct: 0.60, wdh: 20 }
  ];
  const rows = zones.map(z => {
    const exact = rm * z.pct;
    return `<tr>
      <td class="zones-pct">${Math.round(z.pct * 100)}%</td>
      <td style="color:var(--teal)">${round1(exact)} kg</td>
      <td class="zones-rounded">${round2_5(exact)} kg</td>
      <td class="zones-wdh">${z.wdh} Wdh</td>
    </tr>`;
  }).join('');
  tbl.innerHTML = `
    <div class="card" style="padding:0;overflow:hidden">
      <table class="zones-table">
        <thead><tr><th>%</th><th>Gewicht</th><th>Gerundet</th><th>Wdh</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// ═══════════════════════════════════════════════════════
// VIEW: VERLAUF (CHART)
// ═══════════════════════════════════════════════════════

async function renderVerlauf() {
  setHeaderTitle('📈 Verlauf');
  const exercises = await getExercises();
  const preselect = _verlaufExercise || (exercises[0] ? exercises[0].name : '');
  _verlaufExercise = null;
  const opts = exercises.map(e => `<option value="${escHtml(e.name)}" ${e.name === preselect ? 'selected' : ''}>${escHtml(e.name)}</option>`).join('');

  document.getElementById('content').innerHTML = `
    <div class="form-group">
      <label class="form-label">Übung</label>
      <select class="form-select" id="v_ex" onchange="v_render()">${opts || '<option value="">–</option>'}</select>
    </div>
    <div id="chart-wrap"><canvas id="v_chart"></canvas></div>
    <div class="chart-legend">
      <span><svg width="20" height="10" viewBox="0 0 20 10"><line x1="0" y1="5" x2="20" y2="5" stroke="#E8634A" stroke-width="2.5"/></svg> Bestätigtes 1RM</span>
      <span><svg width="20" height="10" viewBox="0 0 20 10"><line x1="0" y1="5" x2="20" y2="5" stroke="#4ECDC4" stroke-width="2" stroke-dasharray="5,3"/></svg> Theor. 1RM (Epley)</span>
    </div>
    <div id="v_stats"></div>`;

  await v_render();
}

async function v_render() {
  if (!currentUserId) return;
  const exEl = document.getElementById('v_ex');
  if (!exEl || !exEl.value) return;
  const exName = exEl.value;

  const [records, logs] = await Promise.all([
    getRecords1RM(currentUserId, exName),
    getTrainingLog(currentUserId, exName)
  ]);

  const realPts = records.map(r => ({ x: r.date, y: r.weight }));

  const theorByDate = {};
  for (const l of logs) {
    if (l.reps >= 1 && l.reps <= 12) {
      const rm = epley(l.weight, l.reps);
      if (!theorByDate[l.date] || rm > theorByDate[l.date]) theorByDate[l.date] = rm;
    }
  }
  const theorPts = Object.entries(theorByDate).sort((a, b) => a[0] > b[0] ? 1 : -1).map(([d, rm]) => ({ x: d, y: round1(rm) }));

  const allDates = [...new Set([...realPts.map(p => p.x), ...theorPts.map(p => p.x)])].sort();
  const realVals = allDates.map(d => realPts.find(p => p.x === d)?.y ?? null);
  const theorVals = allDates.map(d => theorPts.find(p => p.x === d)?.y ?? null);
  const labels = allDates.map(d => fmtDate(d));

  if (chartInstance) { chartInstance.destroy(); chartInstance = null; }

  const wrap = document.getElementById('chart-wrap');
  if (!allDates.length) {
    wrap.innerHTML = `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:14px">Noch keine Daten für ${escHtml(exName)}</div>`;
    document.getElementById('v_stats').innerHTML = '';
    return;
  }

  wrap.innerHTML = '<canvas id="v_chart"></canvas>';
  const ctx = document.getElementById('v_chart');

  Chart.defaults.color = '#9090A8';
  Chart.defaults.font.family = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  Chart.defaults.font.size = 11;

  chartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Echtes 1RM',
          data: realVals,
          spanGaps: true,
          borderColor: '#E8634A',
          backgroundColor: 'rgba(232,99,74,0.12)',
          borderWidth: 2.5,
          pointRadius: 5,
          pointHoverRadius: 7,
          pointBackgroundColor: '#E8634A',
          fill: false,
          tension: 0.25
        },
        {
          label: 'Theor. 1RM',
          data: theorVals,
          spanGaps: true,
          borderColor: '#4ECDC4',
          backgroundColor: 'rgba(78,205,196,0.07)',
          borderWidth: 2,
          borderDash: [6, 3],
          pointRadius: 3,
          pointHoverRadius: 5,
          pointBackgroundColor: '#4ECDC4',
          fill: false,
          tension: 0.25
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 400 },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#28283C',
          titleColor: '#E8E8F0',
          bodyColor: '#9090A8',
          borderColor: '#363650',
          borderWidth: 1,
          padding: 10,
          callbacks: { label: ctx => ` ${ctx.parsed.y} kg` }
        }
      },
      scales: {
        x: { grid: { color: '#363650' }, ticks: { maxTicksLimit: 6, maxRotation: 0 } },
        y: { grid: { color: '#363650' }, ticks: { callback: v => v + ' kg' } }
      }
    }
  });

  const allRealNonNull = realVals.filter(v => v !== null);
  const allTheorNonNull = theorVals.filter(v => v !== null);
  const latestReal = allRealNonNull.length ? allRealNonNull[allRealNonNull.length - 1] : null;
  const maxReal = allRealNonNull.length ? Math.max(...allRealNonNull) : null;
  const maxTheor = allTheorNonNull.length ? Math.max(...allTheorNonNull) : null;

  document.getElementById('v_stats').innerHTML = `
    <div class="stats-row">
      <div class="stat-card">
        <div class="stat-label">Aktuell</div>
        <div class="stat-value" style="color:var(--accent)">${latestReal !== null ? latestReal + ' kg' : '–'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Best 1RM</div>
        <div class="stat-value" style="color:var(--text)">${maxReal !== null ? maxReal + ' kg' : '–'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Max Theor.</div>
        <div class="stat-value" style="color:var(--teal)">${maxTheor !== null ? maxTheor + ' kg' : '–'}</div>
      </div>
    </div>`;
}

// ═══════════════════════════════════════════════════════
// VIEW: SETTINGS
// ═══════════════════════════════════════════════════════

async function renderSettings() {
  setHeaderTitle('⚙️ Einstellungen');
  await _renderSettingsContent();
}

async function _renderSettingsContent() {
  const [users, exercises] = await Promise.all([getUsers(), getExercises()]);

  const userItems = users.length ? users.map(u => {
    const active = u.id === currentUserId;
    return `<div class="list-item">
      <div>
        <div class="list-item-name">${escHtml(u.name)}${active ? '<span class="active-badge">● aktiv</span>' : ''}</div>
      </div>
      <div class="list-item-actions">
        ${!active ? `<button class="btn btn-secondary btn-sm" onclick="switchUser(${u.id},'${escHtml(u.name)}')">Wählen</button>` : ''}
        <button class="btn btn-danger btn-sm" onclick="confirmDeleteUser(${u.id},'${escHtml(u.name)}')">✕</button>
      </div>
    </div>`;
  }).join('') : '<p style="color:var(--muted);font-size:14px;padding:6px 0">Noch keine Nutzer vorhanden.</p>';

  const exItems = exercises.length ? exercises.map(e => `
    <div class="list-item">
      <div>
        <div class="list-item-name">${escHtml(e.name)}</div>
        <div class="list-item-sub">${escHtml(e.category || '')}</div>
      </div>
      <div class="list-item-actions">
        <button class="btn btn-danger btn-sm" onclick="confirmDeleteExercise(${e.id},'${escHtml(e.name)}')">✕</button>
      </div>
    </div>`).join('') : '<p style="color:var(--muted);font-size:14px;padding:6px 0">Noch keine Übungen vorhanden.</p>';

  document.getElementById('content').innerHTML = `
    <div class="card">
      <div class="section-header">
        <span class="section-title">Nutzer</span>
        <button class="btn btn-primary btn-sm" onclick="openAddUserSheet()">+ Neu</button>
      </div>
      ${userItems}
    </div>
    <div class="card">
      <div class="section-header">
        <span class="section-title">Übungen</span>
        <button class="btn btn-primary btn-sm" onclick="openAddExerciseSheet()">+ Neu</button>
      </div>
      ${exItems}
    </div>
    <div class="card" style="opacity:0.7">
      <div class="section-title" style="margin-bottom:8px">App-Info</div>
      <p style="font-size:13px;color:var(--muted)">Krafttrainer v1.0 · Daten werden lokal gespeichert (IndexedDB).</p>
    </div>`;
}

function switchUser(id, name) {
  currentUserId = id;
  currentUserName = name;
  localStorage.setItem('kt_uid', id);
  localStorage.setItem('kt_uname', name);
  document.getElementById('user-name-display').textContent = name;
  showToast('Nutzer: ' + name);
  _renderSettingsContent();
}

function confirmDeleteUser(id, name) {
  showAlert('Nutzer löschen', `"${name}" und alle Daten dieses Nutzers löschen?`, 'Löschen', async () => {
    await deleteUser(id);
    if (currentUserId === id) {
      currentUserId = null; currentUserName = '';
      localStorage.removeItem('kt_uid'); localStorage.removeItem('kt_uname');
      document.getElementById('user-name-display').textContent = '–';
    }
    showToast('Nutzer gelöscht');
    _renderSettingsContent();
  });
}

function confirmDeleteExercise(id, name) {
  showAlert('Übung löschen', `"${name}" löschen? Einträge dieser Übung bleiben erhalten.`, 'Löschen', async () => {
    await deleteExercise(id);
    showToast('Übung gelöscht');
    _renderSettingsContent();
  });
}

function openAddUserSheet() {
  openSheet(`
    <p class="sheet-title">Nutzer hinzufügen</p>
    <div class="form-group">
      <label class="form-label">Name</label>
      <input class="form-input" type="text" id="nu_name" placeholder="z.B. Max" autocomplete="off">
    </div>
    <button class="btn btn-primary btn-full" onclick="doAddUser()">Hinzufügen</button>`);
  setTimeout(() => document.getElementById('nu_name')?.focus(), 150);
}

async function doAddUser() {
  const name = document.getElementById('nu_name').value.trim();
  if (!name) { showToast('Bitte Namen eingeben'); return; }
  try {
    const id = await addUser(name);
    closeSheet();
    showToast(`Nutzer "${name}" erstellt`);
    const users = await getUsers();
    if (users.length === 1) switchUser(id, name);
    else _renderSettingsContent();
  } catch(e) { showToast(e.message); }
}

function openAddExerciseSheet() {
  const cats = ['Beine','Oberkörper Drücken','Oberkörper Ziehen','Core / Rumpf','Sonstiges'];
  const catOpts = cats.map(c => `<option value="${c}">${c}</option>`).join('');
  openSheet(`
    <p class="sheet-title">Übung hinzufügen</p>
    <div class="form-group">
      <label class="form-label">Name</label>
      <input class="form-input" type="text" id="ex_name" placeholder="z.B. Kniebeuge" autocomplete="off">
    </div>
    <div class="form-group">
      <label class="form-label">Kategorie</label>
      <select class="form-select" id="ex_cat">${catOpts}</select>
    </div>
    <button class="btn btn-primary btn-full" onclick="doAddExercise()">Hinzufügen</button>`);
  setTimeout(() => document.getElementById('ex_name')?.focus(), 150);
}

async function doAddExercise() {
  const name = document.getElementById('ex_name').value.trim();
  const cat = document.getElementById('ex_cat').value;
  if (!name) { showToast('Bitte Namen eingeben'); return; }
  try {
    await addExercise(name, cat);
    closeSheet();
    showToast(`Übung "${name}" hinzugefügt`);
    _renderSettingsContent();
  } catch(e) { showToast(e.message); }
}

// ═══════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════

async function initDefaultExercises() {
  const existing = await getExercises();
  if (existing.length) return;
  const defaults = [
    ['Kniebeuge', 'Beine'],
    ['Bankdrücken', 'Oberkörper Drücken'],
    ['Kreuzheben', 'Beine'],
    ['Schulterdrücken', 'Oberkörper Drücken'],
    ['Klimmzüge', 'Oberkörper Ziehen']
  ];
  for (const [name, cat] of defaults) await dbAdd('exercises', { name, category: cat, createdAt: new Date().toISOString() });
}

async function init() {
  try {
    db = await openDB();
  } catch(e) {
    document.getElementById('content').innerHTML = `<div class="empty"><div class="empty-icon">⚠️</div><h3>Datenbank-Fehler</h3><p>${e.message}</p></div>`;
    return;
  }

  await initDefaultExercises();

  // Restore saved user
  const savedId = parseInt(localStorage.getItem('kt_uid'));
  const savedName = localStorage.getItem('kt_uname');
  if (savedId && savedName) {
    const users = await getUsers();
    const found = users.find(u => u.id === savedId);
    if (found) {
      currentUserId = found.id;
      currentUserName = found.name;
      document.getElementById('user-name-display').textContent = found.name;
    }
  }

  // Service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Header user button
  document.getElementById('user-btn').addEventListener('click', () => navigate('settings'));

  currentView = '';
  navigate('dashboard');
}

document.addEventListener('DOMContentLoaded', init);
