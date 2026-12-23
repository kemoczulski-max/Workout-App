// Pure logic: availability, substitution, ratings, generation, progression.
import { EXERCISES, MUSCLES } from './exercises.js';

export const FOCUS = {
  push: ['chest', 'front_delts', 'side_delts', 'triceps'],
  pull: ['lats', 'upper_back', 'rear_delts', 'biceps'],
  legs: ['quads', 'hamstrings', 'glutes', 'calves'],
  upper: ['chest', 'lats', 'upper_back', 'side_delts', 'biceps', 'triceps'],
  lower: ['quads', 'hamstrings', 'glutes', 'calves', 'abs'],
  full: ['chest', 'lats', 'upper_back', 'quads', 'hamstrings', 'side_delts'],
};
export const FOCUS_LABEL = { push: 'Push', pull: 'Pull', legs: 'Legs', upper: 'Upper', lower: 'Lower', full: 'Full Body' };

// Session effective-set targets per muscle [min, max] (advanced, each muscle trained 2x/week).
const SMALL = new Set(['tibialis', 'side_delts', 'rear_delts', 'biceps', 'triceps', 'calves', 'abs', 'traps', 'forearms', 'adductors', 'front_delts']);
export const sessionTarget = m => (m === 'front_delts' ? [3, 9] : SMALL.has(m) ? [4, 9] : [6, 11]);
export const weeklyTarget = m => (SMALL.has(m) ? [8, 18] : [12, 22]);
// Muscles counted but not held to a weekly range (they get most of their work from other lifts).
export const NO_WEEKLY_TARGET = new Set(['lower_back', 'tibialis']);

// ---------- library ----------
export function library(custom = {}) {
  const lib = {};
  for (const e of EXERCISES) lib[e.id] = e;
  for (const [id, e] of Object.entries(custom)) lib[id] = { inc: 5, compound: false, len: 3, sfr: 3, ...e, id, custom: true };
  return lib;
}

// ---------- availability ----------
// ctx: { equip: Set of equipment ids, taken: Set of exercise or equipment ids, exclude: Set of exercise ids }
export function isAvailable(ex, ctx) {
  if (!ex) return false;
  if (ctx.exclude?.has(ex.id)) return false;
  if (ctx.taken?.has(ex.id)) return false;
  return ex.equip.every(q => q === 'bodyweight' || (ctx.equip.has(q) && !ctx.taken?.has(q)));
}

// ---------- similarity / substitution ----------
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const m in a) { na += a[m] ** 2; if (b[m]) dot += a[m] * b[m]; }
  for (const m in b) nb += b[m] ** 2;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function similarity(a, b) {
  let sim = cosine(a.muscles, b.muscles);
  if (a.pattern === b.pattern) sim += 0.15;
  if (a.compound !== b.compound) sim -= 0.1;
  return Math.min(1, sim);
}

export const quality = ex => (ex.len + ex.sfr) / 10; // 0.2 - 1.0

