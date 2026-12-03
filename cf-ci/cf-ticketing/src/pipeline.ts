// Pipeline for tomashobza/synth-cf-ticketing. Mirrors .github/workflows/ci.yml in the project:
// static checks, unit + integration tests, e2e against `wrangler dev`, and the dry-run build,
// side by side on 4-vCPU machines.
import { type CheckOptions, type Ci, PipelineError } from "./index";

// The project pins Node 26 (.nvmrc) and pnpm 12 (packageManager). workflows/node has Node 24, and
// Node 26 dropped corepack, so both are baked into an image built from image/Dockerfile and pushed
// with `wrangler containers push cf-workflows/cf-ticketing-node26:2` (built with --provenance=false).
const IMAGE = {
	repository: "cf-ticketing-node26",
	digest: "sha256:2c3e92700d18e107f3be46974dec571cefd5a78c9fd4dbed8da9d9cc692b030d",
} as const;

const SIZE = "standard-4"; // 4 vCPU, like GitHub's ubuntu-latest

const ENV = { WRANGLER_SEND_METRICS: "false" };

// Everything `pnpm install` reads in this workspace. Copying only these into their own folder makes
// the install's input identical across commits that don't touch dependencies, so it can be cached.
const MANIFESTS = [
	"package.json",
	"pnpm-lock.yaml",
	"pnpm-workspace.yaml",
	"apps/api/package.json",
	"apps/notifications/package.json",
	"apps/web/package.json",
	"packages/shared/package.json",
];

// pnpm puts the store in root node_modules/.pnpm and symlinks each workspace package's deps from
// its own node_modules, so every one of these folders has to travel to the later checks.
const MODULE_DIRS = ["", "apps/api/", "apps/notifications/", "apps/web/", "packages/shared/"];

export default async function pipeline(ci: Ci) {
	// note: not ci.node()/ci.install(): the starter's cached install only sees the root package
	// files, which can't install a pnpm workspace with --frozen-lockfile.
	const source = await ci.source();
	const [repo] = source.inputs;

	const manifests = await ci.check("manifests", {
		...source,
		image: IMAGE,
		instanceSize: "standard-1",
		command: `for f in ${MANIFESTS.join(" ")}; do mkdir -p "/workspace/deps/$(dirname "$f")" && cp "$f" "/workspace/deps/$f"; done`,
		outputs: { deps: "deps" },
	});
	if (!manifests.passed) throw new PipelineError("Could not collect the package manifests. See `cf/manifests`.");

	const install = await ci.check("install", {
		image: IMAGE,
		instanceSize: SIZE,
		inputs: [manifests.outputs.deps],
		cwd: "deps",
		command: "pnpm install --frozen-lockfile",
		env: ENV,
		retries: 2,
		// Keyed by the manifests' content hash (plus image and command), so it reruns only when a
		// package.json, the lockfile or the workspace config changes.
		cache: true,
		outputs: Object.fromEntries(MODULE_DIRS.map((dir, i) => [`m${i}`, `deps/${dir}node_modules`])),
	});
	if (!install.passed) throw new PipelineError("Install failed, so no other steps ran. See `cf/install`.");

	const workspace: Partial<CheckOptions> = {
		image: IMAGE,
		instanceSize: SIZE,
		env: ENV,
		cwd: "repo",
		inputs: [
			repo,
			...MODULE_DIRS.map((dir, i) => {
				const out = install.outputs[`m${i}`];
				return out ? { ...out, path: `repo/${dir}node_modules` } : out;
			}),
		],
	};

	await Promise.all([
		// Deterministic for a given commit and lockfile, so a rerun on the same commit reuses it.
		ci.check("static", {
			...workspace,
			command: "pnpm lint && pnpm format:check && pnpm typecheck && pnpm types:check",
			cache: true,
		}),
		ci.check("test", {
			...workspace,
			command: "pnpm test:unit && pnpm test:integration",
			timeoutMinutes: 15,
		}),
		ci.check("e2e", {
			...workspace,
			command: "pnpm test:e2e",
			timeoutMinutes: 15,
		}),
		ci.check("build", {
			...workspace,
			command: "pnpm build",
			cache: true,
			// the equivalent of the GHA worker-bundles artifact
			outputs: {
				api: "repo/apps/api/dist",
				notifications: "repo/apps/notifications/dist",
				web: "repo/apps/web/dist",
				webWorker: "repo/apps/web/dist-worker",
			},
		}),
	]);
}
