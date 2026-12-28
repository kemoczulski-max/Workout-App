import { MUSCLES, EQUIPMENT, PATTERNS } from './exercises.js';
import * as E from './engine.js';
import { DEFAULT_PROGRAM } from './programs.js';
import { state, save, uid, todayISO, gist, setGist, syncNow, onSync, syncStatus, replaceState, resetAll, dropbox, setDropbox, clearDropbox, connectDropbox, finishDropboxCode, saveToDropbox } from './store.js';

// Which version is running, shown in Setup. Bump together with CACHE in sw.js on every release.
const appVersion = 'v40';

// ================= helpers =================
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lib = () => E.library(state.customExercises);
const program = (id = state.settings.activeProgram) => state.programs[id] || Object.values(state.programs)[0];
const profile = () => state.profiles[state.settings.activeProfile] || Object.values(state.profiles)[0];
const ctx = (taken = []) => ({ equip: new Set(profile().equip), taken: new Set(taken) });
const unit = () => state.settings.unit;
const fmtW = w => (w == null || w === '' ? '—' : `${+(+w).toFixed(1)}`);
const gradeClass = g => (g.startsWith('A') ? 'g-a' : g.startsWith('B') ? 'g-b' : g.startsWith('C') ? 'g-c' : 'g-d');
const focusMuscles = day => day.muscles?.length ? day.muscles : E.FOCUS[day.focus] || null;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

function programSessions(pid) { return state.sessions.filter(s => s.programId === pid); }

const DAY_MS = 864e5;
const dayNum = iso => Math.round(new Date(iso + 'T12:00').getTime() / DAY_MS);
const hasRestDays = p => p.days.some(E.isRestDay);
const isoShift = (iso, d) => { const x = new Date(iso + 'T12:00'); x.setDate(x.getDate() + d); return x.toLocaleDateString('en-CA'); };

// Position a start date implies for a given day (used once, to place a program on import).
function datePos(p, startDate, iso = todayISO()) {
  const n = Math.max(0, dayNum(iso) - dayNum(startDate));
  return { dayIdx: n % p.days.length, cycleIdx: Math.floor(n / p.days.length) };
}

// The rotation only moves when a workout is finished. Rest days are the exception:
// each calendar day that passes without training after reaching one uses it up.
// state.lastDone[pid] is the date the current position was reached.
function markReached(pid, iso = todayISO()) {
  state.lastDone = state.lastDone || {};
  state.lastDone[pid] = iso;
}
function catchUpRest(p) {
  if (!state.lastDone?.[p.id]) return false;
  let moved = false;
  for (let g = 0; g < p.days.length; g++) {
    const rot = (state.rotation[p.id] || 0) % p.days.length;
    const anchor = state.lastDone[p.id];
    if (!E.isRestDay(p.days[rot]) || dayNum(todayISO()) - dayNum(anchor) < 2) break;
    advanceRotation(p, rot);
    state.lastDone[p.id] = isoShift(anchor, 1);
    moved = true;
  }
  return moved;
}

// Older versions could store a calendar start date. Convert it to a fixed position once.
function migrateCalendar() {
  let changed = false;
  for (const p of Object.values(state.programs)) {
    if (!p.startDate) continue;
    const pos = datePos(p, p.startDate);
    state.rotation[p.id] = pos.dayIdx;
    state.cycleIdx = state.cycleIdx || {};
    if (p.cycles?.length) state.cycleIdx[p.id] = Math.min(pos.cycleIdx, p.cycles.length - 1);
    markReached(p.id, isoShift(todayISO(), -1));
    delete p.startDate;
    changed = true;
  }
  if (changed) save();
}

// Workouts from Build have no program of their own (pid null), so they follow the active program's week.
function currentWeek(pid) {
  pid = pid || state.settings.activeProgram;
  const p = program(pid);
  if (!p) return E.mesoWeek(0, 1);
  if (p.cycles?.length) {
    const raw = state.cycleIdx?.[p.id] || 0;
    const idx = Math.min(raw, p.cycles.length - 1);
    const c = p.cycles[idx];
    return { ...c, idx, custom: true, total: p.cycles.length, done: raw >= p.cycles.length, label: c.label || `Cycle ${idx + 1}` };
  }
  const n = programSessions(pid).length - (state.settings.mesoStart || 0);
  return numberedWeek(E.mesoWeek(Math.max(0, n), E.trainingDays(p).length || 1), blockIndex(pid));
}
// Weeks are numbered straight through the blocks: block 2 starts at week 6.
const weekNumber = (block, idx) => block * E.MESO.length + idx + 1;
const numberedWeek = (w, block) => ({ ...w, week: weekNumber(block, w.idx), label: w.label.replace(/^Week \d+/, `Week ${weekNumber(block, w.idx)}`) });

// Move the program to the start of the given week (1-based).
function setWeek(n) {
  const p = program(), per = E.trainingDays(p).length || 1;
  state.settings.blockBump = Math.floor((n - 1) / E.MESO.length);
  state.settings.mesoStart = programSessions(p.id).length - ((n - 1) % E.MESO.length) * per;
}
const effortText = week => week.effort || (week.deload ? 'easy' : `RIR ${week.rir}`);
// Which training block the program is in, counted from where the current one began.
function blockIndex(pid = state.settings.activeProgram) {
  const p = program(pid);
  if (!p) return 0;
  if (p.cycles?.length) return Math.floor((state.cycleIdx?.[p.id] || 0) / p.cycles.length);
  const per = (E.trainingDays(p).length || 1) * E.MESO.length;
  return Math.floor(Math.max(0, programSessions(p.id).length - (state.settings.mesoStart || 0)) / per) + (state.settings.blockBump || 0);
}
// Accessories rotate each block (settings.rotate, on by default).
const blockNo = () => (state.settings.rotate === false ? 0 : blockIndex());

// A program day as it should be trained now: this cycle's version, this block's accessories, and the
// sets added or cut by recovery check-ins. Check-in changes last for the block and skip deloads.
const adjKey = (pid, dayId) => `${pid}/${dayId}`;
function dayAdj(day, week) {
  const adj = state.volAdj?.[adjKey(program().id, day.id)];
  return adj && !week.deload && checkinOn() && adj.block === blockIndex() ? adj.m : null;
}
function daySlots(day, week) {
  const slots = E.rotateSlots((day.slots || []).map(s => E.slotFor(s, week.idx)), lib(), ctx(), blockNo());
  const m = dayAdj(day, week);
  return m ? E.adjustSets(slots, lib(), m) : slots;
}
const nextIdx = (p, i) => (i + 1) % p.days.length;

// Advance the rotation past day i; moving from the last day back to the first starts the next cycle.
function advanceRotation(p, i) {
  const next = nextIdx(p, i);
  state.rotation[p.id] = next;
  if (next === 0 && p.cycles?.length) {
    state.cycleIdx = state.cycleIdx || {};
    state.cycleIdx[p.id] = (state.cycleIdx[p.id] || 0) + 1;
  }
}

const doneWork = sl => sl.log.filter(x => x.done && !x.sub && !x.warm).length;

function history(exId) {
  const out = [];
  for (let i = state.sessions.length - 1; i >= 0; i--) {
    const s = state.sessions[i];
    for (const sl of s.slots) if (sl.ex === exId) {
      const sets = sl.log.filter(x => x.done && x.r && !x.sub && !x.warm).map(x => ({ w: x.w === '' || x.w == null ? null : +x.w, r: +x.r, ...(x.rir != null && { rir: +x.rir }) }));
      if (sets.length) out.push({ date: s.date, sets, ...(E.isDeloadSession(s) && { deload: true }), ...(s.rir != null && { target: s.rir }) });
    }
  }
  return out;
}

// ---------- lift history, estimated 1RM and % table ----------
const loadStep = () => (unit() === 'kg' ? 2.5 : 5); // gym loads: nearest 5 lb / 2.5 kg
const roundLoad = w => E.roundTo(w, loadStep());
const bestSet = sets => sets.filter(x => x.w && x.r).reduce((b, x) => (!b || E.e1rm(x.w, x.r) > E.e1rm(b.w, b.r) ? x : b), null);
function liftStats(exId) {
  const hist = history(exId);
  const today = [];
  if (state.active) for (const sl of state.active.slots) if (sl.ex === exId) today.push(...sl.log.filter(x => x.done && x.w && x.r && !x.sub && !x.warm).map(x => ({ w: +x.w, r: +x.r })));
  // A deload is light on purpose, so it doesn't set the 1RM estimate.
  const useToday = today.length > 0 && !state.active.deload;
  const lastHard = hist.find(h => !h.deload) || hist[0];
  const lastSets = useToday ? today : lastHard?.sets || [];
  const top = bestSet(lastSets);
  const allTop = [lastSets, ...hist.map(h => h.sets)].map(bestSet).filter(Boolean).reduce((b, x) => (!b || E.e1rm(x.w, x.r) > E.e1rm(b.w, b.r) ? x : b), null);
  return {
    hist, today,
    e1rm: top ? E.e1rm(top.w, top.r) : 0, from: top, fromDate: useToday ? 'today' : lastHard?.date,
    best: allTop ? E.e1rm(allTop.w, allTop.r) : 0, bestFrom: allTop,
  };
}
const PCTS = [100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50];
const repsAt = p => Math.max(1, Math.round(30 * (100 / p - 1))); // Epley, inverted
const fmtDate = d => (d === 'today' ? 'today' : new Date(d + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

// Put a weight in set j and carry it to later unfinished sets that were empty or matched the old weight.
function applyWeight(i, j, w) {
  const log = state.active.slots[i].log;
  const old = log[j].w;
  log[j].w = w;
  log.forEach((x, k) => { if (k > j && !x.done && !x.warm && !x.sub && (x.w === '' || x.w == null || x.w === old)) x.w = w; });
  save({ sync: false });
}

const videoLinks = name => [
  ['Jeff Nippard', `https://www.youtube.com/results?search_query=${encodeURIComponent(name + ' Jeff Nippard')}`],
  ['Athlean-X', `https://www.youtube.com/results?search_query=${encodeURIComponent(name + ' Athlean-X')}`],
];

// ================= RIR, recovery check-in, notes, body, weekly sets =================
const rirOn = ex => state.settings.logRir !== false && E.repUnit(ex) === 'reps';
function checkinOn() { return state.settings.checkin !== false; }
const priority = () => state.settings.priority || [];
const exNote = id => state.exNotes?.[id]?.text || '';
const rirText = v => (v >= 5 ? '5+' : `${v}`);
// These techniques are taken to failure by definition, so the set is logged at 0 RIR.
const TO_FAILURE = new Set(['drop', 'mech', 'rp', 'partials', 'failure']);
const seg = (act, m, opts, val, extra = '') => `<div class="seg" role="group">${opts.map(([v, l]) => `<button data-act="${act}" data-m="${m}" data-v="${v}" ${extra} class="${val === v ? 'on' : ''}" aria-pressed="${val === v}">${l}</button>`).join('')}</div>`;

// Soreness going into today's workout. "Still sore" takes one set off that muscle, today only.
const soreMap = () => (state.sore?.date === todayISO() ? state.sore.m : {});
function withSore(slots, week) {
  const cut = checkinOn() && !week.deload ? Object.entries(soreMap()).filter(([, v]) => v === 'sore').map(([m]) => [m, -1]) : [];
  return cut.length ? E.adjustSets(slots, lib(), Object.fromEntries(cut), 'soreAdj') : slots;
}
// Ask only about muscles in today's workout that were also trained in the last 6 days.
function soreCard(slots, week) {
  if (!checkinOn() || week.deload) return '';
  const L = lib(), since = isoShift(todayISO(), -6), hit = new Set();
  state.sessions.filter(s => s.date >= since && s.date < todayISO()).forEach(s => E.directMuscles(s.slots, L, doneWork).forEach(([m]) => hit.add(m)));
  const ask = E.directMuscles(slots, L).map(([m]) => m).filter(m => hit.has(m)).slice(0, 5);
  if (!ask.length) return '';
  return `<section class="card">
    <div class="card-head"><h2>Sore from last time?</h2><span class="muted small">Optional</span></div>
    ${ask.map(m => `<div class="ask-row"><span>${MUSCLES[m]}</span>${seg('sore', m, [['fresh', 'Fresh'], ['healed', 'Just healed'], ['sore', 'Still sore']], soreMap()[m])}</div>`).join('')}
    <p class="muted small">Still sore takes one set off that muscle today.</p>
  </section>`;
}

// After a workout: how each muscle's work felt decides its sets the next time this day comes up.
function setChange(m, { pump, vol } = {}, soreness, plannedWeek) {
  let d = 0;
  if (vol === 'much') d = -1;
  else if (vol === 'easy') d = 1;
  else if (vol === 'right' && (pump === 'low' || (priority().includes(m) && soreness === 'fresh'))) d = 1;
  if (d > 0 && soreness === 'sore') d = 0;
  if (d > 0 && plannedWeek + 1 > E.weeklyTarget(m)[1]) return { d: 0, full: true };
  return { d };
}
function saveCheckin(sh) {
  const s = state.sessions.find(x => x.id === sh.id);
  const answered = Object.values(sh.fb).some(x => x.pump || x.vol);
  if (!s || (!answered && !sh.pain.length)) return '';
  s.checkin = { felt: sh.fb, pain: sh.pain, sore: sh.sore };
  s.updatedAt = Date.now();
  state.pain = state.pain || {};
  sh.exs.forEach(id => { if (sh.pain.includes(id)) state.pain[id] = s.date; else delete state.pain[id]; });
  let msg = 'Check-in saved.';
  const p = state.programs[s.programId];
  const day = p?.days.find(d => d.id === s.dayId);
  if (answered && day && checkinOn() && !s.deload) {
    const next = E.cyclesOf(p)[(s.week ?? 0) + 1];
    if (!next || next.deload) msg = 'Saved. Next week is a deload, so sets start fresh after it.';
    else {
      const week = { ...next, idx: (s.week ?? 0) + 1, custom: !!p.cycles?.length };
      const scale = hasRestDays(p) ? 7 / p.days.length : 1;
      const planned = Object.fromEntries(E.rateWeek(p.days.map(d => E.resolveSlots(daySlots(d, week), lib(), ctx())), lib(), scale).rows.map(r => [r.m, r.sets]));
      const key = adjKey(p.id, day.id), block = blockIndex(p.id);
      const old = state.volAdj?.[key];
      const m = old?.block === block ? { ...old.m } : {};
      const said = [], full = [];
      for (const [k, v] of Object.entries(sh.fb)) {
        const r = setChange(k, v, sh.sore[k], planned[k] || 0);
        if (r.full) full.push(MUSCLES[k]);
        const n = Math.max(-3, Math.min(3, (m[k] || 0) + r.d));
        if (n !== (m[k] || 0)) said.push(`${MUSCLES[k]} ${r.d > 0 ? '+1' : '−1'} set`);
        if (n) m[k] = n; else delete m[k];
      }
      state.volAdj = { ...state.volAdj, [key]: { block, m } };
      msg = said.length ? `Next ${day.name}: ${said.join(', ')}.` : full.length ? `${full.join(', ')} already at the top of the weekly range. No sets added.` : `Saved. Next ${day.name} stays the same.`;
    }
  }
  ui.preview = null;
  save();
  return msg;
}

// Hard sets actually done per muscle in the 7 days ending 7k days ago.
function setsDone(k = 0) {
  const from = isoShift(todayISO(), -7 * k - 6), to = isoShift(todayISO(), -7 * k);
  const L = lib(), total = {};
  state.sessions.filter(s => s.date >= from && s.date <= to).forEach(s => { const x = E.muscleSets(s.slots, L, doneWork); for (const m in x) total[m] = (total[m] || 0) + x[m]; });
  const rows = Object.keys(MUSCLES).filter(m => !E.NO_WEEKLY_TARGET.has(m) || total[m]).map(m => ({ m, sets: +(total[m] || 0).toFixed(1), target: E.NO_WEEKLY_TARGET.has(m) ? null : E.weeklyTarget(m) }));
  return { from, to, rows };
}
const priorityFirst = rows => [...rows.filter(r => priority().includes(r.m)), ...rows.filter(r => !priority().includes(r.m))];

const lenUnit = () => (unit() === 'kg' ? 'cm' : 'in');
// Body entries for one measure, oldest first, each with the average of the 7 days up to it.
function bodySeries(key) {
  const all = Object.entries(state.body || {}).filter(([, v]) => v[key] != null).map(([date, v]) => ({ date, t: dayNum(date), y: v[key] })).sort((a, b) => a.t - b.t);
  return all.map(e => { const w = all.filter(x => x.t <= e.t && x.t > e.t - 7); return { ...e, avg: w.reduce((n, x) => n + x.y, 0) / w.length }; });
}

// What the plates go on for an exercise: remembered once you change it.
function plateSetup(ex) {
  const saved = state.settings.plates?.ex?.[ex.id];
  return { base: saved?.base ?? E.plateBase(ex, unit()) ?? 0, sides: saved?.sides ?? 2 };
}
const plateSizes = () => state.settings.plates?.[unit()] || E.PLATES[unit()];
function rememberPlates(sh) { savePlates({ ex: { ...state.settings.plates?.ex, [sh.ex]: { base: num(sh.base) || 0, sides: sh.sides } } }); }
function savePlates(patch) { state.settings.plates = { ...state.settings.plates, ...patch }; save(); }

// ================= UI state (not persisted) =================
const ui = {
  view: 'today',
  previewDay: null, // day id override for today
  preview: null, // { dayId, profile, slots }
  build: { muscles: [...E.FOCUS.push], focus: 'push', minutes: 60, slots: null, seed: 1 },
  editDay: null,
  progressEx: null,
  sheet: null,
  showRating: true,
  rirAt: null, // the logged set waiting for its RIR
  nudge: null, // { x, w, up }: suggested load change for the sets after x
  volWeek: 0, volMuscle: null, // Progress: 7-day window and the muscle opened under it
  bodyKey: 'w',
  sessShown: 20,
  draft: null, // copy of a past workout while it is being edited
};

// ================= rest timer & wake lock =================
let timerInt = null;
let wakeLock = null;
let audioCtx = null;

// Short sounds should play like a notification, ducking music instead of stopping it.
try { if (navigator.audioSession) navigator.audioSession.type = 'transient'; } catch {}

// Three-note chime, played twice.
function chime() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    audioCtx.resume();
    const t0 = audioCtx.currentTime + 0.02;
    [0, 1.1].forEach(rep => [[660, 0], [880, 0.16], [1175, 0.32]].forEach(([f, d]) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      o.connect(g); g.connect(audioCtx.destination);
      const t = t0 + rep + d;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.6, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.start(t); o.stop(t + 0.5);
    }));
  } catch {}
  navigator.vibrate?.([300, 120, 300]);
}

// The next set to do, for the banner.
function nextSetText() {
  const a = state.active;
  if (!a) return '';
  const L = lib();
  for (const s of a.slots) {
    const j = s.log.findIndex(x => !x.done);
    if (j < 0) continue;
    const x = s.log[j];
    const what = x.sub ? (E.techOf(x.sub)?.short || 'next row') : x.warm ? 'warm-up' : `set ${workSets(s.log.slice(0, j + 1)).length}`;
    return `Next: ${L[s.ex]?.name || ''}, ${what}`;
  }
  return 'All sets done. Finish the workout.';
}

function restOver({ quiet = false } = {}) {
  if (!quiet) chime();
  const el = $('#rest-alert');
  $('#rest-alert-next').textContent = nextSetText();
  el.hidden = false;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}
function hideRestAlert() { const el = $('#rest-alert'); if (el) el.hidden = true; }

function startTimer(sec) {
  if (!state.active) return;
  state.active.timerEnd = Date.now() + sec * 1000;
  state.active.timerTotal = sec;
  hideRestAlert();
  save({ sync: false });
  // Unlock audio on iOS inside the user gesture.
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch {}
  tickTimer();
}

function tickTimer() {
  clearInterval(timerInt);
  const bar = $('#timer');
  const a = state.active;
  if (!a || !a.timerEnd) { bar.hidden = true; return; }
  bar.hidden = false;
  const draw = () => {
    const left = Math.round((a.timerEnd - Date.now()) / 1000);
    if (left <= 0) {
      // If the rest ended while the app was away (or the phone was locked), the lock-screen
      // notification already alerted, so show the banner without starting audio on resume.
      const late = Date.now() - a.timerEnd > 2000;
      bar.hidden = true;
      a.timerEnd = null;
      save({ sync: false });
      clearInterval(timerInt);
      restOver({ quiet: late });
      return;
    }
    $('#timer-time').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    $('#timer-fill').style.width = `${100 - (left / (a.timerTotal || 1)) * 100}%`;
  };
  draw();
  timerInt = setInterval(draw, 250);
}

// ---------- lock-screen rest notifications (via the Cloudflare push server) ----------
const PUSH_KEY = 'liftapp.push'; // server URL + this phone's subscription, never uploaded
const pushCfg = () => { try { return JSON.parse(localStorage.getItem(PUSH_KEY)) || {}; } catch { return {}; } };
const setPush = v => localStorage.setItem(PUSH_KEY, JSON.stringify({ ...pushCfg(), ...v }));
const pushUrl = () => (pushCfg().url || '').replace(/\/+$/, '');
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));