// Ranked alternatives for exercise `id`. `used` = ids already in the session.
export function substitutes(id, lib, ctx, used = new Set(), limit = 8) {
  const base = lib[id];
  if (!base) return [];
  return Object.values(lib)
    .filter(e => e.id !== id && !used.has(e.id) && isAvailable(e, ctx))
    .map(e => {
      const sim = similarity(base, e);
      // Same movement pattern ranks first even when muscle overlap is already 100%.
      return { ex: e, sim, score: sim * 0.7 + quality(e) * 0.3 + (e.pattern === base.pattern ? 0.1 : 0) };
    })
    .filter(r => r.sim >= 0.55)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// Resolve a program day against equipment: keep what's available, auto-substitute the rest.
// Returns slots with { ex, sets, reps, rest, subbedFrom? , missing? }
export function resolveSlots(slots, lib, ctx) {
  const used = new Set();
  return slots.map(slot => {
    const ex = lib[slot.ex];
    if (ex && isAvailable(ex, ctx) && !used.has(ex.id)) {
      used.add(ex.id);
      return { ...slot };
    }
    const alt = substitutes(slot.ex, lib, ctx, used, 1)[0];
    if (alt) {
      used.add(alt.ex.id);
      return { ...slot, ex: alt.ex.id, subbedFrom: slot.ex };
    }
    return { ...slot, missing: true };
  });
}


// Rotate accessory exercises each training block so the program doesn't go stale.
// The first `anchors` slots of a day (main lifts) never change, nor does a slot marked keep.
// Each other slot cycles through its original plus close substitutes (same unit, muscle match 70%+),
// so block 0 is the program as written and later blocks bring in fresh movements.
export function rotateSlots(slots, lib, ctx, block, anchors = 2) {
  if (!block) return slots;
  const used = new Set(slots.map(s => s.ex));
  return slots.map((slot, i) => {
    if (i < anchors || slot.keep || !lib[slot.ex]) return slot;
    const base = lib[slot.ex];
    const alts = substitutes(slot.ex, lib, ctx, used, 8)
      .filter(r => r.sim >= 0.7 && quality(r.ex) >= quality(base) - 0.1 && (r.ex.unit || null) === (base.unit || null) && !!r.ex.perSide === !!base.perSide && (!/^(abs|lumbar)_/.test(base.pattern) || r.ex.pattern === base.pattern))
      .map(r => r.ex.id)
      .slice(0, 4);
    if (!alts.length) return slot;
    const pool = [slot.ex, ...alts];
    const pick = pool[(block + i) % pool.length];
    if (pick === slot.ex) return slot;
    used.add(pick);
    return { ...slot, ex: pick };
  });
}

// Add or remove sets by muscle, e.g. { chest: 1, triceps: -1 }. Picks the exercise that suits the
// change best: extra sets go to a low-fatigue exercise outside a superset, cuts come off the one with
// the most sets. `tag` records the change on the slot so the screen can say why.
export function adjustSets(slots, lib, byMuscle, tag = 'adj') {
  const out = slots.map(s => ({ ...s }));
  for (const [m, n] of Object.entries(byMuscle || {})) {
    for (let k = 0; k < Math.abs(n); k++) {
      const up = n > 0;
      const c = out
        .map((s, i) => ({ s, i, ex: lib[s.ex] }))
        .filter(({ s, ex }) => ex && !s.missing && (ex.muscles[m] || 0) >= 1 && (up ? s.sets < 6 : s.sets > 1))
        .sort((a, b) => (!!a.s.group - !!b.s.group) || (up ? b.ex.sfr - a.ex.sfr || a.s.sets - b.s.sets : b.s.sets - a.s.sets || b.i - a.i));
      if (!c.length) break;
      const s = c[0].s;
      s.sets += up ? 1 : -1;
      s[tag] = (s[tag] || 0) + (up ? 1 : -1);
    }
  }
  return out;
}

// Muscles an exercise list trains directly, with the number of sets, most sets first.
export function directMuscles(slots, lib, setsOf = s => s.sets) {
  const out = {};
  for (const s of slots) for (const [m, w] of Object.entries(lib[s.ex]?.muscles || {})) if (w >= 1 && !s.missing) out[m] = (out[m] || 0) + setsOf(s);
  return Object.entries(out).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
}

// ---------- volume & ratings ----------
export function muscleSets(slots, lib, setKey = 'sets') {
  const out = {};
  for (const sl of slots) {
    const ex = lib[sl.ex];
    if (!ex || sl.missing) continue;
    const n = typeof setKey === 'function' ? setKey(sl) : sl[setKey];
    for (const [m, w] of Object.entries(ex.muscles)) {
      // Count synergist work at half credit at most; minor involvement (0.25) gets 0.25.
      const credit = w >= 1 ? 1 : w >= 0.75 ? 0.5 : w >= 0.5 ? 0.5 : 0.25;
      out[m] = (out[m] || 0) + n * credit;
    }
  }
  return out;
}

const bandScore = (v, [lo, hi]) => (v < lo ? v / lo : v > hi ? Math.max(0, 1 - (v - hi) / hi) : 1);

export function grade(score) {
  const g = [[93, 'A+'], [87, 'A'], [80, 'A-'], [75, 'B+'], [70, 'B'], [65, 'B-'], [60, 'C+'], [55, 'C'], [50, 'C-'], [0, 'D']];
  return g.find(([t]) => score >= t)[1];
}

// focus: array of muscle ids the session is meant to train.
export function rateSession(slots, lib, focus) {
  const live = slots.filter(s => lib[s.ex] && !s.missing);
  const sets = muscleSets(live, lib);
  const total = live.reduce((a, s) => a + s.sets, 0) || 1;
  const targets = focus?.length ? focus : Object.keys(sets).filter(m => sets[m] >= 3);

  const perMuscle = targets.map(m => ({ m, sets: +(sets[m] || 0).toFixed(1), target: sessionTarget(m), score: bandScore(sets[m] || 0, sessionTarget(m)) }));
  const coverage = perMuscle.length ? (perMuscle.reduce((a, p) => a + p.score, 0) / perMuscle.length) * 100 : 0;

  const avg = key => live.reduce((a, s) => a + lib[s.ex][key] * s.sets, 0) / total;
  const lengthened = ((avg('len') - 1) / 4) * 100;
  const sfr = ((avg('sfr') - 1) / 4) * 100;

  // Redundancy penalty: same movement pattern 3+ times.
  const patterns = {};
  live.forEach(s => (patterns[lib[s.ex].pattern] = (patterns[lib[s.ex].pattern] || 0) + 1));
  const redundancy = Object.values(patterns).filter(n => n >= 3).length * 5;

  const overall = Math.max(0, Math.round(coverage * 0.4 + lengthened * 0.3 + sfr * 0.3 - redundancy));

  const notes = [];
  perMuscle.forEach(p => {
    if (p.sets < p.target[0]) notes.push(`${MUSCLES[p.m]} is under-dosed (${p.sets} of ${p.target[0]}+ sets).`);
    if (p.sets > p.target[1]) notes.push(`${MUSCLES[p.m]} volume is high (${p.sets} sets); consider trimming.`);
  });
  const weakLen = live.filter(s => lib[s.ex].len <= 2).map(s => lib[s.ex].name);
  if (weakLen.length) notes.push(`Short-range emphasis: ${weakLen.join(', ')}. A stretch-biased swap would score higher.`);
  const lowSfr = live.filter(s => lib[s.ex].sfr <= 2).map(s => lib[s.ex].name);
  if (lowSfr.length) notes.push(`High fatigue cost: ${lowSfr.join(', ')}.`);
  if (redundancy) notes.push('Three or more exercises share one movement pattern.');

  return {
    overall, grade: grade(overall),
    coverage: Math.round(coverage), lengthened: Math.round(lengthened), sfr: Math.round(sfr),
    perMuscle, allSets: sets, notes, minutes: estimateMinutes(live, lib),
  };
}

export function rateExercise(ex) {
  const q = Math.round((((ex.len - 1) / 4) * 0.5 + ((ex.sfr - 1) / 4) * 0.5) * 100);
  return { score: q, grade: grade(q) };
}

// scale: converts one pass through the rotation to a 7-day week (e.g. 0.7 for a 10-day cycle).
export function rateWeek(days, lib, scale = 1) {
  const total = {};
  for (const d of days) {
    const s = muscleSets(d, lib);
    for (const m in s) total[m] = (total[m] || 0) + s[m] * scale;
  }
  const rows = Object.keys(MUSCLES)
    .filter(m => !NO_WEEKLY_TARGET.has(m))
    .map(m => ({ m, sets: +(total[m] || 0).toFixed(1), target: weeklyTarget(m), score: bandScore(total[m] || 0, weeklyTarget(m)) }));
  const majors = rows.filter(r => !['abs', 'adductors', 'traps', 'front_delts', 'forearms'].includes(r.m));
  const score = Math.round((majors.reduce((a, r) => a + r.score, 0) / majors.length) * 100);
  return { rows, score, grade: grade(score) };
}

export function estimateMinutes(slots, lib) {
  let sec = 0;
  for (const s of slots) {
    const ex = lib[s.ex];
    if (!ex) continue;
    sec += s.sets * (s.rest + 40);
    if (ex.compound) sec += 180; // warm-ups
  }
  return Math.round(sec / 60);
}

// ---------- on-the-fly generator ----------
const repScheme = ex =>
  ex.compound ? { reps: [6, 10], rest: 150 }
  : ['lateral_raise', 'calf', 'tib_raise', 'rear_delt'].includes(ex.pattern) ? { reps: [12, 20], rest: 75 }
  : { reps: [10, 15], rest: 90 };

// opts: { muscles: [...], minutes, seed }
export function generate(opts, lib, ctx) {
  const muscles = opts.muscles;
  const minutes = opts.minutes || 60;
  let seed = opts.seed ?? Date.now();
  const rand = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);

  const done = {};
  const slots = [];
  const usedIds = new Set();
  const usedPatterns = {};
  const direct = new Set();
  // Phase 0 fills each muscle to the bottom of its range; phase 1 uses leftover time to reach mid-range.
  let phase = 0;
  const goal = m => { const [lo, hi] = sessionTarget(m); return phase ? Math.round((lo + hi) / 2) : lo + 1; };
  const deficit = m => goal(m) - (done[m] || 0);
  const isOpen = m => deficit(m) > 1 || (m !== 'front_delts' && !direct.has(m) && done[m] !== 99);

  for (let guard = 0; guard < 24; guard++) {
    const open = muscles.filter(isOpen).sort((a, b) => Math.max(deficit(b), 1.5) - Math.max(deficit(a), 1.5));
    if (!open.length) { if (phase) break; phase = 1; continue; }
    const m = open[0];
    const cands = Object.values(lib).filter(e => (e.muscles[m] || 0) >= 1 && !usedIds.has(e.id) && isAvailable(e, ctx));
    if (!cands.length) { done[m] = 99; direct.add(m); continue; }
    const needCompound = !slots.some(s => (lib[s.ex].muscles[m] || 0) >= 1);
    const scored = cands.map(e => {
      let sc = quality(e);
      // Credit for also hitting other open muscles; penalty for heavy work on non-target muscles.
      for (const [mm, w] of Object.entries(e.muscles)) {
        if (mm === m) continue;
        if (muscles.includes(mm) && isOpen(mm)) sc += 0.08 * w;
        else if (!muscles.includes(mm) && w >= 0.75) sc -= 0.1;
      }
      if (needCompound && e.compound && ['chest', 'lats', 'upper_back', 'quads', 'hamstrings', 'glutes'].includes(m)) sc += 0.25;
      sc -= (usedPatterns[e.pattern] || 0) * 0.3;
      sc += rand() * 0.12;
      return { e, sc };
    }).sort((a, b) => b.sc - a.sc);
    const ex = scored[0].e;
    const { reps, rest } = repScheme(ex);
    const sets = Math.max(2, Math.min(ex.compound ? 4 : 3, Math.ceil(deficit(m))));
    const slot = { ex: ex.id, sets, reps, rest };
    if (estimateMinutes([...slots, slot], lib) > minutes) {
      if (sets > 2 && estimateMinutes([...slots, { ...slot, sets: 2 }], lib) <= minutes) slot.sets = 2;
      else break;
    }
    slots.push(slot);
    usedIds.add(ex.id);
    usedPatterns[ex.pattern] = (usedPatterns[ex.pattern] || 0) + 1;
    for (const [mm, w] of Object.entries(ex.muscles)) if (w >= 1) direct.add(mm);
    for (const [mm, w] of Object.entries(ex.muscles)) done[mm] = (done[mm] || 0) + slot.sets * (w >= 1 ? 1 : w >= 0.5 ? 0.5 : 0.25);
  }
  // Compounds first, then by muscle list order.
  const order = id => muscles.findIndex(m => (lib[id].muscles[m] || 0) >= 1);
  slots.sort((a, b) => (lib[b.ex].compound - lib[a.ex].compound) || (order(a.ex) - order(b.ex)));
  return slots;
}

