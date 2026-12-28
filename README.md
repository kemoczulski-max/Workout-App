# Lift — Workout App

A workout app for iPhone that you add to your Home Screen. It runs entirely in the browser, is hosted on GitHub Pages, and syncs to a private GitHub Gist.

## Features
- **Today:** pulls the next day in your program rotation, adjusts it to your equipment profile, and rates it. To move your place in the rotation, pick a day and tap **Jump to … and continue from here**.
- **Ratings:** each workout gets a 0–100 score and a letter grade built from three parts: muscle coverage (effective sets per target muscle), lengthened-position bias, and stimulus-to-fatigue ratio. Each exercise also gets its own grade. The Program tab rates your weekly sets per muscle against a target range.
- **Substitution:** exercises that need equipment you don't have are swapped automatically for the closest match by muscle and movement pattern. Tap **Taken** when a machine is busy to swap it on the spot.
- **Build:** pick a focus or specific muscles plus a time cap, and the app generates a workout from your equipment.
- **Intensity techniques:** tap a set number during a workout to make it a drop set, mechanical drop, myo-reps, rest-pause, cluster, lengthened partials, failure, slow eccentric, stretch pause or 1½ reps. Techniques that add mini-sets insert the rows for you with the right short rest. Mini-sets are kept out of progression and set counts.
- **Rest times:** tap the rest time on any exercise during a workout to change it. By default the change is saved to that program day for future workouts.
- **Warm-up sets:** tap a set number → *Warm-up set*, or tap **+ Warm-up**. Warm-ups are shown as W and are left out of set counts, ratings, PRs and load suggestions.
- **Logging:** log weight and reps for each set. The app suggests your next load with double progression, calculates warm-up sets, and runs a rest timer. The screen stays awake during a workout.
- **Reps in reserve (RIR):** check off a set and tap how many reps you had left. The next loads are worked out from reps + RIR against the week's target. If a set was much easier or harder than planned, the app offers a new weight for the sets left. Turn it off in Setup → Training.
- **Training blocks:** 5 weeks: RIR 3 → 2 → 1 → 0–1, then a deload. Deloads are left out of load suggestions and 1RM estimates, so the next block starts from your last hard week. Weeks are numbered straight through (block 2 starts at week 6); jump to any week with **Program → Current week**. During a deload, Today shows what to do, with the reduced sets, reps and weights already in the list. Deload workouts aren't graded.
- **Recovery check-ins:** before a workout, mark what is still sore (one set comes off that muscle today). After it, rate pump and sets per muscle, which adds or cuts a set the next time that day comes up. Changes last for the block, never go past the top of the weekly range, and can be undone under Program. Mark joint pain and that exercise holds its weight and shows a reminder.
- **Weekly sets:** Progress shows the sets you did per muscle against the weekly range, week by week, with your priority muscles first.
- **Notes:** a note on an exercise (seat height, grip) shows every time you do it. Each workout can have its own note.
- **Past workouts:** tap one under Progress to fix sets, date or notes, add or change exercises, or mark it as a deload.
- **Body:** log weight and waist. The chart follows a 7-day average.
- **Plate calculator:** plates per side for the bar or machine, the closest loadable weight, and the warm-ups. Bar or machine weight is remembered for each exercise.
- **Progress:** estimated 1RM trend for each lift and PR detection.

## Setup
1. GitHub repo → **Settings → Pages** → Source: *Deploy from a branch*, Branch: `main` / `(root)` → Save.
2. On your iPhone, open `https://kemoczulski-max.github.io/workout-app/` in Safari → Share → **Add to Home Screen**.
3. (Optional) To sync, go to github.com → Settings → Developer settings → Personal access tokens → **Tokens (classic)** → generate a token with only the `gist` scope. Paste it in the app under **Setup → Sync**.

## Dropbox (optional)
Setup → Dropbox has the steps: create a Dropbox app with *App folder* access, paste the App key, tap *Get code from Dropbox*, then paste the code Dropbox shows back into the app. Data saves to `Dropbox/Apps/<app name>/workout-app-data.json` on every change, with one dated copy per day in `backups/`. Exports can be saved to `exports/`.