async function enablePush() {
  if (!pushUrl()) throw new Error('Paste the push server address first.');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Notifications only work from the Home Screen app (iOS 16.4 or later). Open Lift from its Home Screen icon.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are turned off for Lift. Turn them on in iPhone Settings → Notifications → Lift.');
  const res = await fetch(pushUrl() + '/key');
  if (!res.ok) throw new Error(`Push server error ${res.status}. Check the address.`);
  const { key } = await res.json();
  const reg = await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(key) });
  setPush({ sub: sub.toJSON(), on: true });
}
function pushPost(path, body) {
  return fetch(pushUrl() + path, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
// Hand the rest timer to the server when the app goes to the background; take it back on return.
function pushOnHide() {
  const c = pushCfg();
  const end = state.active?.timerEnd;
  if (!c.on || !c.sub || !end || end - Date.now() < 3000) return;
  pushPost('/schedule', { sub: c.sub, at: end }).catch(() => {});
  c.pending = true; setPush({ pending: true });
}
function pushOnShow() {
  const c = pushCfg();
  if (!c.on || !c.sub || !c.pending) return;
  setPush({ pending: false });
  pushPost('/cancel', { endpoint: c.sub.endpoint }).catch(() => {});
}
document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? pushOnHide() : pushOnShow()));
window.addEventListener('pagehide', pushOnHide);

// Live workout clock (elapsed since Start), always on screen during a workout.
const fmtClock = ms => { const t = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60; return `${h ? h + ':' + String(m).padStart(2, '0') : m}:${String(sec).padStart(2, '0')}`; };
function tickClock() {
  const el = $('#clock');
  if (!state.active) { el.hidden = true; return; }
  el.hidden = false;
  const t = fmtClock(Date.now() - state.active.startedAt);
  el.textContent = '⏱ ' + t;
  const h = document.getElementById('elapsed');
  if (h) h.textContent = t;
}
setInterval(tickClock, 1000);

async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  // Give iOS a moment to finish bringing the app back (e.g. from a notification tap) first.
  if (document.visibilityState === 'visible') setTimeout(() => { if (state.active) keepAwake(true); tickTimer(); }, 300);
});