// ---------- mesocycle & progression ----------
// 5-week block: RIR 3,2,1,0-1 then deload.
export const MESO = [
  { week: 1, rir: '3', label: 'Week 1 · 3 RIR' },
  { week: 2, rir: '2', label: 'Week 2 · 2 RIR' },
  { week: 3, rir: '1', label: 'Week 3 · 1 RIR' },
  { week: 4, rir: '0-1', label: 'Week 4 · 0–1 RIR (last set to failure)' },
  { week: 5, rir: '4', label: 'Week 5 · Deload', deload: true },
];

export function mesoWeek(sessionsInMeso, daysPerWeek) {
  const w = Math.floor(sessionsInMeso / Math.max(1, daysPerWeek)) % MESO.length;
  return { ...MESO[w], idx: w };
}

// A program may define its own cycles: [{ label, rir?, effort?, deload? }]. Otherwise the 5-week block applies.
export const cyclesOf = p => (p?.cycles?.length ? p.cycles : MESO);

// Days that are rest days in the program's own rotation.
export const isRestDay = d => !!d?.rest;
export const trainingDays = p => p.days.filter(d => !d.rest);

// Apply a slot's per-cycle overrides (sets, reps, rest, ex, tech, note) for cycle index `idx`.
export function slotFor(slot, idx) {
  const o = slot.byCycle?.[idx];
  if (!o) return { ...slot };
  const out = { ...slot, ...o };
  delete out.byCycle;
  out.byCycle = slot.byCycle;
  return out;
}

