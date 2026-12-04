// CI for tomashobza/synth-turbo-shop on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

// note: step.runner() without a config gets the Workflows default of 5 retries with backoff, so a failing check retries for minutes
const CONFIG = { retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" } as const;

// note: Node 26 + pnpm 12 (the project's pins), Postgres 17 and Playwright's headless Chromium; built from
// image/Dockerfile. The digest is the linux/amd64 manifest, not the index `docker push` prints.
const IMAGE = { repository: "turbo-shop-ci", digest: "sha256:0d5985293bab8c4dfe2a5959e036b03fbd0acb6389396f8d2f5d3108a4e89cc3" } as const;
const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
const ENV = { CI: "true", NEXT_TELEMETRY_DISABLED: "1", TURBO_TELEMETRY_DISABLED: "1", PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright" };
const CACHE = "turbo-shop-3";

// Everything `pnpm install` reads, copied to deps/ so the install's cache key only changes with them.
const MANIFESTS =
	"find . -name node_modules -prune -o \\( -name package.json -o -name pnpm-lock.yaml -o -name pnpm-workspace.yaml -o -name .npmrc \\) -type f -print" +
	' | while read -r f; do mkdir -p "../deps/$(dirname "$f")" && cp "$f" "../deps/$f"; done';
// pnpm gives every workspace package its own node_modules; they travel as one output and are moved back per step.
const COLLECT_MODULES =
	'find . -name node_modules -prune -type d | while read -r d; do mkdir -p "/workspace/modules/$(dirname "$d")" && mv "$d" "/workspace/modules/$d"; done';
// note: restoring the modules output onto repo/ clobbers the code instead of merging, hence the mv
const LINK_MODULES =
	'(cd /workspace/modules && find . -name node_modules -prune -type d | while read -r d; do mv "$d" "/workspace/repo/$d"; done) && cd /workspace/repo';

type Result = { name: string; exitCode: number; cached: boolean; log: string };

export class CI extends WorkflowEntrypoint<Env, { sha: string }> {
	async run(event: WorkflowEvent<{ sha: string }>, step: WorkflowStep) {
		const { sha } = event.payload;
		const results: Result[] = [];

		const run = async (name: string, options: RunnerOptions) => {
			// note: cached steps must not allow failure, or a flaky failure would be cached too
			const r = await step
				.runner(name, CONFIG, { image: IMAGE, instanceSize: SIZE, env: ENV, allowFailure: !options.cache, ...options })
				.catch((error) => ({ exitCode: -1, cached: false, outputs: {} as Record<string, RunnerOutput | null>, logs: { data: String(error), truncated: false } }));
			const log = "data" in r.logs ? r.logs.data : r.logs.stdout.data + r.logs.stderr.data;
			results.push({ name, exitCode: r.exitCode, cached: !!r.cached, log: log.slice(-3000) });
			if (r.exitCode !== 0) throw new Error(`${name} failed`);
			return r.outputs;
		};

		try {
			const src = await run("checkout", {
				image: "workflows/node", // as the starter's download step used
				instanceSize: "standard-2",
				command: [
					`git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${this.env.GITHUB_REPO} ${sha}`,
					"git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git",
					`mkdir -p deps && cd repo && ${MANIFESTS}`,
				].join(" && "),
				outputs: { repo: "repo", deps: "deps" },
				globalOutbound: await this.env.REPO.outbound(),
			});

			const deps = await run("install", {
				inputs: [src.deps],
				command: `cd deps && pnpm install --frozen-lockfile && ${COLLECT_MODULES}`,
				cache: { key: `${CACHE} pnpm@12.21.0` },
				outputs: { modules: "modules" },
			});
			const inputs = [src.repo, deps.modules];
			const check = (name: string, command: string, cache = false) =>
				run(name, { inputs, command: `${LINK_MODULES} && ${command}`, ...(cache ? { cache: { key: CACHE } } : {}) });

			await Promise.allSettled([
				check("format", "pnpm format:check", true),
				check("lint", "pnpm lint", true),
				check("typecheck", "pnpm typecheck", true),
				check("test", "pnpm test"),
				// No service containers: Postgres runs inside the step on :5433, like the GHA service.
				check("integration", "start-postgres && pnpm test:integration"),
				check("e2e", "start-postgres && pnpm build && pnpm e2e"),
			]);
		} catch {
			// a failed checkout or install: report what ran
		}

		const passed = results.every((r) => r.exitCode === 0);
		await step.do("finish cf/summary", async () => {
			const checkout = await this.env.REPO.checkout({ sha });
			try {
				await Promise.all([
					...results.map((r) =>
						checkout.checks.write(`cf/${r.name}`, {
							status: "completed",
							conclusion: r.exitCode === 0 ? "success" : "failure",
							title: r.cached ? "reused from cache" : r.exitCode === 0 ? "passed" : "failed",
							summary: "```\n" + r.log + "\n```",
						}),
					),
					checkout.checks.write("cf/summary", {
						status: "completed",
						conclusion: passed ? "success" : "failure",
						title: passed ? "CI passed" : `failed: ${results.filter((r) => r.exitCode).map((r) => r.name).join(", ")}`,
						summary: results.map((r) => `- ${r.exitCode ? "❌" : "✅"} ${r.name}${r.cached ? " (cached)" : ""}`).join("\n"),
					}),
				]);
			} finally {
				checkout[Symbol.dispose]();
			}
		});
		return { conclusion: passed ? "passed" : "failed", steps: results.map(({ log, ...r }) => r) };
	}
}

export default { fetch: () => new Response("Not found", { status: 404 }) } satisfies ExportedHandler<Env>;