## Rest notifications on the lock screen (optional)
A small Cloudflare Worker in `push-worker/` sends a notification when your rest ends while Lift is in the background. It deploys from GitHub Actions, so setup works from a phone:
1. Sign up free at **dash.cloudflare.com**. Open **Workers & Pages** once and accept the `workers.dev` subdomain it offers.
2. Copy your **Account ID** (Workers & Pages overview, right side).
3. Profile icon → **My Profile → API Tokens → Create Token** → template **Edit Cloudflare Workers** → Continue → Create. Copy the token.
4. In this GitHub repo: **Settings → Secrets and variables → Actions → New repository secret**. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
5. **Actions** tab → **Deploy push server** → **Run workflow**. When it finishes, the log shows the address, e.g. `https://lift-push.yourname.workers.dev`.
6. In Lift (opened from the Home Screen icon): **Setup → Rest notifications**, paste the address, tap **Enable notifications** and allow. Tap **Send a test in 10 sec** and lock the phone.

The Worker uses the free plan (Durable Objects with alarms). It keeps no workout data, only this phone's push address while a rest timer is running.

## Importing a program (e.g. from a PDF)
Upload the PDF to Claude and ask: *"Convert this into a Lift app program import."* Paste the result into **Program → Import**.

Format:
```json
{
  "type": "program",
  "name": "Program name",
  "days": [
    {
      "name": "Push A",
      "focus": "push",
      "slots": [
        { "ex": "db_incline", "sets": 3, "reps": [6, 10], "rest": 150 },
        { "name": "Some Exercise Not In The Library", "ex": "custom_zercher_squat", "sets": 3, "reps": [8, 12], "rest": 120 }
      ]
    }
  ],
  "customExercises": {
    "custom_zercher_squat": {
      "name": "Zercher Squat", "pattern": "squat",
      "muscles": { "quads": 1, "glutes": 0.75, "upper_back": 0.5 },
      "equip": ["barbell", "rack"], "len": 4, "sfr": 2, "compound": true, "inc": 5
    }
  }
}
```
- `focus`: `push`, `pull`, `legs`, `upper`, `lower` or `full`.
- `ex` must be an id from `js/exercises.js` or a key in `customExercises`. If the id is missing, the app tries to match on `name`.
- Muscle weights: `1` = prime mover, `0.5` = synergist, `0.25` = minor. `len` and `sfr` are scored 1–5.

### Optional program features
| Field | Where | What it does |
|---|---|---|
| `{"name": "Rest", "rest": true}` | `days[]` | A rest day inside the rotation. The weekday rest-day setting is ignored for programs that have these. |
| `tech` | slot | Intensity technique shown in gold (e.g. "Myo-Reps (final set)"). |
| `note` | slot | Coaching cues, shown under a "Cues" toggle. |
| `group` | slot | Superset / giant-set label (e.g. "A1"). Use `"rest": 0` to go straight to the next exercise with no timer. |
| `unit` | custom exercise | What the reps column counts: `"sec"`, `"passes"`, `"strides"`, `"reps/side"`, etc. Progress charts the best count instead of an estimated 1RM. |
| `intensity` | slot or `byCycle` entry | Preset technique: `{ "t": "drop", "on": "last", "pct": 30 }`. `t` is one of `drop`, `mech`, `myo`, `rp`, `cluster`, `partials`, `failure`, `eccentric`, `pause`, `onehalf`, `superset`; `on` is `last`, `first` or `all`. Use `null` in a `byCycle` entry to switch it off that cycle. |
| `cycles` | program | `[{ "label", "effort", "deload" }]`. Replaces the built-in 5-week block. `effort` is the target shown on each exercise (e.g. "RPE 8 → 9"). |
| `byCycle` | slot | One entry per cycle overriding `sets`, `reps`, `rest`, `ex`, `tech` or `note` for that cycle. Deload volume comes from here, not from automatic halving. |
| `startDate` | program | `"YYYY-MM-DD"` for Day 1 of Cycle 1. Used once at import: if the date has passed, the program starts where that schedule puts today. After that, the next workout only moves forward when you finish one; rest days pass on their own after a day without training. |
| `startCycle`, `startDay` | program | 1-based starting point when there is no past `startDate`. |

Example slot using several of these:
```json
{ "ex": "pec_deck_fly", "sets": 3, "reps": [12, 15], "rest": 0, "group": "A1",
  "note": "Take it to RPE 9, then go straight to A2.",
  "byCycle": [{ "sets": 3, "tech": "" }, { "sets": 3, "tech": "Superset with A2" }] }
```

## Files
- `js/exercises.js`: exercise library (muscles, equipment, stretch and SFR scores)
- `js/programs.js`: default 6-day PPL program
- `js/engine.js`: ratings, substitution, generator, progression
- `js/store.js`: local storage and Gist sync
- `js/app.js`: UI