// Label for the rep column: "reps" unless the exercise is logged in seconds, passes, etc.
export const repUnit = ex => ex?.unit || 'reps';
// What the reps column shows: per side for single-arm and single-leg work.
export const repLabel = ex => (ex?.unit ? ex.unit : ex?.perSide ? 'reps/side' : 'reps');
export const fmtRange = ([lo, hi]) => (lo === hi ? `${lo}` : `${lo}–${hi}`);

export const roundTo = (w, step) => (step ? Math.round(w / step) * step : w);
export const e1rm = (w, r) => (w && r ? w * (1 + r / 30) : 0);

// Reps in reserve a week calls for, as a number: '3' -> 3, '0-1' -> 0.5, 'RPE 8' -> 2. Null if it doesn't say.
export function rirTarget(week) {
  if (!week) return null;
  const mid = (a, b) => (b == null ? +a : (+a + +b) / 2);
  const n = String.raw`(\d+(?:\.\d+)?)(?:\s*[-–→]+\s*(\d+(?:\.\d+)?))?`;
  let m = week.rir != null && String(week.rir).match(new RegExp(n));
  if (m) return mid(m[1], m[2]);
  const e = week.effort || '';
  if ((m = e.match(new RegExp(`RIR\\s*${n}`, 'i')) || e.match(new RegExp(`${n}\\s*RIR`, 'i')))) return mid(m[1], m[2]);
  if ((m = e.match(new RegExp(`RPE\\s*${n}`, 'i')))) return Math.max(0, 10 - mid(m[1], m[2]));
  return null;
}
const fmtRir = v => (v === 0.5 ? '0–1' : `${+v.toFixed(1)}`);