// ================= shared components =================
function ratingCard(r, { title = 'Workout rating', compact = false } = {}) {
  const bar = (label, v, hint) => `
    <div class="metric">
      <div class="metric-top"><span>${label}</span><b>${v}</b></div>
      <div class="meter"><i style="width:${v}%"></i></div>
      ${compact ? '' : `<div class="hint">${hint}</div>`}
    </div>`;
  const muscles = r.perMuscle.map(p => {
    const [lo, hi] = p.target;
    const max = Math.max(hi * 1.3, p.sets);
    const status = p.sets < lo ? ['Low', 'st-low', '▼'] : p.sets > hi ? ['High', 'st-high', '▲'] : ['On target', 'st-ok', '●'];
    return `
      <div class="mrow">
        <span class="mname">${MUSCLES[p.m]}</span>
        <div class="mbar"><span class="band" style="left:${(lo / max) * 100}%;width:${((hi - lo) / max) * 100}%"></span><i style="width:${(p.sets / max) * 100}%"></i></div>
        <span class="mval">${p.sets}</span>
        <span class="mstat ${status[1]}">${status[2]} ${status[0]}</span>
      </div>`;
  }).join('');
  return `
  <section class="card rating">
    <div class="rating-head">
      <div class="grade ${gradeClass(r.grade)}">${r.grade}</div>
      <div>
        <div class="eyebrow">${title}</div>
        <div class="score">${r.overall}<small>/100</small></div>
        <div class="muted">~${r.minutes} min</div>
      </div>
    </div>
    ${bar('Muscle coverage', r.coverage, 'Effective sets per target muscle vs. a per-session range')}
    ${bar('Lengthened bias', r.lengthened, 'How much load lands at long muscle lengths')}
    ${bar('Stimulus / fatigue', r.sfr, 'Growth stimulus relative to systemic and joint cost')}
    ${muscles ? `<div class="mlist"><div class="eyebrow">Sets per muscle <span class="muted">(shaded = target range)</span></div>${muscles}</div>` : ''}
    ${!compact && r.notes.length ? `<ul class="notes">${r.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
  </section>`;
}

const ALL_SETS_TECH = new Set(['eccentric', 'pause', 'onehalf']);
const restText = s => (s.rest ? `${s.rest}s rest` : 'no rest, go to next');
// ---------- supersets and circuits ----------
// Consecutive slots whose group labels share a prefix ("A1", "A2" or "Abs 1", "Abs 2"...) form one block.
const groupKey = g => String(g || '').replace(/\s*\d+$/, '').trim();
const groupColor = k => (/^abs?$/i.test(k) ? 'g-abs' : `g-${(k.toUpperCase().charCodeAt(0) - 65) % 4}`);
function groupInfo(slots, i) {
  const k = groupKey(slots[i]?.group);
  if (!k) return null;
  let a = i, b = i;
  while (a > 0 && groupKey(slots[a - 1].group) === k) a--;
  while (b < slots.length - 1 && groupKey(slots[b + 1].group) === k) b++;
  if (a === b) return null; // a lone labeled slot is not a block
  const size = b - a + 1;
  const isAbs = /^abs?$/i.test(k);
  return {
    key: k, first: a, last: b, size, color: groupColor(k),
    circuit: size >= 3 || isAbs,
    name: isAbs ? 'Ab circuit' : size >= 3 ? `Circuit ${k}` : `Superset ${k}`,
    rounds: Math.max(...slots.slice(a, b + 1).map(x => x.sets || (x.log ? workSets(x.log).length : 0))),
    rest: slots[b].rest,
  };
}
const groupTag = s => (s.group ? `<span class="chip grp ${groupColor(groupKey(s.group))}">${esc(s.group)}</span> ` : '');
function groupHead(g, slots, tag = 'li') {
  if (!g) return '';
  const how = g.circuit
    ? `${g.size} exercises back to back · ${g.rounds} round${g.rounds > 1 ? 's' : ''} · ${g.rest ? `${g.rest}s` : 'no'} rest between rounds`
    : `Alternate ${slots[g.first].group} and ${slots[g.last].group} · rest ${g.rest ? `${g.rest}s` : 'none'} after ${slots[g.last].group}`;
  let prog = '';
  if (slots[g.first].log) {
    const done = Math.min(...slots.slice(g.first, g.last + 1).map(x => workSets(x.log).filter(y => y.done).length));
    prog = done >= g.rounds ? '<span class="grp-prog done">Done</span>' : `<span class="grp-prog">Round ${done + 1} of ${g.rounds}</span>`;
  }
  return `<${tag} class="grp-head ${g.color}"><div><b>${g.circuit ? '⟳' : '⇄'} ${esc(g.name)}</b>${prog}</div><span>${how}</span></${tag}>`;
}
const grpClass = (g, i) => (g ? `in-grp ${g.color} ${i === g.first ? 'grp-first' : ''} ${i === g.last ? 'grp-last' : ''}` : '');
// Technique and coaching cues carried over from an imported program.
function slotExtras(s) {
  const T = E.techOf(s.intensity?.t);
  const tech = s.tech ? `<div class="tech">◆ ${esc(s.tech)}</div>` : T ? `<div class="tech">◆ ${esc(T.label)} (${s.intensity.on === 'all' ? 'all sets' : s.intensity.on === 'first' ? 'first set' : 'last set'})</div>` : '';
  const note = s.note ? `<details class="cue"><summary>Cues</summary><p>${esc(s.note)}</p></details>` : '';
  return tech + note;
}

// Why a day has more or fewer sets than the program says.
const setWord = n => `${n > 0 ? '+' : '−'}${Math.abs(n)} set${Math.abs(n) > 1 ? 's' : ''}`;
const adjText = s => (s.adj ? `<div class="subbed">${setWord(s.adj)} from your check-ins</div>` : '') + (s.soreAdj ? `<div class="subbed">${setWord(s.soreAdj)} today: still sore</div>` : '');

// ---------- deload week ----------
// The list as it will be done in a deload: the sets, reps and weights the workout will start with.
const deloadList = (slots, week) => slots.map(s => {
  const ex = lib()[s.ex];
  if (!ex) return s;
  const g = E.suggest(ex, s, history(s.ex), week, { unit: unit() });
  return { ...s, sets: g.sets, reps: [s.reps[0], s.reps[0]], load: g.weight };
});
function deloadSteps(week) {
  const li = (k, v) => `<li><b>${k}</b> ${v}</li>`;
  return `<ul class="steps">
    ${week.custom ? li('Sets:', 'do the sets listed. Your program sets the deload amount.') : li('Sets:', 'half your usual. The list already shows the right number.')}
    ${li('Weight:', 'about 90% of your last hard week. The app fills it in.')}
    ${li('Reps:', 'stop at the number shown, with at least 4 left in the tank.')}
    ${li('Skip:', 'drop sets, myo-reps, partials, sets to failure and extra sets.')}
    ${li('If it feels easy:', 'good. Leave the weight and reps alone.')}
    ${li('If a joint hurts:', 'swap the exercise or leave it out.')}
  </ul>`;
}
function deloadCard(p, week, slots) {
  const per = E.trainingDays(p).length || 1;
  const at = week.custom ? '' : `Workout ${(Math.max(0, programSessions(p.id).length - (state.settings.mesoStart || 0)) % per) + 1} of ${per}`;
  const after = !week.custom ? 'Then a new block starts at 3 RIR, using the weights from your last hard week. The light weights this week won’t lower them.' : 'The light weights this week won’t lower your later weights.';
  return `<section class="card deload">
    <div class="card-head"><h2>Deload week: take it easy</h2><span class="muted small">${at}</span></div>
    <p>An easy week on purpose, so you recover before the next hard one. About ${E.estimateMinutes(slots, lib())} min today.</p>
    ${deloadSteps(week)}
    <p class="muted small">${after}</p>
  </section>`;
}

// Editable slot list used by Today preview, Build and Program editor.
function slotList(slots, where, { editable = true } = {}) {
  const L = lib();
  return `<ol class="slots">${slots.map((s, i) => {
    const ex = L[s.ex];
    if (!ex) return `<li class="slot missing"><div class="slot-main"><b>Unknown exercise: ${esc(s.ex)}</b></div>
      <div class="slot-actions"><button class="btn sm" data-act="swap" data-where="${where}" data-i="${i}">Choose</button><button class="btn sm ghost" data-act="remove-slot" data-where="${where}" data-i="${i}">Remove</button></div></li>`;
    const er = E.rateExercise(ex);
    const u = E.repLabel(ex);
    const sub = s.subbedFrom ? `<div class="subbed">↺ Swapped from ${esc(L[s.subbedFrom]?.name || s.subbedFrom)}</div>` : '';
    const miss = s.missing ? `<div class="subbed warn">No equipment match in this profile</div>` : '';
    const g = groupInfo(slots, i);
    return `${g && i === g.first ? groupHead(g, slots) : ''}<li class="slot ${grpClass(g, i)}">
      <div class="slot-main">
        <div class="slot-title">${groupTag(s)}<span class="chip ${gradeClass(er.grade)}">${er.grade}</span> <b>${esc(ex.name)}</b></div>
        <div class="slot-meta">
          ${editable ? `
          <span class="stepper"><button data-act="sets" data-d="-1" data-where="${where}" data-i="${i}" aria-label="Fewer sets">−</button>${s.sets} sets<button data-act="sets" data-d="1" data-where="${where}" data-i="${i}" aria-label="More sets">+</button></span>
          <span class="reps"><input inputmode="numeric" data-field="rlo" data-where="${where}" data-i="${i}" value="${s.reps[0]}">–<input inputmode="numeric" data-field="rhi" data-where="${where}" data-i="${i}" value="${s.reps[1]}"> ${esc(u)}</span>
          <span class="reps"><input inputmode="numeric" data-field="rest" data-where="${where}" data-i="${i}" value="${s.rest}">s rest</span>
          <label class="reps">Technique <select data-field="intensity" data-where="${where}" data-i="${i}">
            <option value="">None</option>
            ${Object.entries(E.TECHNIQUES).map(([k, T]) => `<option value="${k}" ${s.intensity?.t === k ? 'selected' : ''}>${esc(T.label)}${ALL_SETS_TECH.has(k) ? ' (all sets)' : ' (last set)'}</option>`).join('')}
          </select></label>`
          : `<span>${s.sets} × ${E.fmtRange(s.reps)} ${esc(u)}</span>${s.load ? `<span>${fmtW(s.load)} ${unit()}</span>` : ''}<span>${restText(s)}</span>`}
        </div>
        <div class="slot-tags">${esc(PATTERNS[ex.pattern] || ex.pattern)} · ${Object.entries(ex.muscles).filter(([, w]) => w >= 1).map(([m]) => MUSCLES[m]).join(', ')}</div>
        ${slotExtras(s)}
        ${editable && s.byCycle ? '<div class="subbed">This exercise changes by cycle. Edits apply to the cycle shown.</div>' : ''}
        ${sub}${miss}${adjText(s)}
        ${exNote(ex.id) ? `<div class="ex-note">✎ ${esc(exNote(ex.id))}</div>` : ''}
        ${state.pain?.[ex.id] ? `<div class="subbed warn">Hurt on ${esc(fmtDate(state.pain[ex.id]))}. Swap it, or keep it at the same weight.</div>` : ''}
      </div>
      <div class="slot-actions">
        <button class="btn sm" data-act="swap" data-where="${where}" data-i="${i}">Swap</button>
        <button class="btn sm" data-act="taken" data-where="${where}" data-i="${i}" title="Machine busy: auto-substitute">Taken</button>
        <button class="btn sm ghost" data-act="lift" data-ex="${ex.id}">History</button>
        <button class="btn sm ghost" data-act="video" data-ex="${ex.id}">Form</button>
        ${editable ? `<button class="icon" data-act="up" data-where="${where}" data-i="${i}" aria-label="Move up">↑</button>
        <button class="icon" data-act="remove-slot" data-where="${where}" data-i="${i}" aria-label="Remove">✕</button>` : ''}
      </div>
    </li>`;
  }).join('')}</ol>
  <button class="btn block ghost" data-act="add-ex" data-where="${where}">+ Add exercise</button>`;
}

function getSlots(where) {
  if (where === 'active') return state.active?.slots;
  if (where === 'session') return ui.draft?.slots;
  if (where === 'preview') return ui.preview?.slots;
  if (where === 'build') return ui.build.slots;
  if (where.startsWith('day:')) return program().days[+where.slice(4)]?.slots;
  return null;
}
// In the program editor, a slot with per-cycle overrides is edited for the current cycle.
function editTarget(where, i, key) {
  const s = getSlots(where)[i];
  if (where.startsWith('day:') && s.byCycle) {
    const o = s.byCycle[currentWeek().idx];
    if (o && o[key] != null) return o;
  }
  return s;
}
function persistFor(where) {
  if (where === 'active' || where.startsWith('day:')) save({ sync: where !== 'active' });
}
function usedIds(where) { return new Set((getSlots(where) || []).map(s => s.ex)); }

// Names for the Today / Tomorrow strip. Tomorrow assumes today's workout gets done.
function todayTomorrow(p, rot, doneToday) {
  const tmrw = new Date(); tmrw.setDate(tmrw.getDate() + 1);
  const weekdayRest = d => !hasRestDays(p) && state.settings.restDays.includes(d.getDay());
  let today, nextI;
  if (doneToday.length) { today = doneToday.map(x => x.name).join(', '); nextI = rot; }
  else if (state.restOn === todayISO() || weekdayRest(new Date())) { today = 'Rest day'; nextI = rot; }
  else { today = p.days[rot].name; nextI = nextIdx(p, rot); }
  const tomorrow = weekdayRest(tmrw) ? 'Rest day' : p.days[nextI].name;
  return { today, tomorrow, done: doneToday.length > 0 };
}

// ================= views =================
function viewToday() {
  if (state.active) return viewActive();
  const p = program();
  const L = lib();
  if (catchUpRest(p)) { ui.preview = null; save(); }
  const rot = (state.rotation[p.id] || 0) % p.days.length;
  const dayIdx = ui.previewDay != null ? p.days.findIndex(d => d.id === ui.previewDay) : rot;
  const day = p.days[dayIdx] || p.days[0];
  const week = currentWeek();
  // Programs with rest days in their rotation ignore the weekday rest-day setting.
  const programRest = E.isRestDay(day) && ui.previewDay == null;
  const weekdayRest = !hasRestDays(p) && state.settings.restDays.includes(new Date().getDay()) && ui.previewDay == null;
  const doneToday = state.sessions.filter(s => s.date === todayISO());
  // "Rest today" moves today to a rest day; the rotation stays put, so every workout shifts back a day.
  const manualRest = state.restOn === todayISO() && ui.previewDay == null && !doneToday.length && !E.isRestDay(day);
  const isRest = programRest || weekdayRest || manualRest;
  // Next training day after a rest day, for the "train anyway" button.
  let nextTrain = day;
  if (E.isRestDay(day)) { let k = dayIdx; for (let g = 0; g < p.days.length && E.isRestDay(p.days[k]); g++) k = nextIdx(p, k); nextTrain = p.days[k]; }

  if (!E.isRestDay(day) && (!ui.preview || ui.preview.dayId !== day.id || ui.preview.profile !== state.settings.activeProfile || ui.preview.programId !== p.id || ui.preview.cycle !== week.idx)) {
    ui.preview = { dayId: day.id, programId: p.id, profile: state.settings.activeProfile, cycle: week.idx, slots: E.resolveSlots(daySlots(day, week), L, ctx()) };
  }
  const shown = E.isRestDay(day) ? null : week.deload ? deloadList(ui.preview.slots, week) : withSore(ui.preview.slots, week);
  const r = shown && E.rateSession(shown, L, focusMuscles(day));
  const subs = r ? ui.preview.slots.filter(s => s.subbedFrom).length : 0;
  const pos = hasRestDays(p) || p.cycles?.length ? `Day ${dayIdx + 1} of ${p.days.length}` : '';
  const tt = todayTomorrow(p, rot, doneToday);

  return `
  <header class="page-head">
    <div class="eyebrow">${doneToday.length && ui.previewDay == null ? (tt.tomorrow === 'Rest day' ? 'Next workout' : "Tomorrow's workout") : new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</div>
    <h1>${isRest ? (programRest ? esc(day.name) : 'Rest day') : esc(day.name)}</h1>
    <div class="head-meta">
      <span class="pill">${esc(p.name)}</span>
      <span class="pill ${week.deload ? 'pill-warn' : ''}">${esc(week.label)}</span>
      ${pos ? `<span class="pill">${pos}</span>` : ''}
      <button class="pill pill-btn" data-act="sheet-profile">⚙ ${esc(profile().name)}</button>
    </div>
  </header>
  <div class="tt-strip">
    <div class="tt ${tt.done ? 'tt-done' : ''}"><span class="eyebrow">Today</span><b>${tt.done ? '✓ ' : ''}${esc(tt.today)}</b></div>
    <div class="tt"><span class="eyebrow">Tomorrow</span><b>${esc(tt.tomorrow)}</b></div>
  </div>
  ${week.done ? `<div class="banner ok">✓ All ${week.total} cycles of this program are complete. Showing the last cycle.</div>` : ''}
  ${manualRest ? `<div class="card"><p>Today is a rest day. Your workouts moved back a day, so <b>${esc(day.name)}</b> is tomorrow.</p>
    <div class="row-btns"><button class="btn" data-act="rest-undo">Undo, train today</button></div></div>` : isRest ? `<div class="card"><p>${programRest ? 'Rest day in the program rotation.' : 'Today is a scheduled rest day.'} Next training day is <b>${esc(nextTrain.name)}</b>.</p>
    <div class="row-btns">
      ${programRest ? `<button class="btn primary" data-act="rest-done" data-i="${dayIdx}">Rest done, move to next day</button>` : ''}
      <button class="btn" data-act="pick-day" data-id="${nextTrain.id}">Train ${esc(nextTrain.name)} today</button>
    </div>
    ${programRest ? '<p class="muted small">Rest days pass on their own: tomorrow moves to the next day unless you train today.</p>' : ''}</div>` : `
  ${subs ? `<div class="banner">↺ ${subs} exercise${subs > 1 ? 's' : ''} auto-substituted for ${esc(profile().name)}</div>` : ''}
  ${week.deload ? deloadCard(p, week, shown) : ratingCard(r)}
  ${doneToday.length ? '' : soreCard(ui.preview.slots, week)}
  <section class="card">
    <div class="card-head"><h2>Exercises</h2><span class="muted">${shown.reduce((a, s) => a + s.sets, 0)} sets · ${esc(effortText(week))}</span></div>
    ${slotList(shown, 'preview', { editable: false })}
  </section>
  <button class="btn primary block big" data-act="start">Start workout</button>
  ${dayIdx !== rot ? `<button class="btn block" data-act="set-next" data-i="${dayIdx}">Jump to ${esc(day.name)} and continue from here</button>
  <p class="muted small">Makes this your next workout without logging anything.</p>` : ''}
  ${!doneToday.length && ui.previewDay == null ? '<button class="btn block ghost" data-act="rest-today">Make today a rest day</button>' : ''}`}
  <section class="card">
    <div class="card-head"><h2>Pick a different day</h2></div>
    <div class="chips">${p.days.map((d, i) => E.isRestDay(d) ? '' : `<button class="chip-btn ${d.id === day.id && !isRest ? 'on' : ''}" data-act="pick-day" data-id="${d.id}">${esc(d.name)}${i === rot ? ' ·next' : ''}</button>`).join('')}</div>
  </section>`;
}

function viewActive() {
  const a = state.active;
  const L = lib();
  const week = currentWeek(a.programId);
  const r = E.rateSession(a.slots.map(s => ({ ...s, sets: workSets(s.log).length })), L, a.focus);
  const doneSets = a.slots.reduce((n, s) => n + workSets(s.log).filter(x => x.done).length, 0);
  const totalSets = a.slots.reduce((n, s) => n + workSets(s.log).length, 0);

  const cards = a.slots.map((s, i) => {
    const ex = L[s.ex];
    if (!ex) return '';
    const er = E.rateExercise(ex);
    const u = E.repLabel(ex);
    const workW = s.log.find(x => !x.warm && !x.sub && x.w !== '' && x.w != null)?.w || s.suggest?.weight;
    const wu = E.warmups(ex, +workW);
    const allDone = s.log.length && s.log.every(x => x.done);
    const withRir = rirOn(ex);
    const goal = E.rirTarget(week);
    const moreSets = j => s.log.slice(j + 1).some(y => !y.done && !y.warm && !y.sub);
    let n = 0;
    const g = groupInfo(a.slots, i);
    return `${g && i === g.first ? groupHead(g, a.slots, 'div') : ''}
    <section class="card ex-card ${allDone ? 'done' : ''} ${grpClass(g, i)}" id="ex-${i}">
      <div class="ex-head">
        <div>
          <div class="slot-title">${groupTag(s)}<span class="chip ${gradeClass(er.grade)}">${er.grade}</span> <b>${esc(ex.name)}</b></div>
          <div class="muted">${week.deload ? s.reps[0] : E.fmtRange(s.reps)} ${esc(u)} · <button class="rest-btn" data-act="rest-edit" data-i="${i}" aria-label="Change rest time">⏱ ${restText(s)}</button> · ${esc(effortText(week))}</div>
          ${slotExtras(s)}
          ${s.subbedFrom ? `<div class="subbed">↺ Swapped from ${esc(L[s.subbedFrom]?.name || s.subbedFrom)}</div>` : ''}${adjText(s)}
        </div>
        <button class="icon" data-act="ex-menu" data-i="${i}" aria-label="Exercise options">⋯</button>
      </div>
      ${exNote(s.ex) ? `<button class="ex-note" data-act="ex-note" data-ex="${s.ex}">✎ ${esc(exNote(s.ex))}</button>` : ''}
      ${s.suggest?.note ? `<div class="suggest">↗ ${esc(s.suggest.note)}</div>` : ''}
      ${wu.length ? `<div class="warmup"><span>Warm-up</span>${wu.map(w => `<b>${fmtW(w.w)}×${w.r}</b>`).join('')}</div>` : ''}
      <div class="sets ${withRir ? 'with-rir' : ''}">
        <div class="set-row head"><span>Set</span><span>${unit()}</span><span>${esc(u[0].toUpperCase() + u.slice(1))}</span>${withRir ? '<span>RIR</span>' : ''}<span></span></div>
        ${s.log.map((x, j) => {
          const T = E.techOf(x.sub || x.t);
          const label = x.sub ? `<span class="set-n sub" title="${esc(T?.label || '')}" aria-label="${esc(T?.label || '')}"><i>↳</i>${esc(T?.tag || x.sub)}</span>`
            : x.warm ? `<button class="set-n tap warm" data-act="set-tech" data-i="${i}" data-j="${j}" aria-label="Warm-up set options">W</button>`
            : `<button class="set-n tap ${x.t ? 'has-t' : ''}" data-act="set-tech" data-i="${i}" data-j="${j}" aria-label="Set ${n + 1} options">${++n}</button>`;
          const wIdx = x.warm ? s.log.slice(0, j).filter(y => y.warm).length : -1;
          const rph = x.sub ? (T?.reps ?? T?.hint ?? '') : x.warm ? (wu[wIdx]?.r ?? '') : (s.suggest?.reps ?? '');
          return `
        <div class="set-row ${x.done ? 'is-done' : ''} ${x.sub ? 'sub-row' : ''} ${x.warm ? 'warm-row' : ''}">
          ${label}
          <input inputmode="decimal" data-field="w" data-i="${i}" data-j="${j}" value="${x.w ?? ''}" placeholder="${x.sub ? '' : x.warm ? (wu[wIdx]?.w ?? '') : s.suggest?.weight ?? '—'}">
          <input inputmode="numeric" data-field="r" data-i="${i}" data-j="${j}" value="${x.r ?? ''}" placeholder="${rph}">
          ${!withRir ? '' : x.sub || x.warm ? '<span></span>' : `<button class="rir ${x.rir != null ? 'on' : ''}" data-act="rir-open" data-i="${i}" data-j="${j}" aria-label="Reps in reserve">${x.rir != null ? rirText(x.rir) : goal == null ? '–' : esc(week.rir ?? `${+goal.toFixed(1)}`)}</button>`}
          <button class="check ${x.done ? 'on' : ''}" data-act="done" data-i="${i}" data-j="${j}" aria-label="Complete set">✓</button>
        </div>${ui.rirAt === x ? `<div class="rir-strip"><span>Reps left in the tank?</span><div>${[0, 1, 2, 3, 4, 5].map(v => `<button data-act="rir-set" data-i="${i}" data-j="${j}" data-v="${v}" class="${x.rir === v ? 'on' : ''}">${rirText(v)}</button>`).join('')}</div></div>` : ''}${ui.nudge?.x === x && moreSets(j) ? `<button class="nudge" data-act="nudge" data-i="${i}" data-j="${j}">${ui.nudge.up ? 'Easier' : 'Harder'} than planned. <b>Use ${fmtW(ui.nudge.w)} ${unit()} for the next sets</b></button>` : ''}${!x.sub && T ? `<div class="set-tech"><span class="chip grp">${esc(T.short)}</span> <span class="muted">${esc(x.t === 'drop' ? `Strip ~${x.pct || T.pct}% and go again, no rest.` : T.desc)}${T.sub && !s.log[j + 1]?.sub ? ' <b>Check this set off and a row opens below to log it.</b>' : ''}</span></div>` : ''}${x.sub && !s.log[j + 1]?.sub ? (() => { let m = j; while (m > 0 && s.log[m].sub) m--; return `<div class="tech-add-row"><button class="btn sm ghost" data-act="tech-add" data-i="${i}" data-j="${m}">+ ${esc(moreLabel(x.sub))}</button></div>`; })() : ''}`;
        }).join('')}
      </div>
      <p class="muted small set-hint">Tap a set number to make it a warm-up or add a drop set, myo-reps, rest-pause and more.</p>
      <div class="row-btns">
        <button class="btn sm ghost" data-act="lift" data-ex="${s.ex}" data-i="${i}">History · % 1RM</button>
        ${E.plateBase(ex) != null ? `<button class="btn sm ghost" data-act="plates" data-ex="${s.ex}" data-i="${i}">Plates</button>` : ''}
        ${exNote(s.ex) ? '' : `<button class="btn sm ghost" data-act="ex-note" data-ex="${s.ex}">+ Note</button>`}
        <button class="btn sm ghost" data-act="add-warm" data-i="${i}">+ Warm-up</button>
        ${(() => { const t = extraSetTech(s); return t.T ? `<button class="btn sm ghost" data-act="add-set" data-i="${i}">+ ${esc(t.row ? moreLabel(s.log[t.j].t) : `${t.T.short} set`)}</button><button class="btn sm ghost" data-act="add-set" data-plain="1" data-i="${i}">+ Set</button>` : `<button class="btn sm ghost" data-act="add-set" data-i="${i}">+ Set</button>`; })()}
        <button class="btn sm ghost" data-act="del-set" data-i="${i}">− Set</button>
        <button class="btn sm" data-act="taken" data-where="active" data-i="${i}">Taken</button>
        <button class="btn sm" data-act="swap" data-where="active" data-i="${i}">Swap</button>
      </div>
    </section>`;
  }).join('');

  return `
  <header class="page-head">
    <div class="eyebrow">In progress · <span id="elapsed">${fmtClock(Date.now() - a.startedAt)}</span> · ${doneSets}/${totalSets} sets</div>
    <h1>${esc(a.name)}</h1>
    <div class="head-meta"><span class="pill ${week.deload ? 'pill-warn' : ''}">${esc(week.label)}</span><span class="pill">${esc(state.profiles[a.profile]?.name || '')}</span></div>
    <div class="progress"><i style="width:${totalSets ? (doneSets / totalSets) * 100 : 0}%"></i></div>
  </header>
  ${week.deload ? `<details class="card deload"><summary>Deload week: how to do it</summary>${deloadSteps(week)}</details>` : `<button class="btn block ghost sm" data-act="toggle-rating">${ui.showRating ? 'Hide' : 'Show'} rating · ${r.grade} (${r.overall})</button>
  ${ui.showRating ? ratingCard(r, { compact: true }) : ''}`}
  ${cards}
  <button class="btn block ghost" data-act="add-ex" data-where="active">+ Add exercise</button>
  <label class="field">Workout notes <textarea class="full" rows="2" data-field="wnote" placeholder="Sleep, energy, anything worth remembering">${esc(a.note || '')}</textarea></label>
  <button class="btn primary block big" data-act="finish">Finish workout</button>
  <button class="btn block danger-ghost" data-act="discard">Discard workout</button>`;
}

function viewBuild() {
  const b = ui.build;
  const L = lib();
  const r = b.slots ? E.rateSession(b.slots, L, b.muscles) : null;
  return `
  <header class="page-head"><div class="eyebrow">Curate on the fly</div><h1>Build a workout</h1>
    <div class="head-meta"><button class="pill pill-btn" data-act="sheet-profile">⚙ ${esc(profile().name)}</button></div></header>
  <section class="card">
    <div class="eyebrow">Focus</div>
    <div class="chips">${Object.entries(E.FOCUS_LABEL).map(([k, v]) => `<button class="chip-btn ${b.focus === k ? 'on' : ''}" data-act="b-focus" data-k="${k}">${v}</button>`).join('')}</div>
    <div class="eyebrow mt">Target muscles</div>
    <div class="chips">${Object.entries(MUSCLES).filter(([m]) => m !== 'lower_back').map(([m, n]) => `<button class="chip-btn ${b.muscles.includes(m) ? 'on' : ''}" data-act="b-muscle" data-m="${m}">${n}</button>`).join('')}</div>
    <div class="eyebrow mt">Time cap</div>
    <div class="chips">${[30, 45, 60, 75, 90].map(m => `<button class="chip-btn ${b.minutes === m ? 'on' : ''}" data-act="b-min" data-m="${m}">${m} min</button>`).join('')}</div>
    <button class="btn primary block mt" data-act="b-gen">${b.slots ? 'Regenerate' : 'Generate workout'}</button>
  </section>
  ${b.slots ? `
    ${ratingCard(r)}
    <section class="card"><div class="card-head"><h2>Exercises</h2></div>${slotList(b.slots, 'build')}</section>
    <button class="btn primary block big" data-act="b-start">Start this workout</button>
    <button class="btn block" data-act="b-save">Save as a day in “${esc(program().name)}”</button>` : ''}`;
}

// Sets per muscle against the weekly range. Priority muscles come first, marked with a star.
function weekChart(rows, { act = '', open = null, under = () => '' } = {}) {
  const max = Math.max(26, ...rows.map(r => r.sets));
  return priorityFirst(rows).map(r => {
    const [lo, hi] = r.target || [0, 0];
    const st = !r.target ? ['', ''] : r.sets < lo ? ['▼ Low', 'st-low'] : r.sets > hi ? ['▲ High', 'st-high'] : ['● OK', 'st-ok'];
    return `<div class="mrow ${act ? 'tap' : ''}" ${act ? `data-act="${act}" data-m="${r.m}" role="button" tabindex="0"` : ''} title="${MUSCLES[r.m]}: ${r.sets} sets/week${r.target ? ` (target ${lo}–${hi})` : ''}">
      <span class="mname">${priority().includes(r.m) ? '<i class="star" aria-label="Priority">★</i> ' : ''}${MUSCLES[r.m]}</span>
      <div class="mbar">${r.target ? `<span class="band" style="left:${(lo / max) * 100}%;width:${((hi - lo) / max) * 100}%"></span>` : ''}<i style="width:${(r.sets / max) * 100}%"></i></div>
      <span class="mval">${r.sets}</span><span class="mstat ${st[1]}">${st[0]}</span></div>${open === r.m ? under(r) : ''}`;
  }).join('');
}

function viewProgram() {
  const p = program();
  const L = lib();
  const week = currentWeek();
  const resolved = p.days.map(d => E.resolveSlots(daySlots(d, week), L, ctx()));
  // A rotation longer or shorter than 7 days is scaled to sets per 7 days.
  const scale = hasRestDays(p) ? 7 / p.days.length : 1;
  const wk = E.rateWeek(resolved, L, scale);
  const rot = (state.rotation[p.id] || 0) % p.days.length;
  const cycles = E.cyclesOf(p);
  return `
  <header class="page-head"><div class="eyebrow">Program</div><h1>${esc(p.name)}</h1>
    <div class="head-meta">
      <select class="pill" data-field="program-select">${Object.values(state.programs).map(x => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <span class="pill">${esc(week.label)}</span>
    </div></header>
  ${p.cycles?.length ? '' : `<section class="card">
    <label class="field">Current week <select data-field="week-select">${Array.from({ length: Math.max(20, week.week + 10) }, (_, i) => {
      const w = numberedWeek({ ...E.MESO[i % E.MESO.length], idx: i % E.MESO.length }, Math.floor(i / E.MESO.length));
      return `<option value="${w.week}" ${w.week === week.week ? 'selected' : ''}>${esc(w.label)}</option>`;
    }).join('')}</select></label>
  </section>`}
  ${p.cycles?.length || hasRestDays(p) ? `<section class="card">
    <div class="card-head"><h2>Schedule</h2><span class="muted">${p.days.length}-day rotation${p.cycles?.length ? ` · ${p.cycles.length} cycles` : ''}</span></div>
    <p class="muted small">The next workout only moves forward when you finish one. Miss a day and the same workout is waiting when you come back. Rest days pass on their own after a day without training.</p>
    ${p.cycles?.length ? `<label class="field">Current cycle <select data-field="cycle-select">${p.cycles.map((c, i) => `<option value="${i}" ${i === week.idx ? 'selected' : ''}>${esc(c.label || `Cycle ${i + 1}`)}</option>`).join('')}</select></label>` : ''}
    ${p.cycles?.length ? `<div class="eyebrow mt">Cycles</div><ol class="cycle-list">${p.cycles.map((c, i) => `<li class="${i === week.idx ? 'on' : ''} ${c.deload ? 'deload' : ''}">${esc(c.label || `Cycle ${i + 1}`)}${c.effort ? ` <span class="muted">· ${esc(c.effort)}</span>` : ''}</li>`).join('')}</ol>` : ''}
  </section>` : ''}
  <section class="card rating">
    <div class="rating-head"><div class="grade ${gradeClass(wk.grade)}">${wk.grade}</div>
      <div><div class="eyebrow">Weekly volume rating</div><div class="score">${wk.score}<small>/100</small></div><div class="muted">With ${esc(profile().name)} equipment${scale !== 1 ? ` · ${p.days.length}-day cycle scaled to 7 days` : ''}${cycles !== E.MESO ? ` · ${esc(week.label)}` : ''}</div></div></div>
    <div class="mlist"><div class="eyebrow">Hard sets per muscle per week <span class="muted">(shaded = target range)</span></div>${weekChart(wk.rows)}</div>
  </section>
  ${p.days.map((d, i) => {
    const open = ui.editDay === i;
    if (E.isRestDay(d)) return `<section class="card day rest-day">
      <div class="day-head static"><span class="grade sm rest">—</span><span class="day-name"><b>${esc(d.name)}</b><span class="muted">Rest${i === rot ? ' · next up' : ''}</span></span>
      <button class="icon" data-act="del-day" data-i="${i}" aria-label="Remove rest day">✕</button></div></section>`;
    const r = E.rateSession(resolved[i], L, focusMuscles(d));
    return `<section class="card day ${open ? 'open' : ''}">
      <button class="day-head" data-act="edit-day" data-i="${i}">
        <span class="grade sm ${gradeClass(r.grade)}">${r.grade}</span>
        <span class="day-name"><b>${esc(d.name)}</b><span class="muted">${d.slots.length} exercises · ~${r.minutes} min${i === rot ? ' · next up' : ''}</span></span>
        <span class="chev">${open ? '▾' : '▸'}</span>
      </button>
      ${open ? `
        <div class="day-edit">
          <label class="field">Name <input data-field="day-name" data-i="${i}" value="${esc(d.name)}"></label>
          <label class="field">Focus <select data-field="day-focus" data-i="${i}">${Object.entries(E.FOCUS_LABEL).map(([k, v]) => `<option value="${k}" ${d.focus === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          ${dayAdj(d, week) && Object.keys(dayAdj(d, week)).length ? `<div class="banner">Check-ins this block: ${Object.entries(dayAdj(d, week)).map(([m, n]) => `${MUSCLES[m]} ${setWord(n)}`).join(', ')}. The sets below are the program without them. <button class="link-btn" data-act="adj-reset" data-id="${d.id}">Undo them</button></div>` : ''}
          ${slotList(d.slots.map(s => (s.byCycle ? E.slotFor(s, week.idx) : s)), 'day:' + i)}
          <div class="row-btns">
            <button class="btn sm" data-act="set-next" data-i="${i}">Make next up</button>
            <button class="btn sm" data-act="day-up" data-i="${i}">Move up</button>
            <button class="btn sm danger-ghost" data-act="del-day" data-i="${i}">Delete day</button>
          </div>
        </div>` : ''}
    </section>`;
  }).join('')}
  <div class="row-btns"><button class="btn block ghost" data-act="add-day">+ Add day</button><button class="btn block ghost" data-act="add-rest">+ Add rest day</button></div>
  <section class="card">
    <div class="card-head"><h2>Programs</h2></div>
    <ul class="prog-list">${Object.values(state.programs).map(x => {
      const w = currentWeek(x.id);
      const r = (state.rotation[x.id] || 0) % x.days.length;
      return `<li class="${x.id === p.id ? 'on' : ''}">
        <div class="day-name"><b>${esc(x.name)}</b><span class="muted">${x.id === p.id ? 'Active · ' : ''}Next: ${esc(x.days[r]?.name || '')}${x.cycles?.length ? ` · ${esc(w.label)}` : ''}</span></div>
        <div class="row-btns tight">
          ${x.id === p.id ? '' : `<button class="btn sm" data-act="prog-use" data-id="${x.id}">Use</button>`}
          <button class="btn sm" data-act="sheet-import" data-id="${x.id}">Update</button>
          <button class="btn sm danger-ghost" data-act="prog-del" data-id="${x.id}">Delete</button>
        </div></li>`;
    }).join('')}</ul>
    <div class="row-btns">
      <button class="btn sm" data-act="sheet-import">Import new</button>
      <button class="btn sm" data-act="prog-export">Export active</button>
      <button class="btn sm" data-act="prog-new">New blank</button>
      <button class="btn sm" data-act="prog-dup">Duplicate</button>
      <button class="btn sm" data-act="prog-rename">Rename</button>
    </div>
    <p class="muted small"><b>Update</b> swaps in new program code but keeps your place, your current cycle and your lift history. Importing a program with the same name as one you have updates it automatically.</p>
  </section>`;
}

// points: [{ x: label, y, label: tap text, t?: position in time, avg?: trend value, hollow? }]
// With `avg`, the line follows the average and the dots are the raw entries.
function lineChart(points, { aria = 'Estimated one-rep max over time', empty = 'Log this lift at least twice to see a trend.', dp = 0 } = {}) {
  if (points.length < 2) return `<p class="muted">${empty}</p>`;
  const W = 340, H = 170, pl = 40, pr = 12, pt = 14, pb = 26;
  const ys = points.flatMap(p => (p.avg != null ? [p.y, p.avg] : [p.y]));
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = Math.max(dp ? 0.5 : 5, (hi - lo) * 0.15); lo -= pad; hi += pad;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const x = (p, i) => pl + (p.t != null && t1 > t0 ? (p.t - t0) / (t1 - t0) : i / (points.length - 1)) * (W - pl - pr);
  const y = v => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb);
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad].map(v => +v.toFixed(dp));
  const trend = points.some(p => p.avg != null);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p, i).toFixed(1)},${y(p.avg ?? p.y).toFixed(1)}`).join('');
  const r = points.length > 30 ? 2.5 : 4;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}">
    ${[...new Set(ticks)].map(t => `<line x1="${pl}" x2="${W - pr}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${pl - 6}" y="${y(t) + 4}" class="axis" text-anchor="end">${t}</text>`).join('')}
    <text x="${pl}" y="${H - 6}" class="axis">${esc(points[0].x)}</text>
    <text x="${W - pr}" y="${H - 6}" class="axis" text-anchor="end">${esc(points[points.length - 1].x)}</text>
    <path d="${path}" class="line"/>
    ${points.map((p, i) => `<circle cx="${x(p, i)}" cy="${y(p.y)}" r="${r}" class="dot ${trend ? 'raw' : ''} ${p.hollow ? 'hollow' : ''}"/>`).join('')}
    ${points.map((p, i) => `<circle cx="${x(p, i)}" cy="${y(p.y)}" r="14" class="hit" data-act="pt" data-label="${esc(p.label)}"/>`).join('')}
  </svg><div class="chart-tip">${trend ? 'Line = 7-day average. Tap a dot for that day' : 'Tap a point for details'}</div>`;
}

// Eight weeks of sets for one muscle, oldest first, with its weekly range shaded.
function muscleWeeks(m) {
  const weeks = [7, 6, 5, 4, 3, 2, 1, 0].map(k => { const d = setsDone(k); return { ...d, n: d.rows.find(r => r.m === m)?.sets || 0 }; });
  const target = E.NO_WEEKLY_TARGET.has(m) ? null : E.weeklyTarget(m);
  const W = 340, H = 120, pt = 16, pb = 20, max = Math.max(target?.[1] || 0, ...weeks.map(w => w.n), 4) * 1.1, bw = 26, step = W / 8;
  const y = v => pt + (1 - v / max) * (H - pt - pb);
  return `<div class="weeks"><svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${MUSCLES[m]} sets per week, last 8 weeks">
    ${target ? `<rect x="0" width="${W}" y="${y(target[1])}" height="${y(target[0]) - y(target[1])}" class="band"/>` : ''}
    <line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="grid"/>
    ${weeks.map((w, i) => { const x = i * step + (step - bw) / 2, h = y(0) - y(w.n), r = Math.min(4, h); return `${w.n ? `<path class="bar ${i === 7 ? '' : 'past'}" d="M${x},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z"/>` : ''}
      <text x="${x + bw / 2}" y="${H - 5}" class="axis" text-anchor="middle">${i === 7 ? 'Now' : fmtDate(w.from).replace(/^\w+ /, m => (i === 0 || w.from.slice(5, 7) !== weeks[i - 1].from.slice(5, 7) ? m : ''))}</text>
      <rect x="${i * step}" y="0" width="${step}" height="${H}" class="hit" data-act="pt" data-label="${fmtDate(w.from)} – ${fmtDate(w.to)}: ${w.n} sets"/>`; }).join('')}
  </svg><div class="chart-tip">Tap a week for its sets${target ? ` · shaded = ${target[0]}–${target[1]}` : ''}</div></div>`;
}

function bodyCard() {
  const k = ui.bodyKey, u = k === 'w' ? unit() : lenUnit();
  const today = state.body?.[todayISO()] || {};
  const all = bodySeries(k), last = all[all.length - 1];
  const pts = all.filter(e => e.t > dayNum(todayISO()) - 120).map(e => ({ x: fmtDate(e.date), y: e.y, t: e.t, avg: e.avg, label: `${fmtDate(e.date)}: ${e.y} ${u} (7-day average ${e.avg.toFixed(1)})` }));
  // Change against the average about four weeks before the latest entry.
  const then = last && all.filter(e => e.t <= last.t - 21).pop();
  const diff = then ? last.avg - then.avg : null;
  const entries = Object.entries(state.body || {}).filter(([, v]) => v.w != null || v.waist != null).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 10);
  return `<section class="card" id="body-card">
    <div class="card-head"><h2>Body</h2><div class="seg narrow" role="group">${[['w', 'Weight'], ['waist', 'Waist']].map(([v, l]) => `<button data-act="body-key" data-v="${v}" class="${k === v ? 'on' : ''}" aria-pressed="${k === v}">${l}</button>`).join('')}</div></div>
    ${last ? `<div class="score">${last.avg.toFixed(1)}<small> ${u}, 7-day average</small></div>
    <p class="muted small">${diff == null ? 'Keep logging for about 4 weeks to see the change.' : `${Math.abs(diff) < 0.05 ? 'No change' : `${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)} ${u}`} since ${fmtDate(then.date)}.`}</p>` : ''}
    ${lineChart(pts, { aria: k === 'w' ? 'Body weight over time' : 'Waist over time', empty: last ? 'Log another day to see a trend.' : `No ${k === 'w' ? 'weight' : 'waist'} logged yet.`, dp: 1 })}
    <div class="body-form">
      <label class="field wide">Date <input type="date" data-field="body-date" value="${todayISO()}" max="${todayISO()}"></label>
      <label class="field">Weight (${unit()}) <input inputmode="decimal" data-field="body-w" value="${today.w ?? ''}" placeholder="—"></label>
      <label class="field">Waist (${lenUnit()}) <input inputmode="decimal" data-field="body-waist" value="${today.waist ?? ''}" placeholder="—"></label>
    </div>
    <button class="btn block" data-act="body-save">Save</button>
    ${entries.length ? `<details class="cue"><summary>Recent entries</summary>${entries.map(([d, v]) => `<div class="body-row"><span>${fmtDate(d)}</span><span>${v.w != null ? `${v.w} ${unit()}` : '—'}</span><span>${v.waist != null ? `${v.waist} ${lenUnit()}` : '—'}</span><button class="icon" data-act="body-del" data-d="${d}" aria-label="Delete entry">✕</button></div>`).join('')}</details>` : ''}
  </section>`;
}

function viewProgress() {
  const L = lib();
  ui.progressUnit = null;
  const logged = new Map();
  state.sessions.forEach(s => s.slots.forEach(sl => { if (sl.log.some(x => x.done)) logged.set(sl.ex, (logged.get(sl.ex) || 0) + 1); }));
  const exIds = [...logged.keys()].filter(id => L[id]).sort((a, b) => L[a].name.localeCompare(L[b].name));
  if (!ui.progressEx || !logged.has(ui.progressEx)) ui.progressEx = exIds[0] || null;

  const weekAgo = Date.now() - 7 * 864e5;
  const recent = state.sessions.filter(s => s.finishedAt > weekAgo);
  const weekSets = recent.reduce((n, s) => n + s.slots.reduce((m, sl) => m + doneWork(sl), 0), 0);

  let chart = '<p class="muted">Finish a workout to start tracking progress.</p>', table = '';
  if (ui.progressEx) {
    const h = history(ui.progressEx).reverse();
    const u = E.repUnit(L[ui.progressEx]);
    const timed = u !== 'reps';
    const pts = h.map(e => {
      // Holds, carries and passes: chart the best count instead of an estimated 1RM.
      const best = timed ? e.sets.reduce((b, s) => (s.r > b.r ? s : b), e.sets[0]) : e.sets.reduce((b, s) => (E.e1rm(s.w, s.r) > E.e1rm(b.w, b.r) ? s : b), e.sets[0]);
      const y = timed ? best.r : E.e1rm(best.w, best.r);
      return { x: fmtDate(e.date), y, hollow: e.deload, label: `${fmtDate(e.date)}: ${timed ? 'best ' + Math.round(y) : `e1RM ${Math.round(y)} ${unit()}`} (${fmtW(best.w)}×${best.r})${e.deload ? ', deload' : ''}` };
    }).filter(p => p.y > 0);
    ui.progressUnit = timed ? u : null;
    chart = lineChart(pts) + (pts.some(p => p.hollow) ? '<p class="muted small center">Hollow dots are deloads.</p>' : '');
    table = `<table class="tbl"><thead><tr><th>Date</th><th>Sets (${unit()} × ${esc(u)})</th></tr></thead><tbody>
      ${h.slice().reverse().slice(0, 12).map(e => `<tr><td>${esc(e.date)}</td><td>${e.sets.map(s => `${fmtW(s.w)}×${s.r}`).join(', ')}${e.deload ? ' <span class="muted">deload</span>' : ''}</td></tr>`).join('')}</tbody></table>`;
  }

  const vol = setsDone(ui.volWeek);
  const inRange = vol.rows.filter(r => r.target && r.sets >= r.target[0] && r.sets <= r.target[1]).length;
  return `
  <header class="page-head"><div class="eyebrow">Progress</div><h1>History</h1></header>
  <div class="stats">
    <div class="stat"><b>${recent.length}</b><span>workouts, 7 days</span></div>
    <div class="stat"><b>${weekSets}</b><span>hard sets, 7 days</span></div>
    <div class="stat"><b>${state.sessions.length}</b><span>total workouts</span></div>
  </div>
  <section class="card">
    <div class="card-head"><h2>Sets done per muscle</h2></div>
    <div class="week-nav"><button class="icon" data-act="vol-week" data-d="1" aria-label="Earlier">‹</button>
      <span><b>${ui.volWeek ? `${fmtDate(vol.from)} – ${fmtDate(vol.to)}` : 'Last 7 days'}</b><small>${inRange} of ${vol.rows.filter(r => r.target).length} muscles in range</small></span>
      <button class="icon" data-act="vol-week" data-d="-1" aria-label="Later" ${ui.volWeek ? '' : 'disabled'}>›</button></div>
    ${weekChart(vol.rows, { act: 'vol-muscle', open: ui.volMuscle, under: r => muscleWeeks(r.m) })}
    <p class="muted small mt">Counts sets you logged, with half credit for muscles that assist. Shaded = weekly range. Tap a muscle for 8 weeks.${priority().length ? ' ★ = priority, set in Setup.' : ''}</p>
  </section>
  <section class="card">
    <div class="card-head"><h2>Lift trend</h2></div>
    ${exIds.length ? `<select class="full" data-field="progress-ex">${exIds.map(id => `<option value="${id}" ${id === ui.progressEx ? 'selected' : ''}>${esc(L[id].name)}</option>`).join('')}</select>` : ''}
    <div class="eyebrow mt">${ui.progressUnit ? `Best set (${esc(ui.progressUnit)})` : `Estimated 1-rep max (${unit()})`}</div>
    ${chart}
    ${table}
  </section>
  ${bodyCard()}
  <section class="card">
    <div class="card-head"><h2>Recent workouts</h2><span class="muted small">Tap to open or edit</span></div>
    ${state.sessions.slice().reverse().slice(0, ui.sessShown).map(s => `
      <button class="sess-row" data-act="open-session" data-id="${s.id}">
        ${E.isDeloadSession(s) ? '<span class="grade sm dl" aria-label="Deload">DL</span>' : `<span class="grade sm ${gradeClass(s.rating?.grade || 'D')}">${s.rating?.grade || '–'}</span>`}
        <span class="day-name"><b>${esc(s.name)}</b><span class="muted">${esc(fmtDate(s.date))} · ${s.minutes ?? '?'} min · ${s.slots.reduce((n, sl) => n + doneWork(sl), 0)} sets${E.isDeloadSession(s) ? ' · deload' : ''}</span>${s.note ? `<span class="muted sess-note">✎ ${esc(s.note)}</span>` : ''}</span>
        <span class="chev">›</span>
      </button>`).join('') || '<p class="muted">No workouts yet.</p>'}
    ${state.sessions.length > ui.sessShown ? '<button class="btn block ghost mt" data-act="more-sessions">Show older workouts</button>' : ''}
  </section>`;
}

function viewSettings() {
  const g = gist();
  const pf = profile();
  const groups = {
    'Free weights': ['barbell', 'rack', 'dumbbell', 'ez_bar', 'bench', 'incline_bench', 'preacher', 'band'],
    'Bodyweight stations': ['pullup_bar', 'dip_station', 'assisted_pullup', 'back_extension'],
    'Cables': ['cable', 'lat_pulldown', 'cable_row'],
    'Machines': ['smith', 'leg_press', 'hack_squat', 'pendulum', 'leg_ext', 'seated_leg_curl', 'lying_leg_curl', 'pec_deck', 'chest_press_machine', 'shoulder_press_machine', 'lateral_raise_machine', 'chest_supported_row', 'calf_machine', 'seated_calf_machine', 'donkey_calf_machine', 'tib_machine', 'preacher_machine', 'hip_thrust_machine', 'kickback_machine', 'belt_squat', 'triceps_machine', 'rotary_torso', 'hip_adductor', 'hip_abductor'],
  };
  const st = syncStatus;
  return `
  <header class="page-head"><div class="eyebrow">Settings</div><h1>Setup</h1></header>
  <section class="card">
    <div class="card-head"><h2>Equipment profiles</h2></div>
    <div class="chips">${Object.entries(state.profiles).map(([id, p]) => `<button class="chip-btn ${id === state.settings.activeProfile ? 'on' : ''}" data-act="profile" data-id="${id}">${esc(p.name)}</button>`).join('')}
      <button class="chip-btn" data-act="profile-new">+ New</button></div>
    <label class="field mt">Profile name <input data-field="profile-name" value="${esc(pf.name)}"></label>
    ${Object.entries(groups).map(([gname, ids]) => `
      <div class="eyebrow mt">${gname}</div>
      <div class="checks">${ids.map(id => `<label class="check-item"><input type="checkbox" data-field="equip" data-id="${id}" ${pf.equip.includes(id) ? 'checked' : ''}><span>${EQUIPMENT[id]}</span></label>`).join('')}</div>`).join('')}
    <div class="row-btns mt">
      <button class="btn sm" data-act="equip-all">Select all</button>
      <button class="btn sm" data-act="equip-none">Clear</button>
      ${Object.keys(state.profiles).length > 1 ? '<button class="btn sm danger-ghost" data-act="profile-del">Delete profile</button>' : ''}
    </div>
  </section>
  <section class="card">
    <div class="card-head"><h2>Training</h2></div>
    <div class="eyebrow">Rest days</div>
    ${hasRestDays(program()) ? '<p class="muted small">The active program has rest days built into its rotation, so these weekday rest days are ignored for it.</p>' : ''}
    <div class="chips">${DAYS.map((d, i) => `<button class="chip-btn ${state.settings.restDays.includes(i) ? 'on' : ''}" data-act="restday" data-d="${i}">${d}</button>`).join('')}</div>
    <div class="eyebrow mt">Training block</div>
    ${program().cycles?.length ? `<p class="muted small">“${esc(program().name)}” sets its own cycles. Change the current cycle under Program → Schedule.</p><p>Currently: <b>${esc(currentWeek().label)}</b></p>` : `
    <p class="muted small">5-week blocks: RIR 3 → 2 → 1 → 0–1, then a deload week. Weeks advance as you complete each program rotation.</p>
    <p>Currently: <b>${currentWeek().label}</b></p>
    <button class="btn sm" data-act="new-block">Start a new block</button>`}
    <label class="check-item inline mt"><input type="checkbox" data-field="rotate" ${state.settings.rotate === false ? '' : 'checked'}><span>Rotate accessory exercises every new block (main lifts stay the same)</span></label>
    <label class="check-item inline"><input type="checkbox" data-field="logRir" ${state.settings.logRir === false ? '' : 'checked'}><span>Ask for reps in reserve (RIR) after each set, and use it to set the next loads</span></label>
    <label class="check-item inline"><input type="checkbox" data-field="checkin" ${checkinOn() ? 'checked' : ''}><span>Recovery check-ins: soreness before, pump and volume after. They add or cut sets within the block</span></label>
    <div class="eyebrow mt">Priority muscles</div>
    <p class="muted small">Listed first in the weekly charts. Check-ins add sets to these sooner.</p>
    <div class="chips">${Object.entries(MUSCLES).filter(([m]) => !E.NO_WEEKLY_TARGET.has(m)).map(([m, n]) => `<button class="chip-btn ${priority().includes(m) ? 'on' : ''}" data-act="priority" data-m="${m}">${n}</button>`).join('')}</div>
    <div class="eyebrow mt">Units</div>
    <div class="chips">${['lb', 'kg'].map(u => `<button class="chip-btn ${unit() === u ? 'on' : ''}" data-act="unit" data-u="${u}">${u}</button>`).join('')}</div>
  </section>
  <section class="card">
    <div class="card-head"><h2>Sync (private GitHub Gist)</h2><span class="sync-dot s-${st.state}">${st.state === 'ok' ? 'Synced' : st.state === 'syncing' ? 'Syncing…' : st.state === 'error' ? 'Error' : g.token ? 'Ready' : 'Off'}</span></div>
    <p class="muted small">Create a token at github.com → Settings → Developer settings → Personal access tokens → <b>Tokens (classic)</b>, with only the <b>gist</b> scope. The token stays on this device and is never uploaded.</p>
    <label class="field">Token <input type="password" autocomplete="off" data-field="gist-token" value="${esc(g.token || '')}" placeholder="ghp_…"></label>
    <label class="field">Gist ID <input data-field="gist-id" value="${esc(g.id || '')}" placeholder="Created or found automatically"></label>
    ${st.state === 'error' ? `<div class="banner warn">${esc(st.msg)}</div>` : ''}
    <div class="row-btns"><button class="btn sm primary" data-act="sync">Sync now</button><button class="btn sm danger-ghost" data-act="gist-clear">Disconnect</button></div>
  </section>
  <section class="card">
    <div class="card-head"><h2>Rest notifications</h2><span class="sync-dot s-${pushCfg().on ? 'ok' : 'off'}">${pushCfg().on ? 'On' : 'Off'}</span></div>
    <p class="muted small">Sends a lock-screen notification when your rest is over while Lift is in the background or the phone is locked. Needs the push server from the README and the Home Screen app.</p>
    <label class="field">Push server address <input autocomplete="off" inputmode="url" data-field="push-url" value="${esc(pushCfg().url || '')}" placeholder="https://lift-push.yourname.workers.dev"></label>
    <div class="row-btns">
      <button class="btn sm primary" data-act="push-enable">${pushCfg().on ? 'Re-enable' : 'Enable notifications'}</button>
      ${pushCfg().on ? '<button class="btn sm" data-act="push-test">Send a test in 10 sec</button><button class="btn sm danger-ghost" data-act="push-off">Turn off</button>' : ''}
    </div>
  </section>
  <section class="card">
    <div class="card-head"><h2>Dropbox</h2><span class="sync-dot s-${dropbox().refresh ? (st.state === 'error' ? 'error' : 'ok') : 'off'}">${dropbox().refresh ? 'Connected' : 'Off'}</span></div>
    <p class="muted small">Saves your data to Dropbox → Apps → (your app name) every time it changes, plus one dated backup per day in a <b>backups</b> folder. Exports can be saved there too. Works alongside the Gist or on its own.</p>
    ${dropbox().error ? `<div class="banner warn">${esc(dropbox().error)}</div>` : ''}
    ${dropbox().refresh ? `<p class="muted small">${dropbox().at ? `Last saved ${new Date(dropbox().at).toLocaleString()}.` : 'Not saved yet. Tap Sync now.'}</p>
    <div class="row-btns"><button class="btn sm primary" data-act="sync">Sync now</button><button class="btn sm danger-ghost" data-act="dropbox-clear">Disconnect</button></div>` : `
    <details class="cue"><summary>One-time setup (about 2 minutes)</summary><ol class="small">
      <li>Go to <b>dropbox.com/developers/apps</b> → <b>Create app</b>.</li>
      <li>Pick <b>Scoped access</b> and <b>App folder</b>. Name it anything unique.</li>
      <li><b>Permissions</b> tab: tick <b>files.content.write</b> and <b>files.content.read</b>, then Submit.</li>
      <li>Copy the <b>App key</b> from the Settings tab and paste it below. No redirect URI is needed.</li></ol></details>
    <label class="field">App key <input autocomplete="off" data-field="dropbox-key" value="${esc(dropbox().appKey || '')}" placeholder="From the Dropbox App Console"></label>
    <button class="btn sm primary" data-act="dropbox-connect">1. Get code from Dropbox</button>
    <label class="field mt">Code <input autocomplete="off" data-field="dropbox-code" placeholder="Paste the code Dropbox shows you"></label>
    <button class="btn sm primary" data-act="dropbox-finish">2. Finish connecting</button>`}
  </section>
  <p class="muted small center">App version ${appVersion} · <button class="link-btn" data-act="force-update">Force update</button></p>
  <section class="card">
    <div class="card-head"><h2>Data</h2></div>
    <div class="row-btns">
      <button class="btn sm" data-act="backup">Export backup</button>
      <button class="btn sm" data-act="sheet-import">Import program or backup</button>
      <button class="btn sm danger-ghost" data-act="reset">Reset app</button>
    </div>
    <p class="muted small">Add to Home Screen: open in Safari → Share → Add to Home Screen.</p>
  </section>`;
}

// ================= sheets (modals) =================
function sheetHTML() {
  const sh = ui.sheet;
  if (!sh) return '';
  const L = lib();
  let body = '';
  if (sh.type === 'swap' || sh.type === 'add') {
    const cur = sh.type === 'swap' ? (getSlots(sh.where) || [])[sh.i] : null;
    const orig = cur?.subbedFrom && L[cur.subbedFrom];
    body = `
      <h2>${sh.type === 'swap' ? `Swap ${esc(L[cur?.ex]?.name || '')}` : 'Add exercise'}</h2>
      ${orig ? `<button class="btn block primary" data-act="pick-ex" data-id="${orig.id}">↺ Back to original: ${esc(orig.name)}</button>` : ''}
      <div class="pick-search">
        <input class="full" type="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search all exercises by name or muscle" data-field="sheet-q" value="${esc(sh.q || '')}">
        <label class="check-item inline"><input type="checkbox" data-field="sheet-all" ${sh.all ? 'checked' : ''}><span>Include equipment not in this profile</span></label>
      </div>
      <ul class="pick" id="pick-list">${pickListHTML(sh)}</ul>`;
  } else if (sh.type === 'video') {
    const ex = L[sh.id];
    body = `<h2>${esc(ex.name)}</h2>
      <p class="muted">Primary: ${Object.entries(ex.muscles).filter(([, w]) => w >= 1).map(([m]) => MUSCLES[m]).join(', ')} · Stretch bias ${ex.len}/5 · SFR ${ex.sfr}/5</p>
      ${videoLinks(ex.name).map(([n, u]) => `<a class="btn block" href="${u}" target="_blank" rel="noopener">▶ ${n} form videos</a>`).join('')}`;
  } else if (sh.type === 'profile') {
    body = `<h2>Where are you training?</h2>
      ${Object.entries(state.profiles).map(([id, p]) => `<button class="btn block ${id === state.settings.activeProfile ? 'primary' : ''}" data-act="profile" data-id="${id}" data-close="1">${esc(p.name)} <span class="muted">· ${p.equip.length} items</span></button>`).join('')}
      <button class="btn block ghost" data-act="go-settings">Edit equipment</button>`;
  } else if (sh.type === 'lift') {
    const ex = L[sh.ex];
    const st = liftStats(sh.ex);
    const timed = E.repUnit(ex) !== 'reps';
    const target = sh.i != null && state.active?.slots[sh.i]?.log[sh.j] ? sh.j : null;
    const setNo = target != null ? workSets(state.active.slots[sh.i].log.slice(0, target + 1)).length : 0;
    const u = unit();
    body = `<h2>${esc(ex?.name || '')}</h2>
      ${!timed && st.e1rm ? `
      <div class="lift-stats">
        <div><span>Estimated 1RM</span><b>${fmtW(roundLoad(st.e1rm))} ${u}</b><small>from ${fmtW(st.from.w)}×${st.from.r} ${fmtDate(st.fromDate)}</small></div>
        <div><span>Best ever</span><b>${fmtW(roundLoad(st.best))} ${u}</b><small>${fmtW(st.bestFrom.w)}×${st.bestFrom.r}</small></div>
      </div>
      ${target != null ? `<p class="muted small">Tap a row to put that weight in <b>set ${setNo}</b> and the sets after it. Rounded to the nearest ${loadStep()} ${u}.</p>` : `<p class="muted small">Weights rounded to the nearest ${loadStep()} ${u}. Rep counts are what that load should allow to failure.</p>`}
      <div class="pct-table">
        <div class="pct-row head"><span>% 1RM</span><span>${u}</span><span>~Max reps</span></div>
        ${PCTS.map(p => { const w = roundLoad(st.e1rm * p / 100); return `<button class="pct-row" ${target != null ? `data-act="pct-apply" data-w="${w}"` : 'disabled'}><span>${p}%</span><b>${fmtW(w)}</b><span>${repsAt(p)}</span></button>`; }).join('')}
      </div>
      <div class="pct-custom"><input inputmode="decimal" data-field="pct-custom" value="${esc(sh.pct ?? '')}" placeholder="Other %"><span>% = <b id="pct-out">${sh.pct ? fmtW(roundLoad(st.e1rm * sh.pct / 100)) + ' ' + u : '—'}</b></span>${target != null ? '<button class="btn sm primary" data-act="pct-apply" data-custom="1">Use</button>' : ''}</div>`
      : `<p class="muted">${timed ? 'This exercise is timed, so there is no 1RM. History is below.' : 'No weighted sets logged yet. Finish a set with weight and reps and the estimate appears here.'}</p>`}
      <div class="eyebrow mt">History</div>
      ${st.today.length ? `<div class="hist-row"><span>Today</span><span>${st.today.map(x => `${fmtW(x.w)}×${x.r}`).join(', ')}</span></div>` : ''}
      ${st.hist.length ? st.hist.slice(0, 10).map(h => { const b = bestSet(h.sets); return `<div class="hist-row"><span>${fmtDate(h.date)}</span><span>${h.sets.map(x => `${x.w == null ? 'BW' : fmtW(x.w)}×${x.r}`).join(', ')}</span>${h.deload ? '<small>deload</small>' : b && !timed ? `<small>e1RM ${fmtW(roundLoad(E.e1rm(b.w, b.r)))}</small>` : ''}</div>`; }).join('') : (st.today.length ? '' : '<p class="muted small">Not done yet.</p>')}`;
  } else if (sh.type === 'ex-menu') {
    const s = state.active.slots[sh.i];
    body = `<h2>${esc(L[s.ex]?.name)}</h2>
      <button class="btn block" data-act="taken" data-where="active" data-i="${sh.i}">Machine taken: auto-substitute</button>
      <button class="btn block" data-act="swap" data-where="active" data-i="${sh.i}">Choose a substitute</button>
      <button class="btn block" data-act="lift" data-ex="${s.ex}" data-i="${sh.i}">History, 1RM and % table</button>
      <button class="btn block" data-act="ex-note" data-ex="${s.ex}">${exNote(s.ex) ? 'Edit note' : 'Add note'}</button>
      <button class="btn block" data-act="plates" data-ex="${s.ex}" data-i="${sh.i}">Plate calculator</button>
      <button class="btn block" data-act="video" data-ex="${s.ex}">Form videos</button>
      <button class="btn block" data-act="up" data-where="active" data-i="${sh.i}" data-close="1">Move up</button>
      <button class="btn block danger-ghost" data-act="remove-slot" data-where="active" data-i="${sh.i}" data-close="1">Remove exercise</button>`;
  } else if (sh.type === 'set-tech') {
    const s = state.active.slots[sh.i];
    const x = s.log[sh.j];
    const subs = (() => { let k = sh.j + 1, c = 0; while (s.log[k]?.sub) { k++; c++; } return c; })();
    const cur = E.techOf(x.t);
    body = `<h2>${x.warm ? 'Warm-up set' : `Set ${workSets(s.log.slice(0, sh.j + 1)).length}`} · ${esc(L[s.ex]?.name || '')}</h2>
      ${!x.sub ? `<button class="btn block primary" data-act="lift" data-ex="${s.ex}" data-i="${sh.i}" data-j="${sh.j}">Set weight from % of 1RM</button>` : ''}
      <p class="muted small">Pick a technique for this set. Extra rows (drops, mini-sets, partials) appear after you check the set off, with the right rest timer.</p>
      <ul class="pick tech-pick">
        <li><button data-act="pick-tech" data-t="warm" class="${x.warm ? 'on' : ''}"><span class="pick-name"><b>Warm-up set</b><span class="muted">Not counted toward working sets, ratings, PRs or next-time load suggestions. Rest after it is capped at 60 sec.</span></span></button></li>
        <li><button data-act="pick-tech" data-t="" class="${!x.t && !x.warm ? 'on' : ''}"><span class="pick-name"><b>Straight set</b><span class="muted">Working set, no technique</span></span></button></li>
        ${Object.entries(E.TECHNIQUES).map(([k, T]) => `<li><button data-act="pick-tech" data-t="${k}" class="${x.t === k ? 'on' : ''}"><span class="pick-name"><b>${esc(T.label)}</b><span class="muted">${esc(T.desc)}</span></span></button></li>`).join('')}
      </ul>
      ${cur?.sub ? `<button class="btn block" data-act="tech-more" data-d="1">+ Add another ${esc(cur.short.toLowerCase())} row</button>` : ''}
      ${subs ? `<button class="btn block danger-ghost" data-act="tech-more" data-d="-1">− Remove a ${esc(cur?.short?.toLowerCase() || 'extra')} row</button>` : ''}`;
  } else if (sh.type === 'rest') {
    const s = state.active.slots[sh.i];
    const ps = programSlotFor(s);
    const opts = [0, 30, 45, 60, 75, 90, 120, 150, 180, 240];
    body = `<h2>Rest · ${esc(L[s.ex]?.name || '')}</h2>
      <p class="muted small">Currently ${s.rest ? `${s.rest} sec` : 'no rest (straight to the next exercise)'}.</p>
      <div class="chips">${opts.map(v => `<button class="chip-btn ${s.rest === v ? 'on' : ''}" data-act="rest-pick" data-s="${v}">${v ? (v % 60 ? `${Math.floor(v / 60) ? Math.floor(v / 60) + ':' + String(v % 60).padStart(2, '0') : v + 's'}` : v / 60 + ' min') : 'None'}</button>`).join('')}</div>
      <label class="field mt">Custom (seconds) <input inputmode="numeric" data-field="rest-custom" value="${esc(sh.custom ?? '')}" placeholder="e.g. 100"></label>
      <button class="btn block" data-act="rest-pick" data-custom="1">Use custom time</button>
      ${ps ? `<label class="check-item inline mt"><input type="checkbox" data-field="rest-perm" ${sh.perm !== false ? 'checked' : ''}><span>Save to “${esc(state.programs[state.active.programId].days.find(d => d.id === state.active.dayId)?.name || 'this day')}” for future workouts${ps.cycleOnly ? ` (${esc(currentWeek(state.active.programId).label)} only, since this exercise's rest is set per cycle)` : ''}</span></label>`
        : '<p class="muted small mt">This workout isn\'t from a program day, so the change applies to this workout only.</p>'}`;
  } else if (sh.type === 'import') {
    body = `<h2>Import</h2>
      <p class="muted small">Paste a program from Claude or a full backup file.</p>
      <label class="field">Import as <select data-field="import-target">
        <option value="auto" ${(sh.target || 'auto') === 'auto' ? 'selected' : ''}>Update the program with the same name, or add it if there isn't one</option>
        <option value="new" ${sh.target === 'new' ? 'selected' : ''}>A new program</option>
        ${Object.values(state.programs).map(x => `<option value="${x.id}" ${sh.target === x.id ? 'selected' : ''}>Update “${esc(x.name)}” (keep my place)</option>`).join('')}
      </select></label>
      <textarea class="full" rows="10" data-field="import-text" placeholder='{"type":"program", ...}'>${esc(sh.text || '')}</textarea>
      ${sh.error ? `<div class="banner warn">${esc(sh.error)}</div>` : ''}
      <button class="btn primary block" data-act="do-import">Import</button>`;
  } else if (sh.type === 'export') {
    body = `<h2>${esc(sh.title)}</h2>
      <textarea class="full mono" rows="12" readonly>${esc(sh.text)}</textarea>
      <button class="btn primary block" data-act="copy-export">Copy to clipboard</button>
      <button class="btn block" data-act="download-export">Download file</button>
      ${dropbox().refresh ? '<button class="btn block" data-act="dropbox-export">Save to Dropbox</button>' : ''}`;
  } else if (sh.type === 'unlogged') {
    const a = state.active;
    const rows = unloggedSets();
    const byEx = [];
    rows.forEach(({ i, j }) => { let g = byEx.find(b => b.i === i); if (!g) byEx.push(g = { i, js: [] }); g.js.push(j); });
    body = `<h2>${rows.length} set${rows.length > 1 ? 's' : ''} not logged</h2>
      <p class="muted small">Log what you did or skip what you didn't. Blank boxes use the number shown in grey.</p>
      ${byEx.map(({ i, js }) => {
        const s = a.slots[i];
        const u = E.repLabel(L[s.ex]);
        return `<div class="ul-ex"><b>${esc(L[s.ex]?.name || s.ex)}</b>
          <div class="set-row head ul-row"><span>Set</span><span>${unit()}</span><span>${esc(u[0].toUpperCase() + u.slice(1))}</span><span></span></div>
          ${js.map(j => {
            const x = s.log[j];
            const ph = unloggedPlaceholders(s, j);
            const n = x.warm ? 'W' : workSets(s.log.slice(0, j + 1)).length;
            return `<div class="set-row ul-row">
              <span class="set-n">${n}</span>
              <input inputmode="decimal" data-field="w" data-i="${i}" data-j="${j}" value="${x.w ?? ''}" placeholder="${ph.w === '' ? '—' : fmtW(ph.w)}">
              <input inputmode="numeric" data-field="r" data-i="${i}" data-j="${j}" value="${x.r ?? ''}" placeholder="${ph.r}">
              <span class="ul-btns"><button class="check" data-act="ul-done" data-i="${i}" data-j="${j}" aria-label="Log set">✓</button><button class="btn sm ghost" data-act="ul-skip" data-i="${i}" data-j="${j}">Skip</button></span>
            </div>`;
          }).join('')}</div>`;
      }).join('')}
      <button class="btn block primary mt" data-act="ul-all-done">Log all ${rows.length} as shown and finish</button>
      <button class="btn block" data-act="ul-all-skip">Skip all ${rows.length} and finish</button>
      <button class="btn block ghost" data-act="close">Back to workout</button>`;
  } else if (sh.type === 'finish') {
    const r = sh.rating;
    body = sh.deload ? `<h2>Deload workout done</h2>
      <p class="muted">${sh.sets} sets · ${sh.minutes} min. Deloads aren't graded: light is the goal.</p>` : `<h2>Workout complete</h2>
      <div class="rating-head"><div class="grade ${gradeClass(r.grade)}">${r.grade}</div><div><div class="score">${r.overall}<small>/100</small></div><div class="muted">${sh.sets} sets · ${sh.minutes} min${sh.prs.length ? ' · ' + sh.prs.length + ' PR' + (sh.prs.length > 1 ? 's' : '') : ''}</div></div></div>`;
    body += `
      ${sh.prs.length ? `<ul class="notes">${sh.prs.map(p => `<li>New best: ${esc(p)}</li>`).join('')}</ul>` : ''}
      ${sh.ask.length ? `<div class="checkin">
        <h3>How did it feel?</h3>
        <p class="muted small">Optional. Your answers add or cut a set next time.</p>
        <div class="felt head"><span>Pump</span><span>Sets</span></div>
        ${sh.ask.map(m => `<div class="felt"><b>${MUSCLES[m]}</b>
          ${seg('felt', m, [['low', 'Low'], ['ok', 'Good'], ['great', 'Great']], sh.fb[m]?.pump, 'data-k="pump"')}
          ${seg('felt', m, [['easy', 'Few'], ['right', 'Right'], ['much', 'Many']], sh.fb[m]?.vol, 'data-k="vol"')}</div>`).join('')}
      </div>` : ''}
      ${!sh.exs.length || !checkinOn() ? '' : !sh.showPain ? '<button class="btn block ghost mt" data-act="show-pain">Something hurt a joint</button>' : `<div class="checkin"><h3>What hurt?</h3>
        <p class="muted small">Tap the exercise. It stays at the same weight next time and shows a reminder to swap it. If pain is sharp or doesn't go away, get it looked at.</p>
        <div class="chips">${sh.exs.map(id => `<button class="chip-btn ${sh.pain.includes(id) ? 'on bad' : ''}" data-act="pain" data-ex="${id}">${esc(L[id].name)}</button>`).join('')}</div></div>`}
      <button class="btn primary block mt" data-act="close">Done</button>`;
  } else if (sh.type === 'ex-note') {
    body = `<h2>${esc(L[sh.ex]?.name || '')}</h2>
      <p class="muted small">Shows on this exercise every time: seat height, grip, a cue.</p>
      <textarea class="full" rows="4" data-field="exnote" placeholder="e.g. Seat 4, neutral grip">${esc(sh.text)}</textarea>
      <button class="btn primary block mt" data-act="exnote-save">Save note</button>`;
  } else if (sh.type === 'plates') {
    const sizes = E.PLATES[unit()], on = plateSizes();
    body = `<h2>Plates · ${esc(L[sh.ex]?.name || '')}</h2>
      <div class="plate-form">
        <label class="field">Total (${unit()}) <input inputmode="decimal" data-field="plate-w" value="${esc(sh.w)}" placeholder="e.g. 185"></label>
        <label class="field">Bar or machine <input inputmode="decimal" data-field="plate-base" value="${esc(sh.base)}"></label>
      </div>
      <div class="ask-row"><span>Plates go on</span><div class="seg" role="group">${[[2, '2 sides'], [1, '1 side']].map(([v, l]) => `<button data-act="plate-sides" data-v="${v}" class="${sh.sides === v ? 'on' : ''}" aria-pressed="${sh.sides === v}">${l}</button>`).join('')}</div></div>
      <div id="plate-out">${plateOut(sh)}</div>
      <div class="eyebrow mt">Plates your gym has</div>
      <div class="chips">${sizes.map(p => `<button class="chip-btn ${on.includes(p) ? 'on' : ''}" data-act="plate-size" data-p="${p}">${p}</button>`).join('')}</div>
      <p class="muted small mt">The bar or machine weight is remembered for this exercise. If you log an iso-lateral machine per arm, pick 1 side.</p>`;
  } else if (sh.type === 'session') {
    body = sessionSheet();
  }
  return `<div class="scrim" data-act="close"></div><div class="sheet sheet-${sh.type}" role="dialog" aria-modal="true"><div class="grabber"></div><button class="icon sheet-x" data-act="close" aria-label="Close">✕</button>${body}</div>`;
}

// Plates for the weight in the box, plus the warm-up sets that lead to it.
function plateOut(sh) {
  const u = unit(), w = num(sh.w), base = num(sh.base) || 0;
  if (!w) return '<p class="muted">Enter a weight.</p>';
  const calc = t => E.platesFor(t, base, sh.sides, plateSizes());
  const side = sh.sides === 2 ? 'per side' : 'on the machine';
  const r = calc(w);
  if (!r) return `<p class="muted">${plateSizes().length ? `That is less than the ${fmtW(base)} ${u} bar or machine.` : 'Pick at least one plate size below.'}</p>`;
  const list = p => (p.length ? p.join(' + ') : 'No plates');
  const big = Math.max(...E.PLATES[u]);
  const ex = lib()[sh.ex], wu = E.warmups(ex, w);
  const row = sh.i != null ? state.active?.slots[sh.i]?.log[sh.j] : null;
  const use = (t, label, cls = '') => (row ? `<button class="btn sm ${cls}" data-act="plate-use" data-w="${t}">${label}</button>` : `<b>${fmtW(t)}</b>`);
  return `<div class="plate-stack" aria-hidden="true"><span class="bar"></span>${r.plates.map(p => `<i style="height:${Math.round(26 + 44 * Math.sqrt(p / big))}px">${p}</i>`).join('')}</div>
    <div class="score">${list(r.plates)}<small> ${side}</small></div>
    ${r.exact ? '' : `<div class="banner">${fmtW(w)} can't be loaded with these plates. Closest: ${use(r.loaded, `${fmtW(r.loaded)} ${u}`)} or ${use(r.over, `${fmtW(r.over)} ${u}`)}</div>`}
    ${row && r.exact && +row.w !== w ? use(w, `Use ${fmtW(w)} ${u} for the sets left`, 'primary') : ''}
    ${wu.length ? `<div class="eyebrow mt">Warm-ups</div>${wu.map(x => { const q = calc(x.w); return `<div class="plate-row"><span>${fmtW(q?.exact === false ? q.loaded : x.w)} × ${x.r}</span><span>${q ? list(q.plates) : 'Empty bar or lighter'}</span></div>`; }).join('')}` : ''}`;
}

// A past workout, open for changes. Edits go to ui.draft and are only kept on Save.
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isNaN(n) ? null : n; };
function sessionSheet() {
  const d = ui.draft, L = lib();
  return `<h2>Edit workout</h2>
    <div class="sess-form">
      <label class="field wide">Name <input data-field="s-name" value="${esc(d.name)}"></label>
      <label class="field">Date <input type="date" data-field="s-date" value="${esc(d.date)}" max="${todayISO()}"></label>
      <label class="field">Minutes <input inputmode="numeric" data-field="s-min" value="${esc(d.minutes ?? '')}"></label>
    </div>
    <label class="field">Notes <textarea class="full" rows="2" data-field="s-note" placeholder="Add a note">${esc(d.note || '')}</textarea></label>
    ${d.slots.map((s, i) => {
      const ex = L[s.ex], u = E.repLabel(ex), rir = rirOn(ex);
      let n = 0;
      return `<div class="sess-ex">
        <div class="sess-ex-head"><b>${esc(ex?.name || s.ex)}</b><button class="btn sm ghost" data-act="swap" data-where="session" data-i="${i}">Change</button><button class="btn sm danger-ghost" data-act="s-del-ex" data-i="${i}">Remove</button></div>
        <div class="sets with-rir">
        ${s.log.length ? `<div class="set-row head"><span>Set</span><span>${unit()}</span><span>${esc(u[0].toUpperCase() + u.slice(1))}</span><span>${rir ? 'RIR' : ''}</span><span></span></div>` : '<p class="muted small">No sets logged.</p>'}
        ${s.log.map((x, j) => `<div class="set-row ${x.sub ? 'sub-row' : ''} ${x.warm ? 'warm-row' : ''}">
          <span class="set-n ${x.sub ? 'sub' : ''}">${x.sub ? `<i>↳</i>${esc(E.techOf(x.sub)?.tag || x.sub)}` : x.warm ? 'W' : ++n}</span>
          <input inputmode="decimal" data-field="sw" data-i="${i}" data-j="${j}" value="${x.w ?? ''}" placeholder="—" aria-label="Weight">
          <input inputmode="numeric" data-field="sr" data-i="${i}" data-j="${j}" value="${x.r ?? ''}" placeholder="—" aria-label="Reps">
          ${rir && !x.sub && !x.warm ? `<input inputmode="numeric" class="rir-in" data-field="srir" data-i="${i}" data-j="${j}" value="${x.rir ?? ''}" placeholder="–" aria-label="Reps in reserve">` : '<span></span>'}
          <button class="icon" data-act="s-del-set" data-i="${i}" data-j="${j}" aria-label="Delete set">✕</button></div>`).join('')}
        </div>
        <button class="btn sm ghost" data-act="s-add-set" data-i="${i}">+ Set</button></div>`;
    }).join('')}
    <button class="btn block ghost mt" data-act="add-ex" data-where="session">+ Add exercise</button>
    <label class="check-item inline"><input type="checkbox" data-field="s-deload" ${d.deload ? 'checked' : ''}><span>Deload or light day (don't base future weights on it)</span></label>
    <button class="btn block primary" data-act="session-save">Save changes</button>
    <button class="btn block danger-ghost" data-act="del-session" data-id="${d.id}">Delete workout</button>`;
}
function saveSession() {
  const d = ui.draft, L = lib();
  const at = state.sessions.findIndex(s => s.id === d.id);
  if (at < 0) return;
  const old = state.sessions[at];
  d.name = d.name.trim() || old.name;
  d.minutes = num(d.minutes);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) d.date = old.date;
  const shift = (dayNum(d.date) - dayNum(old.date)) * DAY_MS;
  d.startedAt += shift; d.finishedAt += shift;
  for (const s of d.slots) s.log = s.log.map(({ rir, ...x }) => {
    const k = num(rir);
    return { ...x, w: num(x.w), r: num(x.r), done: true, ...(k != null && { rir: Math.max(0, Math.min(10, k)) }) };
  }).filter(x => x.r);
  d.slots = d.slots.filter(s => s.log.length);
  const day = state.programs[d.programId]?.days.find(x => x.id === d.dayId);
  const r = E.rateSession(d.slots.map(s => ({ ...s, sets: doneWork(s) })), L, d.focus || (day && focusMuscles(day)));
  d.rating = { overall: r.overall, grade: r.grade };
  if (!d.note?.trim()) delete d.note;
  d.updatedAt = Date.now();
  state.sessions[at] = d;
  state.sessions.sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0));
  ui.draft = null; ui.draftDirty = false; ui.preview = null;
  save();
}

// ================= render =================
const views = { today: viewToday, build: viewBuild, program: viewProgram, progress: viewProgress, settings: viewSettings };

function render({ keepScroll = true } = {}) {
  const y = window.scrollY;
  $('#main').innerHTML = views[ui.view]();
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.view === ui.view));
  renderSheet();
  if (keepScroll) window.scrollTo(0, y);
  tickTimer();
  tickClock();
}
function renderSheet() {
  const root = $('#sheet-root');
  const scrollEl = root.querySelector('.sheet');
  const sy = scrollEl?.scrollTop || 0;
  root.innerHTML = sheetHTML(); fitSheet();
  document.body.classList.toggle('sheet-open', !!ui.sheet);
  const ns = root.querySelector('.sheet');
  if (ns) ns.scrollTop = sy;
}
function openSheet(s) { ui.sheet = s; renderSheet(); }
function closeSheet() {
  const sh = ui.sheet;
  // Picking an exercise for a past workout goes back to that workout.
  if (sh?.where === 'session' && (sh.type === 'add' || sh.type === 'swap')) return openSheet({ type: 'session' });
  ui.sheet = null;
  renderSheet();
  if (sh?.type === 'finish') { const msg = saveCheckin(sh); if (msg) { render(); toast(msg, 4200); } }
}

// ================= actions =================
function startWorkout(slots, meta) {
  const L = lib();
  const week = currentWeek(meta.programId);
  state.active = {
    id: uid(), startedAt: Date.now(), date: todayISO(), taken: [], profile: state.settings.activeProfile,
    ...meta,
    slots: slots.map((s, src) => (meta.dayId ? { ...s, src, srcEx: s.subbedFrom || s.ex } : s)).filter(s => L[s.ex] && !s.missing).map(({ byCycle, ...s }) => withSuggestion({ ...s }, week)),
    cycle: week.idx, deload: !!week.deload, rir: E.rirTarget(week), sore: meta.programId ? { ...soreMap() } : {},
  };
  ui.rirAt = ui.nudge = null;
  save({ sync: false });
  keepAwake(true);
  ui.view = 'today';
  window.scrollTo(0, 0);
  render({ keepScroll: false });
}

const mainSets = log => log.filter(x => !x.sub);
const workSets = log => log.filter(x => !x.sub && !x.warm);

// The program slot an active-workout slot came from, for permanent edits.
// Returns { target, cycleOnly } where target is the object holding the rest value.
function programSlotFor(s) {
  const a = state.active;
  if (!a?.programId || !a.dayId || s.src == null) return null;
  const ps = state.programs[a.programId]?.days.find(d => d.id === a.dayId)?.slots?.[s.src];
  if (!ps) return null;
  const cyc = E.slotFor(ps, a.cycle ?? 0);
  if (cyc.ex !== s.srcEx) return null; // the program day was edited since this workout started
  const o = ps.byCycle?.[a.cycle ?? 0];
  return o && o.rest != null ? { target: o, cycleOnly: true } : { target: ps, cycleOnly: false };
}
function setRest(i, v) {
  const s = state.active.slots[i];
  s.rest = Math.max(0, Math.min(900, Math.round(v)));
  const ps = programSlotFor(s);
  const perm = ps && ui.sheet?.perm !== false;
  if (perm) { ps.target.rest = s.rest; ui.preview = null; }
  save({ sync: !!perm });
  closeSheet(); render();
  toast(`Rest set to ${s.rest ? s.rest + ' sec' : 'none'}${perm ? ', saved to the program' : ' for this workout'}.`);
}
// What "+ Set" adds. Once a technique with extra rows (myo, drop, rest-pause, cluster...) has been
// started on the last working set, it adds another of those rows. A per-rep technique (stretch pause,
// slow eccentric, 1½ reps, failure) carries over to the new set. Otherwise it's a straight set.
// Button name for one more row of a technique.
const MORE_LABEL = { myo: 'Myo-rep', drop: 'Drop set', mech: 'Mech drop', rp: 'Rest-pause', cluster: 'Cluster', partials: 'Partials' };
const moreLabel = t => MORE_LABEL[t] || E.techOf(t)?.short || 'Mini-set';
function extraSetTech(s) {
  // The technique in progress: the set that the last checked-off row belongs to.
  let k = -1;
  s.log.forEach((x, n) => { if (x.done) k = n; });
  if (k >= 0) {
    while (k > 0 && s.log[k].sub) k--;
    const T = E.techOf(s.log[k].t);
    if (T?.sub && !s.log[k].warm) return { j: k, row: true, T };
  }
  let j = -1;
  s.log.forEach((x, n) => { if (!x.sub && !x.warm) j = n; });
  const x = s.log[j];
  const T = E.techOf(x?.t);
  if (!T || T.sub) return { j };
  return { j, t: x.t, pct: x.pct, T };
}
// Insert the extra rows a technique needs right after working set j (once).
function addTechRows(s, j, extra = null) {
  const x = s.log[j];
  const T = E.techOf(x.t);
  if (!T?.sub) return;
  let end = j + 1;
  while (s.log[end]?.sub) end++;
  const have = end - (j + 1);
  const want = extra != null ? have + extra : Math.max(have, T.rows);
  const ex = lib()[s.ex];
  const base = +x.w || +s.suggest?.weight || 0;
  const rows = [];
  for (let k = have; k < want; k++) {
    let w = x.w;
    if (x.t === 'drop' && base) w = E.roundTo(base * Math.pow(1 - (x.pct || T.pct) / 100, k + 1), ex?.inc || 5);
    rows.push({ w: w ?? '', r: '', done: false, sub: x.t });
  }
  s.log.splice(end, 0, ...rows);
}
// After finishing row j: rest inside a technique, or the normal rest once its rows are done.
function restAfter(s, j) {
  const x = s.log[j];
  const next = s.log[j + 1];
  if (next?.sub) return E.techOf(next.sub)?.rest ?? 0;
  if (x.t === 'superset' || s.rest === 0) return 0;
  if (x.warm) return Math.min(s.rest, 60);
  return s.rest;
}

function withSuggestion(slot, week) {
  const ex = lib()[slot.ex];
  const sg = E.suggest(ex, slot, history(slot.ex), week, { hold: !!state.pain?.[slot.ex], unit: unit() });
  slot.suggest = sg;
  slot.log = Array.from({ length: sg.sets }, () => ({ w: sg.weight ?? '', r: '', done: false }));
  // Program preset, e.g. { t: 'drop', on: 'last' } or { t: 'eccentric', on: 'all' }.
  const it = slot.intensity;
  if (it && E.techOf(it.t)) {
    const n = slot.log.length;
    const idx = it.on === 'all' ? [...Array(n).keys()] : it.on === 'first' ? [0] : [n - 1];
    idx.forEach(j => { slot.log[j].t = it.t; if (it.pct) slot.log[j].pct = it.pct; });
  }
  return slot;
}

// Sets not checked off yet: main and warm-up rows. Unchecked extra rows (drops, myo
// mini-sets) are optional and are dropped quietly on finish.
function unloggedSets() {
  const out = [];
  state.active.slots.forEach((s, i) => s.log.forEach((x, j) => { if (!x.done && !x.sub) out.push({ i, j }); }));
  return out;
}
// Fill a row from what is shown (typed value, else the suggestion) and mark it done.
function logRow(i, j) {
  const s = state.active.slots[i], x = s.log[j];
  const ph = unloggedPlaceholders(s, j);
  if (x.w === '' || x.w == null) x.w = ph.w;
  if (x.r === '' || x.r == null) x.r = ph.r;
  if (!x.r) return false;
  x.done = true;
  return true;
}
function unloggedPlaceholders(s, j) {
  const x = s.log[j];
  const prev = s.log.slice(0, j).reverse().find(p => p.done && !p.sub && !!p.warm === !!x.warm && p.w !== '' && p.w != null);
  if (x.warm) {
    const wu = E.warmups(lib()[s.ex], +(s.log.find(y => !y.warm && !y.sub && y.w !== '' && y.w != null)?.w || s.suggest?.weight));
    const k = s.log.slice(0, j).filter(y => y.warm).length;
    return { w: prev?.w ?? wu[k]?.w ?? '', r: prev?.r ?? wu[k]?.r ?? '' };
  }
  return { w: prev?.w ?? s.suggest?.weight ?? '', r: prev?.r ?? s.suggest?.reps ?? '' };
}
function dropOptionalRows() {
  for (const s of state.active.slots) s.log = s.log.filter(x => x.done || !x.sub);
}
function tryFinish() {
  if (unloggedSets().length) { openSheet({ type: 'unlogged' }); return; }
  closeSheet();
  dropOptionalRows();
  finishWorkout();
}

function finishWorkout() {
  const a = state.active;
  const L = lib();
  const done = a.slots.filter(s => s.log.some(x => x.done));
  if (!done.length && !confirm('No sets are checked off. Save anyway?')) return;
  // PR detection by estimated 1RM.
  const prs = [];
  for (const s of done) {
    if (E.repUnit(L[s.ex]) !== 'reps') continue;
    const best = Math.max(0, ...s.log.filter(x => x.done && x.w && x.r && !x.sub && !x.warm).map(x => E.e1rm(+x.w, +x.r)));
    const prev = Math.max(0, ...history(s.ex).flatMap(h => h.sets.map(x => E.e1rm(x.w, x.r))));
    if (best && prev && best > prev) prs.push(`${L[s.ex].name} (e1RM ${Math.round(best)} ${unit()})`);
  }
  const rating = E.rateSession(a.slots.map(s => ({ ...s, sets: doneWork(s) })), L, a.focus);
  const week = currentWeek(a.programId); // for workouts started before these were stored at the start
  const minutes = Math.round((Date.now() - a.startedAt) / 60000);
  const session = {
    id: a.id, date: a.date, name: a.name, programId: a.programId, dayId: a.dayId, profile: a.profile,
    startedAt: a.startedAt, finishedAt: Date.now(), updatedAt: Date.now(), minutes,
    rating: { overall: rating.overall, grade: rating.grade },
    focus: a.focus, week: a.cycle ?? week.idx, deload: a.deload ?? !!week.deload, rir: a.rir !== undefined ? a.rir : E.rirTarget(week),
    ...(a.note?.trim() && { note: a.note.trim() }),
    slots: a.slots.map(({ suggest, src, srcEx, stash, split, splitKeep, adj, soreAdj, ...s }) => ({ ...s, log: s.log.map(x => ({ w: x.w === '' || x.w == null ? null : +x.w, r: x.r === '' ? null : +x.r, done: x.done, ...(x.t && { t: x.t }), ...(x.sub && { sub: x.sub }), ...(x.warm && { warm: true }), ...(x.rir != null && { rir: x.rir }) })) })),
  };
  state.sessions.push(session);
  if (a.programId && a.dayId && state.programs[a.programId]) {
    const p = state.programs[a.programId];
    const idx = p.days.findIndex(d => d.id === a.dayId);
    if (idx >= 0) { advanceRotation(p, idx); markReached(p.id, a.date); }
  }
  state.active = null;
  ui.previewDay = null;
  ui.preview = null;
  save();
  keepAwake(false);
  render({ keepScroll: false });
  window.scrollTo(0, 0);
  // Ask about the muscles this workout trained directly, priority ones first. Not on deloads: sets are fixed there.
  const worked = E.directMuscles(session.slots, L, doneWork).filter(([, n]) => n >= 2).map(([m]) => ({ m }));
  const ask = checkinOn() && session.programId && !session.deload ? priorityFirst(worked).slice(0, 4).map(x => x.m) : [];
  openSheet({ type: 'finish', id: session.id, deload: session.deload, rating, minutes, sets: done.reduce((n, s) => n + doneWork(s), 0), prs, ask, fb: {}, pain: [], sore: a.sore || {}, exs: [...new Set(done.map(s => s.ex))] });
}

// Results for the swap / add sheet. Rendered on its own so typing in the search box only
// replaces the list; redrawing the input would close the iPhone keyboard after one letter.
function pickListHTML(sh) {
  const L = lib();
  const cur = sh.type === 'swap' ? (getSlots(sh.where) || [])[sh.i] : null;
  const taken = sh.where === 'active' ? state.active.taken : [];
  const c = ctx(taken);
  const used = usedIds(sh.where);
  if (cur?.subbedFrom) used.delete(cur.subbedFrom);
  const q = (sh.q || '').trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const hit = e => words.every(w => e.name.toLowerCase().includes(w) || Object.keys(e.muscles).some(m => MUSCLES[m].toLowerCase().includes(w)) || (PATTERNS[e.pattern] || '').toLowerCase().includes(w));
  let list;
  if (cur && L[cur.ex] && !q) {
    list = E.substitutes(cur.ex, L, c, used, 12).map(r => ({ ex: r.ex, sub: `${Math.round(r.sim * 100)}% match` }));
  } else {
    list = Object.values(L)
      .filter(e => e.id !== cur?.ex && !used.has(e.id) && (sh.all || e.id === cur?.subbedFrom || (q && E.isAvailable(e, ctx([]))) || E.isAvailable(e, c)) && (!q || hit(e)))
      .sort((a, b) => E.quality(b) - E.quality(a)).slice(0, 40)
      .map(e => ({ ex: e, sub: Object.entries(e.muscles).filter(([, w]) => w >= 1).map(([m]) => MUSCLES[m]).join(', ') }));
  }
  return list.map(({ ex, sub }) => {
    const er = E.rateExercise(ex);
    return `<li><button data-act="pick-ex" data-id="${ex.id}"><span class="chip ${gradeClass(er.grade)}">${er.grade}</span><span class="pick-name"><b>${esc(ex.name)}</b><span class="muted">${esc(sub)} · stretch ${ex.len}/5 · SFR ${ex.sfr}/5</span></span></button></li>`;
  }).join('') || `<li class="muted">${q ? 'No matches. Try another word, or tick "Include equipment not in this profile".' : 'No matches with this equipment.'}</li>`;
}

function applySwap(where, i, newId, takenMark) {
  const slots = getSlots(where);
  const old = slots[i];
  if (where === 'active' && takenMark) state.active.taken.push(old.ex);
  if (where === 'active' && newId === old.subbedFrom) state.active.taken = state.active.taken.filter(id => id !== newId);

  // Undo: going back to the original restores it exactly as it was before the swap,
  // including sets already logged, and removes the split-off copy if there is one.
  if (where === 'active' && newId === old.subbedFrom && old.stash?.ex === newId) {
    const prev = slots[i - 1];
    const wasSplit = old.split && prev?.ex === newId && prev.splitKeep;
    slots.splice(wasSplit ? i - 1 : i, wasSplit ? 2 : 1, old.stash);
    persistFor(where);
    return;
  }

  // Swaps made before undo existed carried the log over: going back just renames the exercise.
  if (where === 'active' && newId === old.subbedFrom && !old.stash) {
    const back = { ...old, ex: newId, missing: false };
    delete back.subbedFrom;
    slots[i] = back;
    persistFor(where);
    return;
  }

  const next = { ...old, ex: newId, subbedFrom: old.subbedFrom || old.ex, missing: false };
  delete next.stash; delete next.split; delete next.splitKeep;
  if (next.subbedFrom === newId) delete next.subbedFrom;
  if (where !== 'active') { slots[i] = next; persistFor(where); return; }

  // Keep the very first original while nothing new has been logged (A → B → C, back to A).
  const stash = old.stash && !old.log.some(x => x.done) ? old.stash : (({ stash: _s, ...o }) => JSON.parse(JSON.stringify(o)))(old);
  const week = currentWeek(state.active.programId);
  const done = old.log.filter(x => x.done);
  if (!done.length) {
    withSuggestion(next, week);
    next.stash = stash;
    if (old.split) next.split = true;
    slots[i] = next;
  } else {
    // Mid-exercise swap: finished sets stay with the original exercise; the new one gets
    // only the sets that were left, with a fresh log.
    const keep = { ...old, log: done, sets: done.filter(x => !x.sub && !x.warm).length || done.length, splitKeep: true };
    delete keep.group; delete keep.stash; delete keep.split;
    const left = Math.max(1, old.log.filter(x => !x.done && !x.sub && !x.warm).length);
    withSuggestion(next, week);
    while (next.log.length < left) next.log.push({ w: next.suggest?.weight ?? '', r: '', done: false });
    next.log = next.log.slice(0, left);
    next.sets = left;
    next.stash = stash;
    next.split = true;
    slots.splice(i, 1, keep, next);
  }
  persistFor(where);
}

function autoTaken(where, i) {
  const slots = getSlots(where);
  const L = lib();
  const taken = where === 'active' ? [...state.active.taken, slots[i].ex] : [slots[i].ex];
  const alt = E.substitutes(slots[i].ex, L, ctx(taken), usedIds(where), 1)[0];
  if (!alt) { toast('No substitute available with this equipment.'); return; }
  applySwap(where, i, alt.ex.id, true);
  toast(`Swapped to ${alt.ex.name}`);
  closeSheet();
  render();
}

function newSlot(exId) {
  const ex = lib()[exId];
  const scheme = ex.compound ? { reps: [6, 10], rest: 150 } : ['lateral_raise', 'calf', 'tib_raise', 'rear_delt'].includes(ex.pattern) ? { reps: [12, 20], rest: 75 } : { reps: [10, 15], rest: 90 };
  return { ex: exId, sets: 3, ...scheme };
}

function exportProgram(p) {
  const L = lib();
  const custom = {};
  p.days.forEach(d => d.slots.forEach(s => { if (L[s.ex]?.custom) custom[s.ex] = state.customExercises[s.ex]; }));
  const slotOut = ({ ex, sets, reps, rest, tech, note, group, intensity, byCycle }) => ({ ex, sets, reps, rest, ...(tech && { tech }), ...(note && { note }), ...(group && { group }), ...(intensity && { intensity }), ...(byCycle && { byCycle }) });
  const out = {
    type: 'program', name: p.name,
    ...(p.cycles?.length && { cycles: p.cycles }),
    days: p.days.map(({ name, focus, rest, slots }) => (rest ? { name, rest: true } : { name, focus, slots: slots.map(slotOut) })),
    customExercises: custom,
  };
  return JSON.stringify(out, null, 1);
}

function findByName(name) {
  const n = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const L = lib();
  let best = null, bestScore = 0;
  for (const e of Object.values(L)) {
    const en = e.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (en === n) return e.id;
    const sc = en.includes(n) || n.includes(en) ? Math.min(en.length, n.length) / Math.max(en.length, n.length) : 0;
    if (sc > bestScore) { bestScore = sc; best = e.id; }
  }
  return bestScore > 0.6 ? best : null;
}

function doImport(text, target = 'auto') {
  let data;
  try { data = JSON.parse(text.trim().replace(/^```(json)?|```$/g, '')); } catch { throw new Error('That is not valid JSON. Paste the whole block, including the first { and last }.'); }
  if (data.sessions && data.programs) {
    if (!confirm('This is a full backup. Replace all data on this device with it?')) return null;
    replaceState(data);
    return 'Backup restored.';
  }
  if (data.type !== 'program' || !Array.isArray(data.days)) throw new Error('Expected {"type":"program","days":[...]}');
  Object.assign(state.customExercises, data.customExercises || {});
  const L = lib();
  const problems = [];
  const parseReps = r => (Array.isArray(r) ? r.map(Number) : String(r || '8-12').split(/[-–]/).map(Number).concat([NaN]).slice(0, 2).map((v, k, arr) => (isNaN(v) ? (k ? arr[0] : 10) : v)));
  const resolveEx = (ex, name) => {
    const id = L[ex] ? ex : findByName(name || ex || '');
    if (!id) problems.push(name || ex);
    return id || ex;
  };
  const days = data.days.map((d, di) => (d.rest ? { id: uid(), name: d.name || 'Rest', rest: true, slots: [] } : {
    id: uid(), name: d.name || `Day ${di + 1}`, focus: E.FOCUS[d.focus] ? d.focus : 'full', muscles: d.muscles,
    slots: (d.slots || []).map(s => {
      const id = resolveEx(s.ex, s.name);
      const ex = L[id];
      const slot = {
        ex: id, sets: +s.sets || 3, reps: parseReps(s.reps),
        rest: s.rest != null && !isNaN(+s.rest) ? +s.rest : (ex?.compound ? 150 : 90),
      };
      if (s.tech) slot.tech = String(s.tech);
      if (s.note) slot.note = String(s.note);
      if (s.group) slot.group = String(s.group);
      if (s.intensity && E.techOf(s.intensity.t)) slot.intensity = { t: s.intensity.t, on: s.intensity.on || 'last', ...(s.intensity.pct && { pct: +s.intensity.pct }) };
      if (Array.isArray(s.byCycle)) slot.byCycle = s.byCycle.map(o => {
        if (!o) return null;
        const c = { ...o };
        if (c.ex) c.ex = resolveEx(c.ex, c.name);
        delete c.name;
        if (c.reps) c.reps = parseReps(c.reps);
        if (c.sets != null) c.sets = +c.sets;
        return c;
      });
      return slot;
    }),
  }));
  if (!days.some(d => !d.rest)) throw new Error('The program has no training days.');
  const cycles = Array.isArray(data.cycles) ? data.cycles.map((c, i) => ({ label: c.label || `Cycle ${i + 1}`, ...(c.effort && { effort: String(c.effort) }), ...(c.rir != null && { rir: String(c.rir) }), ...(c.deload && { deload: true }) })) : null;
  const name = data.name || 'Imported program';
  const existing = target === 'new' ? null
    : target === 'auto' ? Object.values(state.programs).find(x => x.name.trim().toLowerCase() === name.trim().toLowerCase())
    : state.programs[target];
  if (existing) {
    const msg = updateProgram(existing, { name, days, cycles });
    return problems.length ? `${msg} ${problems.length} exercise(s) not recognized: ${problems.join(', ')}.` : msg;
  }
  const id = uid();
  state.programs[id] = { id, name, days, ...(cycles?.length && { cycles }) };
  // Starting point: a past startDate places the program where that schedule is today;
  // otherwise startCycle / startDay (1-based), defaulting to the beginning.
  let startDay = (+data.startDay || 1) - 1, startCycle = (+data.startCycle || 1) - 1;
  if (/^\d{4}-\d{2}-\d{2}$/.test(data.startDate || '') && data.startDate <= todayISO()) {
    const pos = datePos(state.programs[id], data.startDate);
    startDay = pos.dayIdx; startCycle = pos.cycleIdx;
  }
  state.rotation[id] = Math.max(0, Math.min(days.length - 1, startDay));
  state.cycleIdx = state.cycleIdx || {};
  state.cycleIdx[id] = cycles?.length ? Math.max(0, Math.min(cycles.length - 1, startCycle)) : 0;
  markReached(id, isoShift(todayISO(), -1));
  state.settings.activeProgram = id;
  save();
  return problems.length ? `Imported. ${problems.length} exercise(s) not recognized: ${problems.join(', ')}. Tap them to choose a match.` : `Imported “${state.programs[id].name}” and set it active.`;
}

// Replace a program's contents in place. Keeps its id, the ids of matching days (so history
// and an in-progress workout still line up), the current day, the current cycle and the
// rest-day anchor. Exercise history is keyed by exercise, so load suggestions carry over.
function updateProgram(p, { name, days, cycles }) {
  const oldDays = p.days;
  const curId = oldDays[(state.rotation[p.id] || 0) % oldDays.length]?.id;
  const curIdx = (state.rotation[p.id] || 0) % oldDays.length;
  const taken = new Set();
  const norm = x => x.trim().toLowerCase();
  // Match by name first, then by position for days that were renamed.
  days.forEach(d => { const od = oldDays.find(o => !taken.has(o.id) && norm(o.name) === norm(d.name) && !!o.rest === !!d.rest); if (od) { d.id = od.id; taken.add(od.id); } });
  days.forEach((d, i) => { if (taken.has(d.id)) return; const od = oldDays[i]; if (od && !taken.has(od.id) && !!od.rest === !!d.rest) { d.id = od.id; taken.add(od.id); } });
  p.name = name;
  p.days = days;
  if (cycles?.length) p.cycles = cycles; else delete p.cycles;
  let at = days.findIndex(d => d.id === curId);
  if (at < 0) at = Math.min(curIdx, days.length - 1);
  state.rotation[p.id] = at;
  state.cycleIdx = state.cycleIdx || {};
  if (p.cycles) state.cycleIdx[p.id] = Math.min(state.cycleIdx[p.id] || 0, p.cycles.length - 1);
  else delete state.cycleIdx[p.id];
  ui.preview = null;
  save();
  const w = currentWeek(p.id);
  return `Updated “${p.name}”. You're still on ${days[at].name}${p.cycles ? `, ${w.label}` : ''}.`;
}

function deleteProgram(id) {
  if (Object.keys(state.programs).length < 2) { toast('Keep at least one program.'); return; }
  const p = state.programs[id];
  if (state.active?.programId === id) { toast('Finish or discard the workout in progress first.'); return; }
  if (!confirm(`Delete “${p.name}”? Logged workouts and lift history are kept.`)) return;
  delete state.programs[id];
  delete state.rotation[id];
  if (state.cycleIdx) delete state.cycleIdx[id];
  if (state.lastDone) delete state.lastDone[id];
  if (state.settings.activeProgram === id) state.settings.activeProgram = Object.keys(state.programs)[0];
  ui.preview = null; ui.editDay = null;
  save(); render(); toast(`Deleted “${p.name}”.`);
}

function download(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const actions = {
  nav: el => { ui.view = el.dataset.view; ui.editDay = null; render({ keepScroll: false }); window.scrollTo(0, 0); },
  close: () => {
    if (ui.sheet?.type === 'session') {
      if (ui.draftDirty && !confirm('Close without saving your changes?')) return;
      ui.draft = null; ui.draftDirty = false;
    }
    closeSheet();
  },
  'pick-day': el => { ui.previewDay = el.dataset.id; ui.preview = null; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); },
  start: () => {
    const p = program();
    const day = p.days.find(d => d.id === ui.preview.dayId);
    startWorkout(withSore(ui.preview.slots, currentWeek()), { programId: p.id, dayId: day.id, name: day.name, focus: focusMuscles(day) });
  },
  'sheet-profile': () => openSheet({ type: 'profile' }),
  profile: el => { state.settings.activeProfile = el.dataset.id; ui.preview = null; save(); if (el.dataset.close) closeSheet(); render(); },
  'go-settings': () => { closeSheet(); ui.view = 'settings'; render({ keepScroll: false }); },
  swap: el => openSheet({ type: 'swap', where: el.dataset.where, i: +el.dataset.i }),
  'add-ex': el => openSheet({ type: 'add', where: el.dataset.where }),
  'pick-ex': el => {
    const sh = ui.sheet;
    if (sh.where === 'session') {
      if (sh.type === 'swap') { ui.draft.slots[sh.i].ex = el.dataset.id; delete ui.draft.slots[sh.i].subbedFrom; }
      else ui.draft.slots.push({ ...newSlot(el.dataset.id), log: [{ w: null, r: null, done: true }] });
      ui.draftDirty = true;
      return closeSheet();
    }
    if (sh.type === 'swap') applySwap(sh.where, sh.i, el.dataset.id, false);
    else {
      const slot = newSlot(el.dataset.id);
      if (sh.where === 'active') withSuggestion(slot, currentWeek(state.active.programId));
      getSlots(sh.where).push(slot);
      persistFor(sh.where);
    }
    closeSheet(); render();
  },
  taken: el => autoTaken(el.dataset.where, +el.dataset.i),
  video: el => openSheet({ type: 'video', id: el.dataset.ex }),
  'ex-menu': el => openSheet({ type: 'ex-menu', i: +el.dataset.i }),
  lift: el => {
    const i = el.dataset.i != null ? +el.dataset.i : null;
    let j = el.dataset.j != null ? +el.dataset.j : null;
    if (i != null && j == null) { // from the card: aim at the next unfinished working set
      const log = state.active?.slots[i]?.log || [];
      j = log.findIndex(x => !x.done && !x.sub && !x.warm);
      if (j < 0) j = null;
    }
    openSheet({ type: 'lift', ex: el.dataset.ex, i: j == null ? null : i, j });
  },
  'pct-apply': el => {
    const sh = ui.sheet;
    let w = +el.dataset.w;
    if (el.dataset.custom) {
      const p = parseFloat(sh.pct);
      if (!p) return toast('Enter a percentage.');
      w = roundLoad(liftStats(sh.ex).e1rm * p / 100);
    }
    applyWeight(sh.i, sh.j, w);
    closeSheet(); render();
    toast(`${fmtW(w)} ${unit()} set.`);
  },
  sets: el => {
    const s = editTarget(el.dataset.where, +el.dataset.i, 'sets');
    s.sets = Math.max(1, Math.min(10, s.sets + +el.dataset.d));
    persistFor(el.dataset.where); render();
  },
  up: el => {
    const slots = getSlots(el.dataset.where), i = +el.dataset.i;
    if (i > 0) [slots[i - 1], slots[i]] = [slots[i], slots[i - 1]];
    persistFor(el.dataset.where); if (el.dataset.close) closeSheet(); render();
  },
  'remove-slot': el => {
    getSlots(el.dataset.where).splice(+el.dataset.i, 1);
    persistFor(el.dataset.where); if (el.dataset.close) closeSheet(); render();
  },
  done: el => {
    hideRestAlert();
    const s = state.active.slots[+el.dataset.i];
    const x = s.log[+el.dataset.j];
    const j = +el.dataset.j;
    if (!x.done) {
      if (x.warm) {
        const wu = E.warmups(lib()[s.ex], +(s.log.find(y => !y.warm && !y.sub && y.w !== '' && y.w != null)?.w || s.suggest?.weight));
        const k = s.log.slice(0, j).filter(y => y.warm).length;
        if ((x.w === '' || x.w == null) && wu[k]) x.w = wu[k].w;
        if (x.r === '' && wu[k]) x.r = wu[k].r;
      } else {
        const prevW = s.log.slice(0, j).reverse().find(p => !p.warm && p.w !== '' && p.w != null)?.w;
        if (x.w === '' || x.w == null) x.w = prevW ?? s.suggest?.weight ?? '';
        const subReps = x.sub ? E.techOf(x.sub)?.reps : null;
        if (x.r === '' && (x.sub ? subReps : s.suggest?.reps)) x.r = x.sub ? subReps : s.suggest.reps;
      }
      x.done = true;
      ui.rirAt = ui.nudge = null;
      if (!x.sub && !x.warm && x.rir == null && rirOn(lib()[s.ex])) {
        if (TO_FAILURE.has(x.t)) x.rir = 0; else if (!state.active.deload) ui.rirAt = x; // no RIR question on deloads
      }
      if (!x.sub && E.techOf(x.t)?.sub) addTechRows(s, j);
      const isLast = j === s.log.length - 1 && +el.dataset.i === state.active.slots.length - 1;
      const rest = restAfter(s, j);
      const next = s.log[j + 1];
      if (isLast) {}
      else if (rest > 0) startTimer(rest);
      else if (next?.sub) toast(next.sub === 'drop' ? 'Drop the weight and go. No rest.' : `${E.techOf(next.sub).short}: keep going, no rest.`);
      else if (s.group || x.t === 'superset') toast('No rest: straight to the next exercise.');
    } else {
      x.done = false;
      if (ui.rirAt === x) ui.rirAt = null;
      if (ui.nudge?.x === x) ui.nudge = null;
      // Unchecking a working set drops its extra rows if none of them were logged yet.
      if (!x.sub) {
        let k = j + 1; while (s.log[k]?.sub) k++;
        const extra = s.log.slice(j + 1, k);
        if (extra.length && extra.every(r => !r.done)) s.log.splice(j + 1, extra.length);
      }
    }
    save({ sync: false }); render();
  },
  'rir-open': el => { const x = state.active.slots[+el.dataset.i].log[+el.dataset.j]; ui.rirAt = ui.rirAt === x ? null : x; render(); },
  'rir-set': el => {
    const i = +el.dataset.i, j = +el.dataset.j, v = +el.dataset.v;
    const s = state.active.slots[i], x = s.log[j], ex = lib()[s.ex];
    ui.rirAt = ui.nudge = null;
    if (x.rir === v) delete x.rir;
    else {
      x.rir = v;
      const [lo, hi] = s.reps, w = +x.w, r = +x.r;
      // Off plan: compare with the suggested reps, or with the rep range if you picked your own weight.
      const plan = s.suggest?.weight === w ? s.suggest.reps : Math.max(lo, Math.min(hi, r));
      const load = x.done && !state.active.deload ? E.nextSetLoad(ex, { w, r, rir: v }, plan, E.rirTarget(currentWeek(state.active.programId)), !!state.pain?.[s.ex]) : null;
      if (load) ui.nudge = { x, w: load, up: load > w };
    }
    save({ sync: false }); render();
  },
  nudge: el => {
    const i = +el.dataset.i, j = +el.dataset.j, w = ui.nudge.w;
    state.active.slots[i].log.forEach((x, k) => { if (k > j && !x.done && !x.warm && !x.sub) x.w = w; });
    ui.nudge = null;
    save({ sync: false }); render(); toast(`Next sets: ${fmtW(w)} ${unit()}.`);
  },
  sore: el => {
    const m = { ...soreMap() }, k = el.dataset.m;
    if (m[k] === el.dataset.v) delete m[k]; else m[k] = el.dataset.v;
    state.sore = { date: todayISO(), m };
    save(); render();
  },
  felt: el => {
    const { m, k, v } = el.dataset, fb = ui.sheet.fb;
    fb[m] = { ...fb[m], [k]: fb[m]?.[k] === v ? undefined : v };
    renderSheet();
  },
  'show-pain': () => { ui.sheet.showPain = true; renderSheet(); },
  pain: el => { const id = el.dataset.ex, sh = ui.sheet; sh.pain = sh.pain.includes(id) ? sh.pain.filter(x => x !== id) : [...sh.pain, id]; renderSheet(); },
  'adj-reset': el => { delete state.volAdj[adjKey(program().id, el.dataset.id)]; ui.preview = null; save(); render(); toast('Back to the program\'s sets.'); },
  priority: el => { const m = el.dataset.m, p = priority(); state.settings.priority = p.includes(m) ? p.filter(x => x !== m) : [...p, m]; save(); render(); },
  // notes
  'ex-note': el => openSheet({ type: 'ex-note', ex: el.dataset.ex, text: exNote(el.dataset.ex) }),
  'exnote-save': () => { const { ex, text } = ui.sheet; state.exNotes = { ...state.exNotes, [ex]: { text: text.trim(), at: Date.now() } }; save(); closeSheet(); render(); },
  // plates
  plates: el => {
    const ex = lib()[el.dataset.ex], i = el.dataset.i != null ? +el.dataset.i : null;
    const s = i != null ? state.active?.slots[i] : null;
    const j = s ? s.log.findIndex(x => !x.done && !x.sub && !x.warm) : -1;
    const w = s ? (j >= 0 ? s.log[j].w : workSets(s.log).pop()?.w) || s.suggest?.weight : '';
    openSheet({ type: 'plates', ex: ex.id, i: j >= 0 ? i : null, j, w: w || '', ...plateSetup(ex) });
  },
  'plate-sides': el => { const sh = ui.sheet; sh.sides = +el.dataset.v; rememberPlates(sh); renderSheet(); },
  'plate-size': el => { const p = +el.dataset.p, on = plateSizes(); savePlates({ [unit()]: on.includes(p) ? on.filter(x => x !== p) : [...on, p].sort((a, b) => b - a) }); renderSheet(); },
  'plate-use': el => { const sh = ui.sheet, w = +el.dataset.w; applyWeight(sh.i, sh.j, w); closeSheet(); render(); toast(`${fmtW(w)} ${unit()} set.`); },
  // past workouts
  'open-session': el => {
    const s = state.sessions.find(x => x.id === el.dataset.id);
    ui.draft = structuredClone(s);
    ui.draft.deload = E.isDeloadSession(s);
    ui.draft.slots.forEach(sl => { sl.log = sl.log.filter(x => x.done); });
    ui.draftDirty = false;
    openSheet({ type: 'session' });
  },
  's-add-set': el => { const log = ui.draft.slots[+el.dataset.i].log; log.push({ w: workSets(log).pop()?.w ?? null, r: null, done: true }); ui.draftDirty = true; renderSheet(); },
  's-del-set': el => { ui.draft.slots[+el.dataset.i].log.splice(+el.dataset.j, 1); ui.draftDirty = true; renderSheet(); },
  's-del-ex': el => { ui.draft.slots.splice(+el.dataset.i, 1); ui.draftDirty = true; renderSheet(); },
  'session-save': () => { saveSession(); closeSheet(); render(); toast('Workout updated.'); },
  'more-sessions': () => { ui.sessShown += 40; render(); },
  // weekly sets and body
  'vol-week': el => { ui.volWeek = Math.max(0, ui.volWeek + +el.dataset.d); render(); },
  'vol-muscle': el => { ui.volMuscle = ui.volMuscle === el.dataset.m ? null : el.dataset.m; render(); },
  'body-key': el => { ui.bodyKey = el.dataset.v; render(); },
  'body-save': () => {
    const val = f => num(document.querySelector(`[data-field="${f}"]`)?.value);
    const date = document.querySelector('[data-field="body-date"]')?.value || todayISO();
    const w = val('body-w'), waist = val('body-waist');
    if (w == null && waist == null) return toast('Enter a weight or waist first.');
    const old = state.body?.[date] || {};
    state.body = { ...state.body, [date]: { w: w ?? old.w ?? null, waist: waist ?? old.waist ?? null, at: Date.now() } };
    save(); render(); toast('Saved.');
  },
  'body-del': el => { if (!confirm(`Delete the entry for ${fmtDate(el.dataset.d)}?`)) return; state.body = { ...state.body, [el.dataset.d]: { at: Date.now() } }; save(); render(); },
  'set-tech': el => openSheet({ type: 'set-tech', i: +el.dataset.i, j: +el.dataset.j }),
  'pick-tech': el => {
    const { i, j } = ui.sheet;
    const s = state.active.slots[i];
    const x = s.log[j];
    // Changing technique clears unfinished extra rows from the old one.
    let k = j + 1; while (s.log[k]?.sub) k++;
    const extra = s.log.slice(j + 1, k);
    if (extra.every(r => !r.done)) s.log.splice(j + 1, extra.length);
    delete x.pct;
    if (el.dataset.t === 'warm') { x.warm = true; delete x.t; }
    else { delete x.warm; x.t = el.dataset.t || undefined; if (!x.t) delete x.t; }
    if (x.done && E.techOf(x.t)?.sub) addTechRows(s, j);
    save({ sync: false }); closeSheet(); render();
  },
  'tech-more': el => {
    const { i, j } = ui.sheet;
    const s = state.active.slots[i];
    if (+el.dataset.d > 0) addTechRows(s, j, 1);
    else { let k = j + 1; while (s.log[k]?.sub) k++; if (k > j + 1) s.log.splice(k - 1, 1); }
    save({ sync: false }); renderSheet(); render();
  },
  'add-warm': el => {
    const s = state.active.slots[+el.dataset.i];
    let at = 0; while (s.log[at]?.warm) at++;
    s.log.splice(at, 0, { w: '', r: '', done: false, warm: true });
    save({ sync: false }); render();
  },
  'rest-edit': el => { const s = state.active.slots[+el.dataset.i]; openSheet({ type: 'rest', i: +el.dataset.i, perm: true, custom: s.rest }); },
  'rest-pick': el => {
    const v = el.dataset.custom ? parseInt(ui.sheet.custom, 10) : +el.dataset.s;
    if (isNaN(v)) return toast('Enter a number of seconds.');
    setRest(ui.sheet.i, v);
  },
  'tech-add': el => { const s = state.active.slots[+el.dataset.i]; addTechRows(s, +el.dataset.j, 1); save({ sync: false }); render(); },
  'add-set': el => {
    const s = state.active.slots[+el.dataset.i];
    const t = el.dataset.plain ? {} : extraSetTech(s);
    if (t.row) addTechRows(s, t.j, 1); // another myo mini-set, drop, rest-pause round, etc.
    else { const last = workSets(s.log).pop(); s.log.push({ w: last?.w ?? '', r: '', done: false, ...(t.t && { t: t.t }), ...(t.pct && { pct: t.pct }) }); }
    save({ sync: false }); render();
  },
  'del-set': el => { const s = state.active.slots[+el.dataset.i]; if (s.log.length > 1) { if (s.log[s.log.length - 1].sub) s.log.pop(); else if (workSets(s.log).length > 1 || s.log[s.log.length - 1].warm) s.log.pop(); } save({ sync: false }); render(); },
  'toggle-rating': () => { ui.showRating = !ui.showRating; render(); },
  finish: () => tryFinish(),
  'ul-done': el => {
    if (!logRow(+el.dataset.i, +el.dataset.j)) return toast('Enter the reps first.');
    save({ sync: false });
    if (!unloggedSets().length) return tryFinish();
    renderSheet(); render();
  },
  'ul-skip': el => {
    state.active.slots[+el.dataset.i].log.splice(+el.dataset.j, 1);
    save({ sync: false });
    if (!unloggedSets().length) return tryFinish();
    renderSheet(); render();
  },
  'ul-all-done': () => {
    const left = unloggedSets().filter(({ i, j }) => !logRow(i, j));
    save({ sync: false });
    if (left.length) { renderSheet(); render(); return toast('Some sets need reps. Fill them in or skip them.'); }
    tryFinish();
  },
  'ul-all-skip': () => {
    for (const s of state.active.slots) s.log = s.log.filter(x => x.done);
    save({ sync: false });
    tryFinish();
  },
  discard: () => { if (confirm('Discard this workout? Logged sets will be lost.')) { state.active = null; save({ sync: false }); keepAwake(false); render(); } },
  'timer-add': el => { if (state.active?.timerEnd) { state.active.timerEnd += +el.dataset.s * 1000; state.active.timerTotal += +el.dataset.s; tickTimer(); } },
  'rest-alert-ok': () => hideRestAlert(),
  // Drop the cached app files and the offline worker, then load the current version fresh.
  // Workout data lives in local storage, not these caches, so it is kept.
  'force-update': async () => {
    save({ sync: false });
    try { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); } catch {}
    try { for (const k of await caches.keys()) await caches.delete(k); } catch {}
    location.replace(location.pathname + '?v=' + Date.now());
  },
  'timer-skip': () => { if (state.active) { state.active.timerEnd = null; save({ sync: false }); tickTimer(); } },
  // build
  'b-focus': el => { ui.build.focus = el.dataset.k; ui.build.muscles = [...E.FOCUS[el.dataset.k]]; ui.build.slots = null; render(); },
  'b-muscle': el => { const m = el.dataset.m, b = ui.build; b.muscles = b.muscles.includes(m) ? b.muscles.filter(x => x !== m) : [...b.muscles, m]; b.focus = null; render(); },
  'b-min': el => { ui.build.minutes = +el.dataset.m; render(); },
  'b-gen': () => {
    const b = ui.build;
    if (!b.muscles.length) return toast('Pick at least one muscle.');
    b.seed = (b.seed * 7 + 13) % 100000;
    b.slots = E.generate({ muscles: b.muscles, minutes: b.minutes, seed: b.seed }, lib(), ctx());
    if (!b.slots.length) toast('Nothing fits this equipment profile.');
    render();
  },
  'b-start': () => {
    const b = ui.build;
    const name = b.focus ? `${E.FOCUS_LABEL[b.focus]} (custom)` : 'Custom workout';
    startWorkout(b.slots, { programId: null, dayId: null, name, focus: b.muscles });
  },
  'b-save': () => {
    const b = ui.build;
    const name = prompt('Name for this day', b.focus ? `${E.FOCUS_LABEL[b.focus]} C` : 'Custom day');
    if (!name) return;
    program().days.push({ id: uid(), name, focus: b.focus || 'full', muscles: b.focus ? undefined : [...b.muscles], slots: structuredClone(b.slots) });
    save(); toast('Saved to program.');
  },
  // program
  'edit-day': el => { ui.editDay = ui.editDay === +el.dataset.i ? null : +el.dataset.i; render(); },
  'add-day': () => { const p = program(); p.days.push({ id: uid(), name: `Day ${p.days.length + 1}`, focus: 'full', slots: [] }); ui.editDay = p.days.length - 1; save(); render(); },
  'del-day': el => { const p = program(); if (p.days.length < 2) return toast('A program needs at least one day.'); if (confirm(`Delete ${p.days[+el.dataset.i].name}?`)) { p.days.splice(+el.dataset.i, 1); ui.editDay = null; save(); render(); } },
  'day-up': el => { const d = program().days, i = +el.dataset.i; if (i > 0) { [d[i - 1], d[i]] = [d[i], d[i - 1]]; ui.editDay = i - 1; save(); render(); } },
  'rest-today': () => { state.restOn = todayISO(); ui.preview = null; save(); render(); window.scrollTo({ top: 0, behavior: 'smooth' }); toast('Rest day. Workouts pushed back a day.'); },
  'rest-undo': () => { state.restOn = null; ui.preview = null; save(); render(); },
  'rest-done': el => { const p = program(); advanceRotation(p, +el.dataset.i); markReached(p.id); ui.preview = null; ui.previewDay = null; save(); render(); toast('Rest logged. Next day is up.'); },
  'add-rest': () => { const p = program(); p.days.push({ id: uid(), name: 'Rest', rest: true, slots: [] }); save(); render(); },
  'set-next': el => {
    const p = program();
    state.rotation[p.id] = +el.dataset.i;
    markReached(p.id, isoShift(todayISO(), -1));
    ui.preview = null; ui.previewDay = null; save(); toast('Set as next workout.'); render();
  },
  'prog-new': () => { const name = prompt('Program name'); if (!name) return; const id = uid(); state.programs[id] = { id, name, days: [{ id: uid(), name: 'Day 1', focus: 'full', slots: [] }] }; state.rotation[id] = 0; state.settings.activeProgram = id; ui.editDay = 0; save(); render(); },
  'prog-dup': () => { const p = structuredClone(program()); p.id = uid(); p.name += ' (copy)'; state.programs[p.id] = p; state.rotation[p.id] = 0; state.settings.activeProgram = p.id; save(); render(); },
  'prog-rename': () => { const p = program(); const n = prompt('Rename program', p.name); if (n) { p.name = n; save(); render(); } },
  'prog-del': el => deleteProgram(el.dataset.id || program().id),
  'prog-use': el => { state.settings.activeProgram = el.dataset.id; ui.preview = null; ui.editDay = null; save(); render(); toast(`Now using “${state.programs[el.dataset.id].name}”.`); },
  'prog-export': () => openSheet({ type: 'export', title: 'Export program', text: exportProgram(program()), file: 'program.json' }),
  'sheet-import': el => openSheet({ type: 'import', target: el.dataset.id || 'auto' }),
  'do-import': () => {
    try { const msg = doImport(ui.sheet.text || '', ui.sheet.target || 'auto'); if (msg) { closeSheet(); ui.preview = null; ui.view = 'program'; render({ keepScroll: false }); toast(msg); } }
    catch (e) { ui.sheet.error = e.message; renderSheet(); }
  },
  'copy-export': async () => { try { await navigator.clipboard.writeText(ui.sheet.text); toast('Copied.'); } catch { toast('Copy failed. Select the text and copy it manually.'); } },
  'download-export': () => download(ui.sheet.file, ui.sheet.text),
  'dropbox-export': async () => { try { await saveToDropbox('/exports/' + ui.sheet.file, ui.sheet.text); toast('Saved to Dropbox.'); } catch (e) { toast(e.message); } },
  'dropbox-connect': async () => {
    // Open the window inside the tap so iOS doesn't block it, then point it at Dropbox.
    const w = window.open('', '_blank');
    try { const url = await connectDropbox(); if (w) w.location.href = url; else location.href = url; }
    catch (e) { w?.close(); toast(e.message); }
  },
  'push-enable': async () => { try { await enablePush(); render(); toast('Notifications on.'); } catch (e) { toast(e.message); } },
  'push-test': async () => {
    const c = pushCfg();
    try {
      const r = await pushPost('/schedule', { sub: c.sub, at: Date.now() + 10000 });
      if (!r.ok) throw new Error(`Push server error ${r.status}`);
      toast('Lock your phone now. The test arrives in 10 sec.');
    } catch (e) { toast(e.message); }
  },
  'push-off': async () => { try { (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe(); } catch {} setPush({ on: false, sub: null }); render(); },
  'dropbox-finish': async () => {
    const code = document.querySelector('[data-field="dropbox-code"]')?.value || '';
    if (!code.trim()) return toast('Paste the code from Dropbox first.');
    try { await finishDropboxCode(code); toast('Dropbox connected. Saving…'); render(); await syncNow(); render(); toast('Saved to Dropbox.'); }
    catch (e) { render(); toast(e.message); }
  },
  'dropbox-clear': () => { if (confirm('Disconnect Dropbox on this device? Files already in Dropbox stay there.')) { clearDropbox(); render(); } },
  // progress
  pt: el => { el.closest('svg').nextElementSibling.textContent = el.dataset.label; },
  'del-session': el => { if (confirm('Delete this workout from history?')) { state.sessions = state.sessions.filter(s => s.id !== el.dataset.id); state.deleted.push(el.dataset.id); ui.draft = null; ui.draftDirty = false; ui.preview = null; if (ui.sheet) closeSheet(); save(); render(); } },
  // settings
  'profile-new': () => { const n = prompt('Profile name (e.g. Home, Hotel)'); if (!n) return; const id = uid(); state.profiles[id] = { name: n, equip: ['dumbbell', 'bench', 'incline_bench'] }; state.settings.activeProfile = id; save(); render(); },
  'profile-del': () => { const id = state.settings.activeProfile; if (confirm(`Delete profile “${state.profiles[id].name}”?`)) { delete state.profiles[id]; state.settings.activeProfile = Object.keys(state.profiles)[0]; save(); render(); } },
  'equip-all': () => { profile().equip = Object.keys(EQUIPMENT); ui.preview = null; save(); render(); },
  'equip-none': () => { profile().equip = []; ui.preview = null; save(); render(); },
  restday: el => { const d = +el.dataset.d, r = state.settings.restDays; state.settings.restDays = r.includes(d) ? r.filter(x => x !== d) : [...r, d]; save(); render(); },
  'new-block': () => { if (confirm('Start a new 5-week block now?')) { state.settings.blockBump = blockIndex() + 1; state.settings.mesoStart = programSessions(state.settings.activeProgram).length; ui.preview = null; save(); render(); } },
  unit: el => { state.settings.unit = el.dataset.u; save(); render(); },
  sync: async () => { try { await syncNow(); ui.preview = null; render(); toast('Synced.'); } catch (e) { render(); } },
  'gist-clear': () => { if (confirm('Remove the token from this device? Your Gist is not deleted.')) { localStorage.removeItem('liftapp.gist'); render(); } },
  backup: () => openSheet({ type: 'export', title: 'Full backup', text: JSON.stringify(state), file: `workout-backup-${todayISO()}.json` }),
  reset: () => { if (confirm('Erase all data on this device? (Your Gist copy is not touched.)')) { resetAll(); ui.preview = null; render(); } },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = actions[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el); }
});

// Inputs: update state without a full re-render while typing.
document.addEventListener('input', e => {
  const el = e.target;
  const f = el.dataset.field;
  if (!f) return;
  const i = +el.dataset.i;
  if (f === 'w' || f === 'r') {
    const log = state.active.slots[i].log, j = +el.dataset.j;
    const old = log[j][f];
    log[j][f] = el.value;
    if (f === 'w' && !log[j].warm) log.forEach((x, k) => {
      // Carry the new weight down to later, unfinished sets that matched the old value.
      if (k > j && !x.done && !x.warm && (x.w === '' || x.w == null || String(x.w) === String(old))) {
        x.w = el.value;
        document.querySelectorAll(`[data-field="w"][data-i="${i}"][data-j="${k}"]`).forEach(inp => { inp.value = el.value; });
      }
    });
    save({ sync: false });
  } else if (f === 'rlo' || f === 'rhi' || f === 'rest') {
    const s = editTarget(el.dataset.where, i, f === 'rest' ? 'rest' : 'reps');
    const v = parseInt(el.value, 10);
    if (!isNaN(v)) { if (f === 'rest') s.rest = v; else { s.reps = [...s.reps]; s.reps[f === 'rlo' ? 0 : 1] = v; } persistFor(el.dataset.where); }
  } else if (f === 'day-name') { program().days[i].name = el.value; save(); }
  else if (f === 'profile-name') { profile().name = el.value; save(); }
  else if (f === 'gist-token') setGist({ token: el.value.trim() });
  else if (f === 'gist-id') setGist({ id: el.value.trim() });
  else if (f === 'sheet-q') { ui.sheet.q = el.value; const ul = document.getElementById('pick-list'); if (ul) ul.innerHTML = pickListHTML(ui.sheet); }
  else if (f === 'import-text') ui.sheet.text = el.value;
  else if (f === 'rest-custom') ui.sheet.custom = el.value;
  else if (f === 'pct-custom') {
    ui.sheet.pct = el.value;
    const p = parseFloat(el.value), out = document.getElementById('pct-out');
    if (out) out.textContent = p ? `${fmtW(roundLoad(liftStats(ui.sheet.ex).e1rm * p / 100))} ${unit()}` : '—';
  }
  else if (f === 'wnote') { state.active.note = el.value; save({ sync: false }); }
  else if (f === 'exnote') ui.sheet.text = el.value;
  else if (f === 'plate-w' || f === 'plate-base') {
    const sh = ui.sheet;
    sh[f === 'plate-w' ? 'w' : 'base'] = el.value;
    if (f === 'plate-base') rememberPlates(sh);
    const out = document.getElementById('plate-out');
    if (out) out.innerHTML = plateOut(sh);
  }
  else if (f === 'sw' || f === 'sr' || f === 'srir') { ui.draft.slots[i].log[+el.dataset.j][{ sw: 'w', sr: 'r', srir: 'rir' }[f]] = el.value; ui.draftDirty = true; }
  else if (f === 's-name' || f === 's-min' || f === 's-note' || f === 's-date') { ui.draft[{ 's-name': 'name', 's-min': 'minutes', 's-note': 'note', 's-date': 'date' }[f]] = el.value; ui.draftDirty = true; }
  else if (f === 'dropbox-key') setDropbox({ appKey: el.value.trim() });
  else if (f === 'push-url') setPush({ url: el.value.trim() });
});

document.addEventListener('change', e => {
  const el = e.target;
  const f = el.dataset.field;
  if (!f) return;
  if (f === 'equip') {
    const eq = profile().equip, id = el.dataset.id;
    profile().equip = el.checked ? [...new Set([...eq, id])] : eq.filter(x => x !== id);
    ui.preview = null; save();
  } else if (f === 'logRir' || f === 'checkin') { state.settings[f] = el.checked; ui.preview = null; save(); render(); }
  else if (f === 's-deload') { ui.draft.deload = el.checked; ui.draftDirty = true; }
  else if (f === 'body-date') {
    const v = state.body?.[el.value] || {};
    document.querySelector('[data-field="body-w"]').value = v.w ?? '';
    document.querySelector('[data-field="body-waist"]').value = v.waist ?? '';
  } else if (f === 'rotate') { state.settings.rotate = el.checked; ui.preview = null; save(); render(); }
  else if (f === 'program-select') { state.settings.activeProgram = el.value; ui.editDay = null; ui.preview = null; save(); render(); }
  else if (f === 'week-select') { setWeek(+el.value); ui.preview = null; save(); render(); toast(`Moved to week ${el.value}.`); }
  else if (f === 'cycle-select') { state.cycleIdx = state.cycleIdx || {}; state.cycleIdx[program().id] = +el.value; ui.preview = null; save(); render(); }
  else if (f === 'day-focus') { program().days[+el.dataset.i].focus = el.value; save(); render(); }
  else if (f === 'progress-ex') { ui.progressEx = el.value; render(); }
  else if (f === 'sheet-all') { ui.sheet.all = el.checked; const ul = document.getElementById('pick-list'); if (ul) ul.innerHTML = pickListHTML(ui.sheet); else renderSheet(); }
  else if (f === 'import-target') { ui.sheet.target = el.value; }
  else if (f === 'rest-perm') { ui.sheet.perm = el.checked; }
  else if (f === 'intensity') {
    const s = editTarget(el.dataset.where, +el.dataset.i, 'intensity');
    if (el.value) s.intensity = { t: el.value, on: ALL_SETS_TECH.has(el.value) ? 'all' : 'last' };
    else if (s === getSlots(el.dataset.where)[+el.dataset.i]) delete s.intensity; else s.intensity = null;
    persistFor(el.dataset.where); render();
  }
  else if (['rlo', 'rhi', 'rest', 'day-name', 'w', 'r'].includes(f)) { if (!['w', 'r'].includes(f)) render(); }
});

onSync(() => { if (ui.view === 'settings') render(); });

// Upgrade the stored copy of the built-in program when its revision changes. Keeps the
// current day, cycle and history (updateProgram matches days by name).
function upgradeDefaultProgram() {
  const p = state.programs[DEFAULT_PROGRAM.id];
  if (!p || (p.rev || 1) >= DEFAULT_PROGRAM.rev) return;
  updateProgram(p, { name: p.name, days: structuredClone(DEFAULT_PROGRAM.days), cycles: p.cycles });
  p.rev = DEFAULT_PROGRAM.rev;
  save();
  setTimeout(() => toast('Program updated: new core and low back plan.'), 600);
}

// Keep an open sheet sitting on top of the iPhone keyboard. iOS doesn't shrink fixed
// elements for the keyboard; it scrolls the page instead, which makes the sheet jump.
function fitSheet() {
  const vv = window.visualViewport, el = document.querySelector('.sheet');
  if (!vv || !el) return;
  const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
  el.style.bottom = kb + 'px';
  el.style.maxHeight = el.classList.contains('sheet-swap') || el.classList.contains('sheet-add') ? '' : Math.round(vv.height * 0.92) + 'px';
  if (el.classList.contains('sheet-swap') || el.classList.contains('sheet-add')) el.style.height = Math.round(Math.min(vv.height * 0.92, window.innerHeight * 0.86)) + 'px';
}
window.visualViewport?.addEventListener('resize', fitSheet);
window.visualViewport?.addEventListener('scroll', fitSheet);

// iOS bug: after the keyboard closes (tap a weight/reps box, then tap away), the page can stay
// scrolled/shrunk, so the fixed tab bar and rest timer sit mid-screen with content showing
// below them. Nudge the scroll position and force the fixed layers to re-lay out.
function resyncFixed() {
  const vv = window.visualViewport;
  if (document.activeElement?.matches?.('input, textarea, select')) return; // keyboard still up
  if (vv && window.innerHeight - vv.height - vv.offsetTop > 80) return; // keyboard still animating
  const y = window.scrollY;
  window.scrollTo(0, y + 1);
  window.scrollTo(0, y);
  document.querySelectorAll('.tabs, .timer, .clock').forEach(el => {
    const d = el.style.display;
    el.style.display = 'none';
    void el.offsetHeight; // force reflow
    el.style.display = d;
  });
}
const resyncSoon = () => { [60, 250, 600].forEach(ms => setTimeout(resyncFixed, ms)); };
document.addEventListener('focusout', resyncSoon, true);
window.visualViewport?.addEventListener('resize', resyncSoon);
window.addEventListener('pageshow', resyncSoon);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resyncSoon(); });

