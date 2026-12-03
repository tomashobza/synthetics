// Pipeline for tomashobza/synth-expo-habits. Mirrors .github/workflows/ci.yml in that repo:
// lint, format check, typecheck, expo-doctor, the jest suites, and the web + android bundle export.
// After you change it, run `npx wrangler deploy`.
import type { CheckOptions, Ci } from "./index";

// note: the project pins Node 26 (.nvmrc, engines ">=26 <27"); workflows/node ships Node 24, so every
// step runs in our own image (image/Dockerfile): node:26.13.1-trixie-slim + git + ca-certificates.
const NODE_26 = {
	repository: "synth-expo-habits-node",
	digest: "sha256:819b1b05621507895517fa4b505f19def0320f4999667552f73dff37b492e0ea",
} as const;

const MACHINE: Partial<CheckOptions> = { image: NODE_26, instanceSize: "standard-4" };

export default async function pipeline(ci: Ci) {
	const project = await ci.node();
	const workspace = await ci.install(project, { image: NODE_26, instanceSize: "standard-4" });
	const step = (script: string, extra: Partial<CheckOptions> = {}) =>
		ci.check(script, { ...workspace, ...MACHINE, command: project.run(script), ...extra });

	await Promise.all([
		// Pure functions of the code and node_modules, so a cached result is trustworthy.
		step("lint", { cache: true }),
		step("format:check", { cache: true }),
		step("typecheck", { cache: true }),
		// Not cached: expo-doctor asks the Expo API about current SDK versions, which can change.
		step("doctor"),
		// Not cached, like on GHA: a team re-runs tests on every run to catch flakes.
		ci.check("test", { ...workspace, ...MACHINE, command: "npm test -- --ci", timeoutMinutes: 15 }),
		// The web bundle is kept, like the GHA artifact.
		step("build", { timeoutMinutes: 20, outputs: { web: `${workspace.cwd}/dist/web` } }),
	]);
}
