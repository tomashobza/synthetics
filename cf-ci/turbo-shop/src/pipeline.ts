// CI for tomashobza/synth-turbo-shop: the same work as its .github/workflows/ci.yml.
// After you change it, run `npx wrangler deploy`.
import type { CheckOptions, Ci } from "./index";

// Built from image/Dockerfile and pushed to registry.cloudflare.com/<account>/cf-workflows/turbo-shop-ci.
// Node 26 + pnpm 12 (the project's pins; workflows/node has Node 24), Postgres 17 and Playwright's
// headless Chromium, so no step installs a toolchain at run time.
// note: the digest is the linux/amd64 manifest; the index digest that `docker push` prints gives "Image not found".
const IMAGE = {
	repository: "turbo-shop-ci",
	digest: "sha256:0d5985293bab8c4dfe2a5959e036b03fbd0acb6389396f8d2f5d3108a4e89cc3",
} as const;

// Bump to start every cached step cold.
const CACHE = "turbo-shop-3";

const MACHINE: Partial<CheckOptions> = {
	image: IMAGE,
	instanceSize: "standard-4",
	env: { NEXT_TELEMETRY_DISABLED: "1", TURBO_TELEMETRY_DISABLED: "1", PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright" },
};

// What pnpm reads to install a workspace: every package.json plus the root lockfile and config.
const COLLECT_MANIFESTS = [
	"mkdir -p /workspace/deps",
	"find . -name node_modules -prune -o \\( -name package.json -o -name pnpm-lock.yaml -o -name pnpm-workspace.yaml -o -name .npmrc \\) -type f -print | while read -r f; do mkdir -p \"/workspace/deps/$(dirname \"$f\")\" && cp \"$f\" \"/workspace/deps/$f\"; done",
].join(" && ");

// pnpm puts a node_modules in the root and in every workspace package; move them all into one output.
const INSTALL = [
	"pnpm install --frozen-lockfile",
	"find . -name node_modules -prune -type d | while read -r d; do mkdir -p \"/workspace/modules/$(dirname \"$d\")\" && mv \"$d\" \"/workspace/modules/$d\"; done",
].join(" && ");

// Puts each restored node_modules back next to its package.json; mv is instant on one filesystem.
// note: restoring the modules output straight onto repo/ does not merge with the code, it clobbers it.
const LINK_MODULES =
	"(cd /workspace/modules && find . -name node_modules -prune -type d | while read -r d; do mv \"$d\" \"/workspace/repo/$d\"; done)";

export default async function pipeline(ci: Ci) {
	// note: ci.install() cannot cache a workspace (it sees only the root package.json), so the
	// install is rebuilt here from the manifests alone and cached on their hash.
	const source = await ci.source();
	const manifests = await ci.step.runner(
		"collect manifests",
		{ retries: { limit: 2, delay: "5 seconds" }, timeout: "5 minutes" },
		{ image: "workflows/node", inputs: source.inputs, command: `cd /workspace/repo && ${COLLECT_MANIFESTS}`, outputs: { deps: "deps" } },
	);
	const install = await ci.check("install", {
		...MACHINE,
		inputs: [manifests.outputs.deps],
		cwd: "deps",
		command: INSTALL,
		outputs: { modules: "modules" },
		retries: 2,
		cache: { key: `${CACHE} pnpm@12.21.0` },
	});
	if (!install.passed) {
		for (const name of ["format", "lint", "typecheck", "test", "integration", "e2e"]) {
			await ci.skip(name, "Skipped because cf/install failed.");
		}
		return;
	}
	const workspace = {
		cwd: "repo",
		inputs: [...source.inputs, install.outputs.modules],
	};

	const check = (name: string, command: string, extra: Partial<CheckOptions> = {}) =>
		ci.check(name, { ...workspace, ...MACHINE, ...extra, command: `${LINK_MODULES} && ${command}` });

	await Promise.all([
		// Deterministic for a given commit and lockfile, so a rerun can reuse the result.
		check("format", "pnpm format:check", { cache: { key: CACHE } }),
		check("lint", "pnpm lint", { cache: { key: CACHE } }),
		check("typecheck", "pnpm typecheck", { cache: { key: CACHE } }),
		check("test", "pnpm test"),
		// No service containers: Postgres runs inside the step, on the same port as in GHA.
		check("integration", "start-postgres && pnpm test:integration"),
		check("e2e", "start-postgres && pnpm build && pnpm e2e", { timeoutMinutes: 20 }),
	]);
}