// Sessions saved before deloads were recorded: a built-in deload plans half the sets of every
// exercise, so a workout where nearly all of them have exactly half is one.
export function isDeloadSession(session) {
  if (session.deload != null) return session.deload;
  const rows = session.slots.map(sl => [sl.sets, sl.log.filter(x => !x.sub && !x.warm).length]).filter(([plan]) => plan >= 2);
  return rows.length >= 3 && rows.filter(([plan, did]) => did === Math.ceil(plan / 2)).length >= rows.length * 0.8;
}

// history: array of past performances of this exercise, newest first:
//   [{ sets: [{w, r, rir?}], deload?: true, target?: planned RIR that day }]
// Deload sessions are never the starting point: the week after a deload picks up from the last hard one.
// When RIR is known (logged, or the plan for that day), reps to failure = reps + RIR, and the target is
// whatever leaves this week's RIR. Without it, this is plain double progression.
// opts.hold: no weight increase (the exercise hurt last time).
export function suggest(ex, slot, history, week, { hold = false, unit = 'lb' } = {}) {
  const [lo, hi] = slot.reps;
  // Programs with their own cycles set deload volume per slot, so only the built-in block halves sets.
  const sets = week?.deload && !week.custom ? Math.max(1, Math.ceil(slot.sets / 2)) : slot.sets;
  const u = repUnit(ex);
  const inc = ex.inc ?? 5;
  const at = history.findIndex(h => !h.deload);
  const last = history[at < 0 ? 0 : at];
  const work = (last?.sets || []).filter(s => s.r);
  if (!work.length) {
    return { sets, weight: null, reps: lo, note: u === 'reps' ? `First time: pick a load you can lift for ${hi} reps, ${week?.effort ? 'at ' + week.effort : `stopping ${week?.rir || 2} reps short of failure`}.` : `First time: pick a load you can hold for about ${lo} ${u}.` };
  }

  const topW = Math.max(0, ...work.map(s => s.w || 0));
  const top = topW ? work.filter(s => s.w === topW) : work;
  const minReps = Math.min(...top.map(s => s.r));
  const w = x => `${+x.toFixed(2)} ${unit}`;
  const lastText = `Last: ${topW ? `${+topW.toFixed(2)} × ` : ''}${top.map(s => s.r).join('/')}.`;

  if (week?.deload) {
    const load = topW ? roundTo(topW * 0.9, inc || 1) : null;
    const plan = `Deload: ${sets} easy set${sets > 1 ? 's' : ''} of ${lo}${u === 'reps' ? '' : ' ' + u}`;
    return { sets, weight: load, reps: lo, note: topW ? `${plan} at ${w(load)}. Last hard week was ${w(topW)}.` : `${plan}.` };
  }

  // Effort: this week's target, and what each set last time had left.
  const now = rirTarget(week);
  const planned = last.target ?? (at > 0 && now != null && !week?.custom ? 0.5 : null); // the week before a deload is 0–1 RIR
  const left = top.map(s => s.rir ?? planned);
  const known = u === 'reps' && left.every(x => x != null);
  const goal = now ?? (known ? planned ?? Math.min(...left) : null);
  // Reps to failure at topW, averaged over the sets so one tired last set doesn't drag every target down.
  const cap = known ? top.reduce((n, s, i) => n + s.r + left[i], 0) / top.length : minReps;
  // Same effort as last time: push one more rep. A new effort target already moves the reps.
  const same = !known || planned == null || goal === planned;
  const want = known ? Math.round(cap - goal) + (same ? 1 : 0) : minReps + 1;
  const effort = known ? ` at ${fmtRir(goal)} RIR` : '';
  const repsWith = load => 30 * ((topW * (1 + cap / 30)) / load - 1) - (known ? goal : 0);

  if (!topW || !inc) {
    const cue = topW ? ` at ${w(topW)}` : '';
    return { sets, weight: topW || null, reps: Math.max(1, Math.min(hi + 5, want)), note: `${lastText} Aim for ${Math.max(1, Math.min(hi + 5, want))}+ ${u}${cue}${effort}.` };
  }

  const earned = minReps >= hi || (known && want > hi);
  if (earned && hold) return { sets, weight: topW, reps: Math.min(hi, Math.max(lo, want)), note: `${lastText} It hurt last time, so hold the weight.` };
  if (earned && top.length === 1 && work.length > 1 && minReps < hi + 2) {
    return { sets, weight: topW, reps: lo, note: `${lastText} That was your top set only. Do every set at ${w(topW)} before adding weight.` };
  }
  if (earned) {
    let next = topW + inc;
    // Logged reps in reserve can show room for more than one jump.
    if (top.some(s => s.rir != null)) for (let k = 0; k < 2 && repsWith(next) > hi; k++) next += inc;
    const r = repsWith(next);
    if (u !== 'reps' || !known) return { sets, weight: next, reps: lo, note: `${lastText} Go up to ${w(next)}.` };
    if (r >= lo - 1 || minReps >= hi + 3) {
      const reps = r >= lo - 1 ? Math.max(lo, Math.min(hi, Math.round(r))) : Math.max(1, Math.round(r));
      return { sets, weight: next, reps, note: `${lastText} Go up to ${w(next)}, aim for ${reps}${effort}.` };
    }
    const reps = Math.max(lo, want);
    return { sets, weight: topW, reps, note: `${lastText} The jump to ${w(next)} is a big one, so stay here and aim for ${reps}${effort}.` };
  }
  if (known && want < lo) {
    // Not enough reps left at this load for the range (usually the first week of a block): ease the load.
    const need = (topW * (1 + cap / 30)) / (1 + (lo + goal) / 30);
    const drop = Math.round((topW - need) / inc);
    const load = topW - drop * inc;
    if (drop > 0 && load > 0) return { sets, weight: load, reps: lo, note: `${lastText} Drop to ${w(load)} for ${lo}${effort}, then build back up.` };
    return { sets, weight: topW, reps: Math.max(1, want), note: `${lastText} Same load, aim for ${Math.max(1, want)}${effort}.` };
  }
  const target = Math.min(hi, want);
  return { sets, weight: topW, reps: target, note: `${lastText} Same load, aim for ${target}${u === 'reps' ? '' : ' ' + u}${effort}.` };
}

