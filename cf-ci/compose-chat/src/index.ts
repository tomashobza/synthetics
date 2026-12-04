// CI for tomashobza/synth-compose-chat on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

// note: step.runner() without a config gets the Workflows default of 5 retries with backoff, so a failing check retries for minutes
const CONFIG = { retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" } as const;

// note: Node 26, pnpm 12, Go 1.27, Postgres 18, Redis 8, golang-migrate, Docker + compose. Built from image/Dockerfile.
const IMAGE = {
	repository: "synth-compose-chat-ci",
	digest: "sha256:3060de8c7c483b7d655e033982b687e686b943e1bbc4c114a0cf9a5cf97d4f94",
} as const;
const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
const ENV = { CI: "true", NO_COLOR: "1" };
// Bump to start every cached step cold.
const SALT = "4";
const MIGRATE = "migrate -path /workspace/repo/db/migrations -database 'postgres://chat:chat@127.0.0.1:5437/chat?sslmode=disable' up";
// note: Go caches live in /workspace so they can travel between steps; one tar because restoring ~760 MB of small files took minutes.
const GO_ENV = { ...ENV, GOMODCACHE: "/workspace/gomod", GOCACHE: "/workspace/gocache", GOFLAGS: "-modcacherw" };
const UNTAR = "tar -xf /workspace/gotar/go.tar -C /workspace";

// What each dependency step reads, copied to deps/<dir> so its cache key only changes with them.
const NODE_FILES = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];
const MANIFESTS = {
	gateway: { dir: "services/gateway", files: NODE_FILES },
	web: { dir: "services/web", files: NODE_FILES },
	e2e: { dir: "e2e", files: NODE_FILES },
	history: { dir: "services/history", files: ["go.mod", "go.sum"] },
	moderation: { dir: "services/moderation", files: ["pyproject.toml", "uv.lock", ".python-version", "README.md"] },
};
type Project = keyof typeof MANIFESTS;

type Result = { name: string; exitCode: number; cached: boolean; log: string };

export class CI extends WorkflowEntrypoint<Env, { sha: string }> {
	async run(event: WorkflowEvent<{ sha: string }>, step: WorkflowStep) {
		const { sha } = event.payload;
		const results: Result[] = [];

		const run = async (name: string, options: RunnerOptions) => {
			// note: cached steps must not allow failure, or a flaky failure would be cached too
			const r = await step
				.runner(name, CONFIG, { image: IMAGE, instanceSize: SIZE, allowFailure: !options.cache, ...options, env: { ...ENV, ...options.env } })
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
					...Object.values(MANIFESTS).map(({ dir, files }) => `mkdir -p deps/${dir} && cp ${files.map((f) => `repo/${dir}/${f}`).join(" ")} deps/${dir}/`),
				].join(" && "),
				outputs: { repo: "repo", ...Object.fromEntries(Object.entries(MANIFESTS).map(([name, { dir }]) => [name, `deps/${dir}`])) },
				globalOutbound: await this.env.REPO.outbound(),
			});
			const manifest = (name: Project) => ({ ...src[name]!, path: `repo/${MANIFESTS[name].dir}` });
			const cd = (name: Project) => `cd repo/${MANIFESTS[name].dir}`;

			const node = async (name: "gateway" | "web", test: string) => {
				const deps = await run(`${name}-install`, {
					inputs: [manifest(name)],
					command: `${cd(name)} && pnpm install --frozen-lockfile`,
					outputs: { modules: `repo/${MANIFESTS[name].dir}/node_modules` },
					cache: { key: SALT },
				});
				const inputs = [src.repo, deps.modules];
				await Promise.allSettled([
					run(`${name}-static`, { inputs, cache: { key: SALT }, command: `${cd(name)} && pnpm run lint && pnpm run format:check && pnpm run typecheck` }),
					run(`${name}-test`, { inputs, command: `${cd(name)} && ${test}` }),
					run(`${name}-build`, { inputs, cache: { key: SALT }, command: `${cd(name)} && pnpm run build` }),
				]);
			};

			const history = async () => {
				// Module downloads plus compiled std and direct dependencies (normal and -race): what setup-go caches on GitHub.
				const deps = await run("history-deps", {
					inputs: [manifest("history")],
					env: GO_ENV,
					command: [
						cd("history"),
						"go mod download && go build std && go build -race std",
						"for m in $(go list -m -f '{{if not (or .Main .Indirect)}}{{.Path}}{{end}}' all); do go build \"$m/...\" 2>/dev/null; go build -race \"$m/...\" 2>/dev/null; true; done",
						"mkdir -p /workspace/gotar && tar -cf /workspace/gotar/go.tar -C /workspace gomod gocache",
					].join(" && "),
					outputs: { gotar: "gotar" },
					cache: { key: SALT },
				});
				const inputs = [src.repo, deps.gotar];
				await Promise.allSettled([
					run("history-static", {
						inputs,
						env: GO_ENV,
						cache: { key: SALT },
						command: `${UNTAR} && ${cd("history")} && out="$(gofmt -l .)" && if [ -n "$out" ]; then echo "gofmt needed:"; echo "$out"; exit 1; fi && go vet ./... && go vet -tags integration ./... && go build ./...`,
					}),
					run("history-test", {
						inputs,
						env: GO_ENV,
						command: `${UNTAR} && ${cd("history")} && go test -race -count=1 ./... && start-services && ${MIGRATE} && go test -race -count=1 -tags integration ./...`,
					}),
				]);
			};

			const moderation = async () => {
				const deps = await run("moderation-deps", {
					image: "workflows/python",
					inputs: [manifest("moderation")],
					command: `${cd("moderation")} && uv sync --frozen --no-install-project`,
					outputs: { venv: `repo/${MANIFESTS.moderation.dir}/.venv` },
					cache: { key: SALT },
				});
				const inputs = [src.repo, deps.venv];
				await Promise.allSettled([
					run("moderation-static", {
						image: "workflows/python",
						inputs,
						cache: { key: SALT },
						command: `${cd("moderation")} && uv sync --frozen && uv run --frozen ruff check . && uv run --frozen ruff format --check . && uv run --frozen mypy`,
					}),
					run("moderation-test", { image: "workflows/python", inputs, command: `${cd("moderation")} && uv sync --frozen && uv run --frozen pytest` }),
				]);
			};

			const e2e = async () => {
				const deps = await run("e2e-install", {
					inputs: [manifest("e2e")],
					command: `${cd("e2e")} && pnpm install --frozen-lockfile`,
					outputs: { modules: "repo/e2e/node_modules" },
					cache: { key: SALT },
				});
				await run("e2e", {
					inputs: [src.repo, deps.modules],
					command: [
						`${cd("e2e")} && pnpm run lint && pnpm run format:check && pnpm run typecheck`,
						"(dockerd > /tmp/dockerd.log 2>&1 &)",
						"for i in $(seq 1 60); do docker info > /dev/null 2>&1 && break; sleep 0.5; done",
						"cd .. && docker compose build && docker compose up -d --wait --wait-timeout 180 && cd e2e",
						"pnpm run test || { docker compose -f ../docker-compose.yml logs --no-color | tail -200; exit 1; }",
					].join(" && "),
				});
			};

			await Promise.allSettled([
				node("gateway", `pnpm run test && start-services && ${MIGRATE} && pnpm run test:integration`),
				node("web", "pnpm run test"),
				history(),
				moderation(),
				e2e(),
			]);
		} catch {
			// a failed checkout: report what ran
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