// iOS scrolls the page on its own when the keyboard opens, and with the fixed timer and tab
// bar it can throw the page to the bottom. After it settles, put the tapped box back in the
// middle of the visible area. Done a few times because iOS scrolls at its own pace.
function centerField(el) {
  const vv = window.visualViewport;
  if (!vv || document.activeElement !== el) return;
  const r = el.getBoundingClientRect();
  const elY = r.top + r.height / 2 + window.scrollY;
  const mid = vv.pageTop + vv.height / 2;
  const delta = elY - mid;
  if (Math.abs(delta) > 40) window.scrollBy(0, delta);
}
document.addEventListener('focusin', e => {
  if (!e.target.matches?.('input[data-field="w"], input[data-field="r"]')) return;
  [120, 350, 650].forEach(ms => setTimeout(() => centerField(e.target), ms));
});

// Tapping a weight or reps box selects its number, so typing replaces it (135 → 145, not 14535).
const NUM_BOXES = ['w', 'r', 'sw', 'sr', 'srir', 'plate-w', 'plate-base', 'body-w', 'body-waist'].map(f => `input[data-field="${f}"]`).join(',');
document.addEventListener('focusin', e => {
  const el = e.target;
  if (!el.matches?.(NUM_BOXES) || !el.value) return;
  const sel = () => { try { el.setSelectionRange(0, el.value.length); } catch {} };
  sel();
  setTimeout(sel, 0); // iOS places the caret after focus; select again once it has
});
// iOS can drop the selection on the tap's mouseup; keep it for that first tap.
document.addEventListener('mouseup', e => {
  const el = e.target;
  if (el.matches?.(NUM_BOXES) && el.dataset.justFocused) e.preventDefault();
  if (el.dataset) delete el.dataset.justFocused;
}, true);
document.addEventListener('focusin', e => { if (e.target.matches?.(NUM_BOXES)) e.target.dataset.justFocused = '1'; }, true);