// Mid-workout check: after a set, does the rest of the exercise need a different load?
// Returns a new weight, or null when the set landed within a rep of the plan.
export function nextSetLoad(ex, { w, r, rir }, planReps, goal, hold = false) {
  const inc = ex.inc ?? 5;
  if (!w || !r || rir == null || goal == null || !inc) return null;
  const off = r + rir - (planReps + goal);
  if (Math.abs(off) < 2 || (off > 0 && hold)) return null;
  const ideal = (w * (1 + (r + rir) / 30)) / (1 + (planReps + goal) / 30);
  const k = Math.max(-2, Math.min(2, Math.round((ideal - w) / inc)));
  return k && w + k * inc > 0 ? w + k * inc : null;
}

// ---------- plate math ----------
// What the bar, sled or machine weighs before plates, by equipment. Editable per exercise in the app.
const PLATE_LOADED = { barbell: 45, ez_bar: 25, smith: 0, iso_lateral: 0, hack_squat: 0, pendulum: 0, leg_press: 0, belt_squat: 0, hip_thrust_machine: 0, seated_calf_machine: 0 };
export const plateBase = (ex, unit = 'lb') => {
  const q = ex?.equip.find(e => e in PLATE_LOADED);
  if (!q) return null;
  return unit === 'kg' ? (q === 'barbell' ? 20 : q === 'ez_bar' ? 10 : 0) : PLATE_LOADED[q];
};
export const PLATES = { lb: [45, 35, 25, 10, 5, 2.5], kg: [25, 20, 15, 10, 5, 2.5, 1.25] };

