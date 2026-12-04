// CI for tomashobza/synth-go-taskq on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

// note: Go 1.27.4, golangci-lint v2.15.0, make and Postgres 17 (`start-postgres`), built from image/Dockerfile.
// The digest is the linux/amd64 manifest; the multi-platform index that `docker push` prints is "Image not found".
const IMAGE = { repository: "go-taskq-ci", digest: "sha256:3609bdfaec1b41a8599001e8836875b496ebcdc948c9bde3ee0430ebc00378ea" } as const;
const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
const ENV = {
	CI: "true",
	GOMODCACHE: "/workspace/gomod",
	TASKQ_TEST_DATABASE_URL: "postgres://taskq:taskq@localhost:5432/taskq?sslmode=disable",
};

// note: runners have no Docker daemon, but run as root without seccomp, so Debian's dockerd starts in the step
const DOCKER = [
	"apt-get update -qq",
	"apt-get install -y -qq --no-install-recommends docker.io docker-cli docker-buildx > /dev/null",
	"(dockerd > /tmp/dockerd.log 2>&1 &)",
	"for i in $(seq 60); do docker info > /dev/null 2>&1 && break; sleep 1; done",
	"docker info > /dev/null || { tail -20 /tmp/dockerd.log; exit 1; }",
	"cd repo && docker build -t go-taskq:ci .",
	"docker run --rm --entrypoint /usr/local/bin/taskqctl go-taskq:ci help",
].join(" && ");

// note: the default step config retries 5 times with backoff, so one failed check took ~6 minutes
const CONFIG = { retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" } as const;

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
			// One container: fetch the commit (the scm outbound adds the GitHub token) and pull out go.mod/go.sum.
			const src = await run("checkout", {
				image: "workflows/node", // has git
				command: [
					`git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${this.env.GITHUB_REPO} ${sha}`,
					"git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git",
					"mkdir -p deps && cp repo/go.mod repo/go.sum deps/",
				].join(" && "),
				outputs: { repo: "repo", deps: "deps" },
				globalOutbound: await this.env.REPO.outbound(),
			});

			const deps = await run("deps", {
				inputs: [src.deps],
				command: "mkdir -p gomod && cd deps && go mod download && du -sh /workspace/gomod",
				cache: true,
				outputs: { gomod: "gomod" },
			});
			const inputs = [src.repo, deps.gomod];

			await Promise.allSettled([
				run("lint", { inputs, cache: true, command: "cd repo && go mod tidy -diff && make fmt-check && make vet && golangci-lint run ./..." }),
				run("test", { inputs, command: "start-postgres && cd repo && make test-integration" }),
				run("e2e", { inputs, command: "start-postgres && cd repo && make test-e2e" }),
				run("build", { inputs, cache: true, command: "cd repo && make build" }),
				run("docker", { image: "workflows/node", inputs: [src.repo], command: DOCKER }),
			]);
		} catch {
			// a failed checkout or deps step: report what ran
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
