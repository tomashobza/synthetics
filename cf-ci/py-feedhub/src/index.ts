// CI for tomashobza/synth-py-feedhub on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";

// note: python:3.13-slim-trixie + uv 0.13.12 + Postgres 17 + Redis (runners have no service containers).
// Built, pushed and prepared by image/push.sh; the digest is the linux/amd64 manifest.
const IMAGE = { repository: "py-feedhub-ci", digest: "sha256:a6deac39a8e6a8c07de09c5c5ce66f72e62e6f4471aec8924c116926a13b42cb" } as const;
const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
const ENV = {
	// note: the venv's script shebangs point into it, so it must be at the same absolute path in every step
	UV_PROJECT_ENVIRONMENT: "/workspace/venv",
	UV_PYTHON_DOWNLOADS: "never",
	UV_LINK_MODE: "copy",
	UV_LOCKED: "1",
	NO_COLOR: "1",
};
// Everything `uv sync --no-install-project` reads, copied to deps/ so the install's cache key only changes with them.
const INSTALL_FILES = "pyproject.toml uv.lock .python-version";

// Runners run as root without seccomp, so Debian's dockerd starts inside the step; buildx gives BuildKit for the cache mounts.
const START_DOCKER = [
	"apt-get update -qq",
	"apt-get install -y -qq --no-install-recommends docker.io docker-cli docker-buildx > /dev/null",
	"(dockerd > /tmp/dockerd.log 2>&1 &)",
	"for i in $(seq 60); do docker info > /dev/null 2>&1 && break; sleep 1; done",
	"docker info > /dev/null || { tail -20 /tmp/dockerd.log; exit 1; }",
].join(" && ");

type Result = { name: string; exitCode: number; cached: boolean; log: string };

export class CI extends WorkflowEntrypoint<Env, { sha: string }> {
	async run(event: WorkflowEvent<{ sha: string }>, step: WorkflowStep) {
		const { sha } = event.payload;
		const results: Result[] = [];

		const run = async (name: string, options: RunnerOptions, config: WorkflowStepConfig = { retries: { limit: 0, delay: "1 second" }, timeout: "15 minutes" }) => {
			// note: cached steps must not allow failure, or a flaky failure would be cached too
			const r = await step
				.runner(name, config, { image: IMAGE, instanceSize: SIZE, env: ENV, allowFailure: !options.cache, ...options })
				.catch((error) => ({ exitCode: -1, cached: false, outputs: {} as Record<string, RunnerOutput | null>, logs: { data: String(error), truncated: false } }));
			const log = "data" in r.logs ? r.logs.data : r.logs.stdout.data + r.logs.stderr.data;
			results.push({ name, exitCode: r.exitCode, cached: !!r.cached, log: log.slice(-3000) });
			if (r.exitCode !== 0) throw new Error(`${name} failed`);
			return r.outputs;
		};

		try {
			// One container: fetch the commit (the scm outbound adds the GitHub token) and pull out the install files.
			const src = await run(
				"checkout",
				{
					image: "workflows/node", // has git; the project image doesn't
					command: [
						`git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${this.env.GITHUB_REPO} ${sha}`,
						"git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git",
						`mkdir deps && cd repo && cp ${INSTALL_FILES} ../deps/`,
					].join(" && "),
					outputs: { repo: "repo", deps: "deps" },
					globalOutbound: await this.env.REPO.outbound(),
				},
				{ retries: { limit: 3, delay: "5 seconds" }, timeout: "10 minutes" },
			);

			const deps = await run(
				"install",
				{ inputs: [src.deps], command: "cd deps && uv sync --no-install-project", cache: true, outputs: { venv: "venv" } },
				{ retries: { limit: 2, delay: "10 seconds" }, timeout: "15 minutes" },
			);
			const inputs = [src.repo, deps.venv];

			await Promise.allSettled([
				run("lint", { inputs, cache: true, command: "cd repo && uv sync && uv run ruff check . && uv run ruff format --check . && uv run mypy" }),
				run(
					"test",
					{
						inputs,
						command:
							"start-services && cd repo && uv sync && uv run alembic upgrade head && uv run alembic check && " +
							"uv run pytest --cov --cov-report=term --cov-report=xml --junitxml=junit.xml",
						outputs: { coverage: "repo/coverage.xml", junit: "repo/junit.xml" },
					},
					{ retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" },
				),
				run("build", { inputs: [src.repo], command: "cd repo && uv build", outputs: { dist: "repo/dist" } }),
				run("image", { inputs: [src.repo], command: `${START_DOCKER} && cd repo && docker build -t py-feedhub:ci .` }, { retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" }),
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