// Fewest plates per side for a total. If it can't be loaded exactly, `plates` is the closest load
// under it and `over` the closest above.
export function platesFor(total, base, sides, sizes) {
  const U = 4; // quarter-pound steps
  const per = (total - base) / sides;
  if (!sizes.length || per < 0) return null;
  const max = Math.round((per + Math.max(...sizes)) * U);
  const best = new Array(max + 1).fill(null); best[0] = [];
  const desc = [...sizes].sort((a, b) => b - a);
  for (let t = 1; t <= max; t++) for (const p of desc) {
    const prev = best[t - p * U];
    if (prev && (!best[t] || prev.length + 1 < best[t].length)) best[t] = [...prev, p].sort((a, b) => b - a);
  }
  let t = Math.floor(per * U + 1e-6);
  while (!best[t]) t--;
  const exact = Math.abs(t - per * U) < 1e-6;
  let o = Math.ceil(per * U - 1e-6);
  while (o <= max && !best[o]) o++;
  return { plates: best[t], loaded: base + (t / U) * sides, exact, over: exact ? null : base + (o / U) * sides };
}

export function warmups(ex, weight) {
  if (!ex.compound || !weight || weight < 40) return [];
  const step = ex.inc >= 10 ? 5 : ex.inc || 5;
  return [[0.5, 8], [0.7, 4], [0.85, 2]]
    .map(([p, r]) => ({ w: roundTo(weight * p, step), r }))
    .filter((s, i, a) => s.w > 0 && (i === 0 || s.w !== a[i - 1].w));
}

