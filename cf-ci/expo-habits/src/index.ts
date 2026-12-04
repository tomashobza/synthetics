// CI for tomashobza/synth-expo-habits on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

// note: step.runner() without a config gets the Workflows default of 5 retries with backoff, so a failing check retries for minutes
const CONFIG = { retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" } as const;

// note: Node 26 (the project's .nvmrc); workflows/node has Node 24. Built from image/Dockerfile, which adds git.
const IMAGE = { repository: "synth-expo-habits-node", digest: "sha256:819b1b05621507895517fa4b505f19def0320f4999667552f73dff37b492e0ea" } as const;
const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
const ENV = { CI: "true", NO_COLOR: "1", NPM_CONFIG_UPDATE_NOTIFIER: "false", NPM_CONFIG_FUND: "false" };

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
			// One container: fetch the commit (the scm outbound adds the GitHub token) and copy out what npm ci reads.
			const src = await run("checkout", {
				command: [
					`git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${this.env.GITHUB_REPO} ${sha}`,
					"git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git",
					"mkdir deps && cp repo/package.json repo/package-lock.json deps/",
				].join(" && "),
				outputs: { repo: "repo", deps: "deps" },
				globalOutbound: await this.env.REPO.outbound(),
			});

			const deps = await run("install", { inputs: [src.deps], command: "cd deps && npm ci", cache: true, outputs: { modules: "deps/node_modules" } });
			const inputs = [src.repo, { ...deps.modules!, path: "repo/node_modules" }];

			await Promise.allSettled([
				run("lint", { inputs, cache: true, command: "cd repo && npm run lint" }),
				run("format:check", { inputs, cache: true, command: "cd repo && npm run format:check" }),
				run("typecheck", { inputs, cache: true, command: "cd repo && npm run typecheck" }),
				// not cached: expo-doctor asks the Expo API about current SDK versions
				run("doctor", { inputs, command: "cd repo && npm run doctor" }),
				run("test", { inputs, command: "cd repo && npm test -- --ci" }),
				run("build", { inputs, command: "cd repo && npm run build", outputs: { web: "repo/dist/web" } }),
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
