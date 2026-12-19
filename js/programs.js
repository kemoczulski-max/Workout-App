// Default program: 6-day Push/Pull/Legs, advanced hypertrophy.
// Slot: { ex, sets, reps: [low, high], rest: seconds, group?: superset/circuit label }
// Grouped slots go back to back: rest 0 on every slot but the last in the group.
// rev: bump when the default changes; app.js upgrades the stored copy in place.

const s = (ex, sets, lo, hi, rest, group) => ({ ex, sets, reps: [lo, hi], rest, ...(group && { group }) });

// Intensity techniques that switch on later in the 5-week block (week index 0-4; week 5 is the deload).
// w3 / w4: technique key for week 3 / week 4, on the last set unless it is an all-sets technique.
const ALL_SETS = new Set(['pause', 'eccentric', 'onehalf']);
const it = t => (t ? { t, on: ALL_SETS.has(t) ? 'all' : 'last' } : null);
const later = (slot, w3, w4) => ({ ...slot, byCycle: [null, null, w3 ? { intensity: it(w3) } : null, w4 ? { intensity: it(w4) } : null, null] });


export const DEFAULT_PROGRAM = {
  id: 'ppl6',
  name: 'PPL x2 — Hypertrophy',
  rev: 5,
  days: [
    {
      id: 'push_a', name: 'Push A (Chest)', focus: 'push', slots: [
        s('db_incline', 3, 6, 10, 180),
        later(s('machine_chest_press', 3, 8, 12, 150), null, 'rp'),
        later(s('cable_fly', 3, 10, 15, 90), 'partials', 'drop'),
        s('dip', 2, 8, 12, 120),
        later(s('cable_lateral', 4, 12, 15, 0, 'A1'), 'myo', 'myo'),
        s('cable_oh_ext', 3, 10, 15, 90, 'A2'),
        s('rope_pushdown', 3, 12, 15, 0, 'B1'),
        s('cable_rear_fly', 3, 12, 20, 60, 'B2'),
        // Core 1: loaded flexion (straight sets, progress the load).
        s('cable_crunch', 3, 10, 15, 90),
        s('hanging_leg_raise', 3, 10, 15, 90),
      ],
    },
    {
      id: 'pull_a', name: 'Pull A (Width)', focus: 'pull', slots: [
        later(s('lat_pulldown', 3, 8, 12, 120), null, 'drop'),
        s('chest_sup_row', 3, 8, 12, 120),
        s('db_row', 3, 8, 12, 90),
        later(s('cable_pullover', 3, 12, 15, 75), 'partials', null),
        later(s('incline_db_curl', 3, 10, 12, 0, 'A1'), 'partials', 'partials'),
        later(s('reverse_pec_deck', 3, 12, 20, 75, 'A2'), null, 'myo'),
        s('hammer_curl', 3, 10, 12, 0, 'B1'),
        s('cable_shrug', 3, 12, 15, 60, 'B2'),
      ],
    },
    {
      id: 'legs_a', name: 'Legs A (Quads)', focus: 'legs', slots: [
        s('hack_squat', 3, 6, 10, 180),
        s('rdl', 3, 8, 10, 150),
        s('machine_hip_thrust', 3, 8, 12, 120),
        later(s('leg_ext', 3, 10, 15, 0, 'A1'), null, 'drop'),
        later(s('seated_curl', 3, 10, 15, 75, 'A2'), 'partials', 'partials'),
        s('adductor_machine', 2, 12, 15, 0, 'B1'),
        s('abductor_machine', 2, 12, 20, 60, 'B2'),
        later(s('standing_calf', 4, 10, 15, 60), 'pause', 'pause'),
        // Core 2: anti-extension and stability circuit.
        s('ab_wheel', 2, 8, 12, 0, 'Abs 1'),
        s('rkc_plank', 2, 30, 45, 0, 'Abs 2'),
        s('dead_bug', 2, 10, 12, 90, 'Abs 3'),
      ],
    },
    {
      id: 'push_b', name: 'Push B (Shoulders)', focus: 'push', slots: [
        later(s('machine_ohp', 3, 8, 12, 120), null, 'rp'),
        s('bb_bench', 3, 5, 8, 180),
        s('machine_incline', 3, 8, 12, 120),
        later(s('low_high_fly', 3, 12, 15, 75), 'partials', null),
        later(s('machine_lateral', 4, 12, 20, 0, 'A1'), 'myo', 'drop'),
        s('ez_skull', 3, 10, 12, 75, 'A2'),
        later(s('bar_pushdown', 2, 12, 15, 0, 'B1'), null, 'drop'),
        s('face_pull', 2, 15, 20, 60, 'B2'),
        // Lumbar: direct low back work (Legs B back extensions are the second exposure).
        s('superman_hold', 3, 30, 45, 60),
      ],
    },
    {
      id: 'pull_b', name: 'Pull B (Thickness)', focus: 'pull', slots: [
        s('pullup', 3, 6, 10, 150),
        s('cable_row', 3, 10, 12, 120),
        later(s('single_arm_pulldown', 2, 12, 15, 75), null, 'partials'),
        s('preacher_curl', 2, 10, 12, 75),
        later(s('bayesian_curl', 3, 10, 15, 0, 'A1'), 'partials', 'drop'),
        later(s('face_pull', 3, 15, 20, 60, 'A2'), 'myo', 'myo'),
        s('rope_hammer', 3, 10, 15, 0, 'B1'),
        s('db_shrug', 3, 10, 15, 60, 'B2'),
        // Core 3: lateral, anti-rotation and hip flexion (no grip needed after pull-ups).
        s('side_plank_lift', 2, 10, 12, 0, 'Abs 1'),
        s('pallof_press', 2, 10, 12, 0, 'Abs 2'),
        s('captain_db_knee_raise', 2, 10, 15, 90, 'Abs 3'),
      ],
    },
    {
      id: 'legs_b', name: 'Legs B (Posterior)', focus: 'legs', slots: [
        later(s('lying_curl', 3, 10, 15, 90), 'partials', 'drop'),
        s('bulgarian', 3, 8, 12, 120),
        later(s('leg_press', 3, 10, 15, 150), null, 'rp'),
        s('back_ext', 3, 10, 15, 75),
        s('cable_pull_through', 2, 12, 15, 75),
        s('leg_ext', 2, 12, 15, 0, 'A1'),
        s('seated_curl', 2, 10, 15, 60, 'A2'),
        later(s('leg_press_calf', 4, 12, 20, 60), 'pause', 'myo'),
      ],
    },
  ],
};