// New equipment types: add them once to the Commercial Gym profile so the new exercises show up.
function addNewEquipment() {
  const done = state.settings.equipAdded || [];
  const gym = state.profiles.gym;
  let changed = false;
  for (const id of ['iso_lateral', 'ab_machine', 'seated_calf_machine', 'preacher_machine', 'donkey_calf_machine', 'tib_machine', 'hip_thrust_machine', 'kickback_machine', 'rotary_torso', 'belt_squat', 'triceps_machine']) {
    if (done.includes(id)) continue;
    if (gym && !gym.equip.includes(id)) gym.equip.push(id);
    done.push(id); changed = true;
  }
  if (changed) { state.settings.equipAdded = done; ui.preview = null; save(); }
}

// One-time: the hip thrust Kellen logs is the plate-loaded machine. Point the program slots and past
// logs at it, so load suggestions carry over. Leaves every other program edit alone.
function useHipThrustMachine() {
  if (state.settings.hipThrustMachine) return;
  for (const p of Object.values(state.programs)) for (const d of p.days || []) for (const sl of d.slots || []) if (sl.ex === 'hip_thrust') sl.ex = 'machine_hip_thrust';
  for (const s of state.sessions) {
    let hit = false;
    for (const sl of s.slots) if (sl.ex === 'hip_thrust') { sl.ex = 'machine_hip_thrust'; hit = true; }
    if (hit) s.updatedAt = Date.now();
  }
  state.settings.hipThrustMachine = true;
  ui.preview = null;
  save();
}

