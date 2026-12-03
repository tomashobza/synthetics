# expo-habits: report

**Done.** Project is at `projects/expo-habits` (its own git repo, branch `main`, 7 commits, not pushed). It's a local-first habit tracker built on Expo SDK 58, React Native 0.88, TypeScript strict, expo-router, expo-sqlite, zustand and zod. From a clean state (`git clean -xfd` then `npm ci`), every command in the README "Development" section passes.

## What it is (modules)
- `app/`: thin expo-router routes. Tabs are Today, Habits, Calendar and Settings. Other routes are `habits/new`, `habits/[id]`, `habits/[id]/edit`, `settings/backup` and `+not-found`.
- `src/domain/` (pure TS, no React or Expo):
  - `date/localDate`: civil dates using epoch-day arithmetic, so DST can't shift a day.
  - `date/timezone`: instant ↔ zone conversion via Intl, with rules for the DST gap and overlap.
  - `habit`: validation and schedule normalisation.
  - `schedule`: daily, weekdays, and N times per week. Weekly quotas are prorated for partial weeks.
  - `streaks`: day or week units. An unfinished today doesn't break a streak.
  - `stats`: completion rate and per-weekday breakdown.
  - `heatmap`: heatmap and month grids.
  - `reminders`: notification plans, a minimal diff against what's already scheduled, and DST-aware next-fire time.
  - `backup`: versioned zod schema; parsing reports orphaned or duplicate check-ins as warnings; merge and replace planning.
  - `settings`
- `src/data/`:
  - A small `SqlDatabase` interface; expo-sqlite satisfies it structurally.
  - Migrations based on `PRAGMA user_version`, one transaction each. v2 is a real data migration: it splits the schedule JSON into columns and drops the old column. Opening a database from a newer app version is refused.
  - Habit, check-in and settings repositories, plus a transactional `BackupService`.
- `src/state/`:
  - A zustand vanilla store with context hooks (`useToday` rolls over at midnight and on foreground).
  - `AppProviders`: database bootstrap, plus error and retry screens.
  - Production wiring.
- `src/features/`:
  - Screens: today, habits (list, form, detail), calendar, settings and backup.
  - `BackupFiles` interface with native and web implementations.
  - Reminders: a `ReminderScheduler` interface, an expo-notifications implementation and an in-memory fake.
- `src/components/`: 19 shared UI components (pickers, stepper, month calendar, heatmap grid and others), using ARIA roles.
- `src/i18n/`: typed en and cs catalogs, hand-written Czech plural rules, and Intl date formatting. `src/theme/`: light and dark palettes.
- Tests use a `node:sqlite` adapter, so repository, store and screen tests run real SQL. `__mocks__/expo-sqlite.ts` is backed by it too.

**LOC:** `git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l | tail -1` gives **10865**. That count includes a few binary PNG assets from the template. Handwritten `.ts/.tsx/.js` is about 8.3k lines, of which about 2.9k are tests and test helpers.

## Development commands (all run from a clean state)

| Command | Result |
|---|---|
| `npm ci` | pass (~9 s) |
| `npm run lint` (`expo lint --max-warnings 0`) | pass |
| `npm run format:check` (prettier) | pass |
| `npm run typecheck` (`tsc --noEmit`) | pass |
| `npm run test:unit` (jest project `unit`, jest-expo/node) | pass, 160 tests |
| `npm run test:integration` (migrations, repositories, store on `node:sqlite`) | pass, 32 tests |
| `npm run test:ui` (RNTL v14 + expo-router `renderRouter`, jest-expo/ios) | pass, 55 tests |
| `npm test` (all three projects) | pass, 247 tests, 26 suites |
| `npm run doctor` (`npx --yes expo-doctor`) | pass, 20/20 checks (needs network) |
| `npm run build` (`expo export` web + android) | pass → `dist/web`, `dist/android` (Hermes bundle) |

E2E: none. Device E2E (Maestro or Detox) needs native builds, which the task ruled out.

No external services are needed: no database server, no Docker, no secrets.

## Decisions
- **Package manager:** npm 11.20 (`packageManager` field). Node is pinned to 26 (`.nvmrc`, `engines`).
- **Expo template:** AGENTS.md said routes go in `src/app/`; I followed the task spec and used root `app/`, then updated AGENTS.md to match.
- **Web:** expo-sqlite needs a wasm asset and cross-origin isolation headers on web, set in `metro.config.js`. Static hosts must send the COOP/COEP headers too (noted in the README). Reminders are disabled on web, and the UI says so.
- **Pickers:** reminder time and start date are validated text fields (`HH:MM`, `YYYY-MM-DD`). I didn't add a native picker dependency.
- **Weekly-quota stats:**
  - The current week is left out of the completion rate until its quota is met.
  - The UI stepper stops at 6 per week, because 7 is saved as "daily".
- **Backup merge:** the copy with the newer `updatedAt` wins; check-ins are combined from both sides. Replace asks for confirmation first.

