// Your pipeline. This is the only file you need to edit.
// After you change it, run `npm run deploy`. Runs on every branch use the new
// version a few minutes later.
import type { CheckOptions, Ci } from "./index";

// The package.json scripts to run, if they exist. They run side by side, each
// on its own machine, once (no retries). Each one becomes a GitHub check, such
// as ci/test.
const SCRIPTS = ["lint", "format:check", "typecheck", "test", "build"];

// Options for one of the scripts above. The defaults are a standard-2 machine
// (1 vCPU), a 10-minute timeout, no retries, no cache, and the workflows/node
// image (Node.js 24, npm, pnpm, yarn, Bun, git, curl, jq, and build-essential).
const OPTIONS: Record<string, Partial<CheckOptions>> = {
	// A larger machine and more time. standard-3 has 2 vCPUs, standard-4 has 4.
	// test: { instanceSize: "standard-4", timeoutMinutes: 20 },
	//
	// Environment variables. They are not secret: values can appear in logs.
	// build: { env: { NODE_ENV: "production", VITE_API_URL: "https://example.com" } },
	//
	// Skip a check when its result can't change. It is reused until the code,
	// node_modules, the command, or env change. Only for deterministic steps: a
	// failure is reused too, so a flaky failure would keep showing up.
	// typecheck: { cache: true },
	//
	// Credentials for one step's HTTPS requests. See the examples below.
	// test: { credentials: [{ host: "api.example.com", header: "authorization", secret: "EXAMPLE_TOKEN", scheme: "Bearer" }] },
};

export default async function pipeline(ci: Ci) {
	// Reads package.json and the lockfile at the commit being tested, and picks
	// npm, pnpm, or yarn. If package.json is in a folder, use ci.node({ dir: "app" }).
	const project = await ci.node();

	// Downloads your code, then installs dependencies once, as the check
	// ci/install. The install is cached: while package.json, the lockfile, and
	// the package manager's config (.npmrc, pnpm-workspace.yaml, .yarnrc.yml)
	// stay the same, later runs reuse node_modules without installing.
	// Only node_modules is cached. Warm tool caches, such as .tsbuildinfo or
	// Vite's, are not, so typecheck and build start cold on every commit.
	// Network errors are retried twice. Other failures, such as a lockfile that
	// does not match package.json, fail at once.
	//
	// To turn the cache off: ci.install(project, { cache: false }).
	// Private npm registry: add credentials. Your .npmrc points the scope at the
	// registry (`@acme:registry=https://npm.example.com/`) without a token, and
	// npm still reaches registry.npmjs.org for public packages:
	//
	//   const workspace = await ci.install(project, {
	//     credentials: [{ host: "npm.example.com", header: "authorization", secret: "NPM_TOKEN", scheme: "Bearer" }],
	//   });
	const workspace = await ci.install(project);

	await Promise.all(
		project.scriptsToRun(SCRIPTS).map((script) =>
			ci.check(script, { ...workspace, ...OPTIONS[script], command: project.run(script) }),
		),
	);

	// Examples. Uncomment and edit them, then run `npm run deploy`.
	//
	// Add a custom step. It gets its own check, ci/audit:
	//
	//   await ci.check("audit", { ...workspace, command: "npm audit --audit-level=high" });
	//
	// Run a step after another. Save files with `outputs`, then restore them
	// with `inputs`. Paths are relative to /workspace. Your code is in repo/, and
	// workspace.cwd is the folder with package.json, such as repo/app:
	//
	//   const build = await ci.check("bundle", {
	//     ...workspace,
	//     command: project.run("build"),
	//     outputs: { dist: `${workspace.cwd}/dist` },
	//   });
	//   if (build.passed) {
	//     await ci.check("smoke", {
	//       ...workspace,
	//       inputs: [...workspace.inputs, build.outputs.dist],
	//       command: "node scripts/smoke-test.mjs dist",
	//     });
	//   } else {
	//     await ci.skip("smoke", "Skipped because ci/bundle failed.");
	//   }
	//
	// For a larger machine, environment variables, or a cache, see OPTIONS above.
	//
	// Credentials. The value is a Worker secret: `npm run setup` offers to set
	// it. It is added to the step's HTTPS requests to that exact host only, and
	// never enters the container, its logs, or its files. Other hosts are
	// reached without it; add `strict: true` to refuse them instead. Never list
	// a host that sends request headers back, such as an echo service.
	// With credentials, a step can use only HTTP(S): no SSH, so use https:// git
	// URLs, and run wget as `wget --ca-certificate="$SSL_CERT_FILE"`.
	//
	// Read-only wrangler commands against your Cloudflare account. Add wrangler
	// to your devDependencies. It needs a CLOUDFLARE_API_TOKEN to start, so the
	// container gets a placeholder, and the proxy replaces it with the secret.
	// Only GET and HEAD are allowed, and strict refuses every other host, so
	// this step cannot change anything. Store a token with read permissions:
	//
	//   await ci.check("deployments", {
	//     ...workspace,
	//     command: "npx wrangler deployments list",
	//     env: { CLOUDFLARE_API_TOKEN: "placeholder", CLOUDFLARE_ACCOUNT_ID: "<ACCOUNT_ID>", WRANGLER_SEND_METRICS: "false" },
	//     credentials: [{ host: "api.cloudflare.com", header: "authorization", secret: "CLOUDFLARE_API_TOKEN", scheme: "Bearer", methods: ["GET", "HEAD"] }],
	//     strict: true,
	//   });
	//
	// Install a tool first. The workflows/node image has git, curl, and jq, but
	// your code arrives without .git history. For other tools, use apt-get:
	//
	//   await ci.check("docs", {
	//     ...workspace,
	//     command: "apt-get update -qq && apt-get install -y -qq python3 > /dev/null && python3 scripts/docs.py",
	//   });
}