// One-time: blocks used to be counted from the first workout ever, even after "Start a new block", so
// accessories could rotate mid-block. Keep the current block number and count from the block's start.
function fixBlockCount() {
  const st = state.settings;
  if (st.blockFix) return;
  const p = program(), per = (E.trainingDays(p).length || 1) * E.MESO.length, n = programSessions(p.id).length;
  if (st.mesoStart) st.blockBump = (st.blockBump || 0) + Math.floor(n / per) - Math.floor(Math.max(0, n - st.mesoStart) / per);
  st.blockFix = true;
  if (!st.priority) st.priority = ['chest', 'biceps', 'triceps', 'forearms', 'abs'];
  save();
}

// ================= boot =================
addNewEquipment();
useHipThrustMachine();
fixBlockCount();
upgradeDefaultProgram();
migrateCalendar();
render({ keepScroll: false });
if (state.active) keepAwake(true);
if (gist().token || dropbox().refresh) syncNow().then(() => { useHipThrustMachine(); fixBlockCount(); upgradeDefaultProgram(); migrateCalendar(); ui.preview = null; render(); }).catch(() => {});
// Updates: check for a new version each time the app comes to the front, and reload once
// when it takes over, so a new version applies on the next open instead of the one after.
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    save({ sync: false }); // the workout in progress is in local storage, so a reload is safe
    location.reload();
  });
}