// ---------- intensity techniques ----------
// sub: the kind of extra row the technique adds after the working set.
// tag: 4-letter label for the extra row. hint: reps placeholder when there is no default.
// rest: seconds between those rows. rows: how many to add. reps: default reps per extra row.
export const TECHNIQUES = {
  drop: { label: 'Drop set', short: 'Drop set', tag: 'Drop', hint: 'reps', sub: true, rows: 1, rest: 0, pct: 25, desc: 'At failure, strip ~25% of the weight and go again with no rest.' },
  mech: { label: 'Mechanical drop set', short: 'Mech drop', tag: 'Mech', hint: 'reps', sub: true, rows: 1, rest: 0, desc: 'At failure, keep the weight and switch to an easier position or shorter range (e.g. incline → flat, full → partial).' },
  myo: { label: 'Myo-reps', short: 'Myo-reps', tag: 'Myo', sub: true, rows: 3, rest: 15, reps: 4, desc: 'Activation set near failure, then mini-sets of ~4 reps with 15 sec rest until you can’t get 4.' },
  rp: { label: 'Rest-pause', short: 'Rest-pause', tag: 'R-P', hint: 'reps', sub: true, rows: 2, rest: 15, desc: 'Go to failure, rest 15 sec, go to failure again. Repeat once more.' },
  cluster: { label: 'Cluster set', short: 'Cluster', tag: 'Clus', sub: true, rows: 2, rest: 20, reps: 2, desc: 'Break one heavy set into mini-sets with 15–20 sec between them (e.g. 3 + 2 + 2).' },
  partials: { label: 'Lengthened partials', short: 'Partials', tag: 'Part', hint: 'partials', sub: true, rows: 1, rest: 0, desc: 'At failure, keep going with partial reps in the stretched half of the range. Log the partial reps.' },
  failure: { label: 'Take to failure', short: 'Failure', desc: 'Last rep you can complete with good form. Use on the last set, mostly on machines and cables.' },
  eccentric: { label: 'Slow eccentric (3–4 sec)', short: 'Slow ecc', desc: 'Lower the weight over 3–4 seconds on every rep.' },
  pause: { label: 'Stretch pause', short: 'Stretch pause', desc: 'Pause 1–2 sec in the deepest stretch on every rep, no bounce.' },
  onehalf: { label: '1½ reps', short: '1½ reps', desc: 'Full rep plus a half rep in the stretched range counts as one.' },
  superset: { label: 'Superset next exercise', short: 'Superset', desc: 'Go straight to the next exercise without resting.' },
};
export const techOf = key => TECHNIQUES[key] || null;
