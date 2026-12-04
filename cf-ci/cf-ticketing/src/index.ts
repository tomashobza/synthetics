// CI for tomashobza/synth-cf-ticketing on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

// note: step.runner() without a config gets the Workflows default of 5 retries with backoff, so a failing check retries for minutes
const CONFIG = { retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" } as const;

// note: Node 26 + pnpm 12 (the project's pins); workflows/node has Node 24. Built from image/Dockerfile.
const IMAGE = { repository: "cf-ticketing-node26", digest: "sha256:2c3e92700d18e107f3be46974dec571cefd5a78c9fd4dbed8da9d9cc692b030d" } as const;
const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
const ENV = { WRANGLER_SEND_METRICS: "false" };

// Everything `pnpm install` reads, copied to deps/ so the install's cache key only changes with them.
const MANIFESTS = "package.json pnpm-lock.yaml pnpm-workspace.yaml apps/*/package.json packages/*/package.json";
// pnpm symlinks each workspace package's deps from its own node_modules, so all of them travel.
const MODULES = ["", "apps/api/", "apps/notifications/", "apps/web/", "packages/shared/"];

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
			// One container: fetch the commit (the scm outbound adds the GitHub token) and pull out the manifests.
			const src = await run("checkout", {
				image: "workflows/node", // has git; the project image doesn't
				command: [
					`git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${this.env.GITHUB_REPO} ${sha}`,
					"git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git",
					`cd repo && for f in ${MANIFESTS}; do mkdir -p "../deps/$(dirname "$f")" && cp "$f" "../deps/$f"; done`,
				].join(" && "),
				outputs: { repo: "repo", deps: "deps" },
				globalOutbound: await this.env.REPO.outbound(),
			});

			const deps = await run("install", {
				inputs: [src.deps],
				command: "cd deps && pnpm install --frozen-lockfile",
				cache: true,
				outputs: Object.fromEntries(MODULES.map((dir, i) => [`m${i}`, `deps/${dir}node_modules`])),
			});
			const inputs = [src.repo, ...MODULES.map((dir, i) => ({ ...deps[`m${i}`]!, path: `repo/${dir}node_modules` }))];

			await Promise.allSettled([
				run("static", { inputs, cache: true, command: "cd repo && pnpm lint && pnpm format:check && pnpm typecheck && pnpm types:check" }),
				run("test", { inputs, command: "cd repo && pnpm test:unit && pnpm test:integration" }),
				run("e2e", { inputs, command: "cd repo && pnpm test:e2e" }),
				run("build", { inputs, cache: true, command: "cd repo && pnpm build" }),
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