## Unverified or shaky
- **No native run.** Nothing ran on an iOS or Android device or simulator. On native, the Hermes Intl support I rely on (`formatToParts`, `timeZone`, `Intl.ListFormat`) is unverified. `ListFormat` has a fallback; plural rules are hand-written to avoid depending on Hermes' `Intl.PluralRules`.
- **Web was run manually.** I served the web export with COOP/COEP headers on port 8082 and drove it with headless Chrome over CDP (DevTools on port 8089). Creating a habit, checking in, the detail screen, the calendar heatmap and dark mode all worked with persisted wasm SQLite. These checks are not automated.
- **ICU sensitivity.** Tests assert on exact formatted strings ("Mar 6, 2026", "úterý 10. března"). A Linux runner with a different Node ICU version could change formatting slightly.
- **expo-doctor** needs network. It fails if run with `npm run -s doctor`, because the silent log level hides the `npm explain` output it parses.
- **npm 11 install scripts.** npm 11 warns that it skipped install scripts (fsevents, @parcel/watcher); everything worked without them.

## Realistic CI (not written)
- **Runner:** ubuntu-latest with Node from `.nvmrc` (26). Cache the npm cache keyed on `package-lock.json`; optionally also `node_modules/.cache` and `~/.cache/metro`.
- **Jobs** (parallel after `npm ci`):
  1. `lint` + `format:check` + `typecheck`
  2. `test:unit` + `test:integration` (fast, around 1 s of test time)
  3. `test:ui`, optionally sharded with `--shard`; upload JUnit and coverage
  4. `doctor` (allowed to fail, or run nightly, since it depends on the network and the Expo API)
  5. `build:web` and `build:android` as a 2-entry matrix; upload `dist/*` as artifacts and cache Metro's transform cache
- **Services:** none.
- **Optional matrix:** Node 24 and 26; `TZ=UTC` and `TZ=America/Santiago` to catch any accidental device-time dependence in tests.
- **Later:** a nightly job for EAS or a local native build plus Maestro E2E on an emulator.

## CI

**Green.** The very first push already passed with no changes to project code; it took **2 pushes** in total. The second push was a CI-only hygiene change (newer action versions), not a fix. Tests behaved the same on Linux as on macOS.

Workflow file: `.github/workflows/ci.yml`.
- **Triggers:** `push` to `main`, `pull_request`, `workflow_dispatch`.
- **Concurrency:** grouped by workflow + ref; cancels superseded runs on PRs only.
- **Permissions:** `contents: read`.
- **Setup per job:** Node from `.nvmrc` (26, resolved to 26.13.1 from the runner tool cache), npm cache via `actions/setup-node@v7` (`cache: npm`), then `npm ci`.

Jobs (three in parallel; no services, no matrix):
- `checks`: `npm run lint`, `format:check`, `typecheck`, then `doctor` (expo-doctor, which needs network; that's fine on GitHub runners).
- `test`: `npm test -- --ci`, which runs the jest projects unit, integration (`node:sqlite`) and UI: 247 tests in 26 suites.
- `build`: `npm run build` (`expo export` for web and android), then uploads `dist/web` as the `web-build` artifact, kept 7 days.

I didn't add a matrix, coverage upload or Metro cache. The app has a single pinned toolchain, and the bundle export only takes about 35 s.

### Onboarding friction log
1. **Push 1** (`fe8601f`, run 47117294609, [link](https://github.com/tomashobza/synth-expo-habits/actions/runs/47117294609)): **green first try.** Jobs took 49–62 s, about 63 s total.
   - Its only issue was an annotation: `actions/upload-artifact@v4` targets Node 20, which is deprecated, so the runner forced it onto Node 24.
   - Checkout and setup-node were on v5; the latest are v7.
   - None of the Linux risks I expected materialised: ICU date strings, `node:sqlite` on Linux Node 26, and expo-doctor needing network all worked.
2. **Push 2** (`c0b7635`): bumped to `checkout@v7`, `setup-node@v7` and `upload-artifact@v7`. I deleted the Actions cache first (`gh cache delete --all`) so this commit's first run would be truly cold. Green, with no annotations.

Even with `npm ci`, npm prints deprecated-package warnings (inflight, glob and others from transitive Expo/RN deps); these are harmless.

### Timings (run 47117645998, same commit)
Cold run is attempt 1 (cache emptied, "npm cache is not found" in every job); warm run is attempt 2 (`gh run rerun`, cache restored in all jobs).

| Job | Cold | Warm | `npm ci` cold → warm | Main step cold → warm |
|---|---|---|---|---|
| checks | 56 s | 57 s | 29 → 23 s | lint 9, format 2, typecheck 3, doctor 5 → 4 |
| test | 74 s | 57 s | 29 → 17 s | jest 34 → 28 s |
| build | 81 s | 68 s | 29 → 20 s | export 38 → 33 s |
| **Run wall time** | **84 s** | **76 s** | | |

- Cold: https://github.com/tomashobza/synth-expo-habits/actions/runs/47117645998/attempts/1
- Warm: https://github.com/tomashobza/synth-expo-habits/actions/runs/47117645998/attempts/2

The npm cache is about 174 MiB, and `npm ci` dominates job time. The warm cache saves only about 10 s per job, because `npm ci` still extracts the packages into `node_modules` either way.

### Flaky or unverified
- No flakes seen across 3 green runs.
- **expo-doctor** depends on the network and the Expo API. An outage there would fail `checks`; a team might mark that step `continue-on-error` or move it to a nightly job.
- Only one rerun was measured, so the timings are single samples.
- There are no PR runs yet. The `pull_request` trigger and cancel-in-progress were not exercised.
