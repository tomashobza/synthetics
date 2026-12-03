Build project `expo-habits` at /Users/tomashobza/code/synthetics/projects/expo-habits (its own git repo).

Spec: a habit tracker mobile app with Expo (latest SDK) + React Native + TypeScript strict, expo-router.
- Features: create/edit/archive habits with schedules (daily, specific weekdays, N times per week), check-ins, streaks and completion rates (timezone/DST-correct date math), calendar heatmap screen, reminders (expo-notifications behind an interface), settings, light/dark theme, i18n (en + cs).
- Local persistence with expo-sqlite and a small migration system; state with zustand or React Query; JSON export/import with schema validation.
- Structure: `src/domain` (pure logic, heavily unit tested), `src/data` (repositories), `src/features/*`, `src/components`, `app/` routes.
- Tests: jest-expo + @testing-library/react-native for components/screens (mock sqlite and notifications), pure unit tests for domain. `tsc --noEmit`, eslint (eslint-config-expo), prettier check, `npx expo-doctor` passes, `npx expo export --platform web` and `npx expo export --platform android` succeed (JS bundle build checks; no native builds, no EAS).
- npm or pnpm (pnpm needs node-linker=hoisted for RN). Commit the lockfile.
