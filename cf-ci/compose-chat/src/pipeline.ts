// compose-chat pipeline: the same work as .github/workflows/ci.yml in the project repo.
// Image and toolchain choices are explained in image/Dockerfile.
import type { CheckOptions, Ci } from "./index";

// Node 26, pnpm 12, Go 1.27, Postgres 18, Redis 8, golang-migrate, Docker + compose. Built from image/.
const IMAGE: RunnerImage = {
	repository: "synth-compose-chat-ci",
	digest: "sha256:3060de8c7c483b7d655e033982b687e686b943e1bbc4c114a0cf9a5cf97d4f94",
};
const SIZE: RunnerSize = "standard-4";
const MIGRATE = "migrate -path /workspace/repo/db/migrations -database 'postgres://chat:chat@127.0.0.1:5437/chat?sslmode=disable' up";
// Go caches live in /workspace so they can be passed between steps as outputs.
const GO_ENV = { GOMODCACHE: "/workspace/gomod", GOCACHE: "/workspace/gocache", GOFLAGS: "-modcacherw" };

type Opts = Partial<CheckOptions>;

// Bump to start every cached step cold.
const SALT = "4";
const NODE_FILES = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];
const MANIFESTS: Record<string, { dir: string; files: string[] }> = {
	gateway: { dir: "services/gateway", files: NODE_FILES },
	web: { dir: "services/web", files: NODE_FILES },
	e2e: { dir: "e2e", files: NODE_FILES },
	history: { dir: "services/history", files: ["go.mod", "go.sum"] },
	moderation: { dir: "services/moderation", files: ["pyproject.toml", "uv.lock", ".python-version", "README.md"] },
};

type Src = { inputs: (RunnerOutput | null | undefined)[] };
type Manifests = Record<string, RunnerOutput | null>;

export default async function pipeline(ci: Ci) {
	const src = await ci.source();
	// Copies just the dependency manifests out of the code, so each install below is cached by its
	// manifests alone (the code changes on every commit). One container for all five projects.
	const copied = await ci.check("manifests", {
		...src,
		cwd: ".",
		command: Object.entries(MANIFESTS)
			.map(([name, m]) => `mkdir -p manifests/${name} && cp ${m.files.map((f) => `repo/${m.dir}/${f}`).join(" ")} manifests/${name}/`)
			.join(" && "),
		outputs: Object.fromEntries(Object.keys(MANIFESTS).map((name) => [name, `manifests/${name}`])),
	});
	if (!copied.passed) throw new Error("could not read the dependency manifests");
	const manifests: Manifests = Object.fromEntries(
		Object.entries(MANIFESTS).map(([name, m]) => {
			const out = copied.outputs[name];
			return [name, out ? { ...out, path: `repo/${m.dir}` } : null];
		}),
	);
	await Promise.all([
		node(ci, src, manifests, "gateway", {
			static: "pnpm run lint && pnpm run format:check && pnpm run typecheck",
			test: `pnpm run test && start-services && ${MIGRATE} && pnpm run test:integration`,
			build: "pnpm run build",
		}),
		node(ci, src, manifests, "web", {
			static: "pnpm run lint && pnpm run format:check && pnpm run typecheck",
			test: "pnpm run test",
			build: "pnpm run build",
		}),
		history(ci, src, manifests),
		moderation(ci, src, manifests),
		e2e(ci, src, manifests),
	]);
}

/** Installs a pnpm project once, cached by its manifests, and returns the inputs later steps restore. */
async function pnpmInstall(ci: Ci, src: Src, manifests: Manifests, name: string) {
	const dir = MANIFESTS[name].dir;
	const result = await ci.check(`${name}-install`, {
		inputs: [manifests[name]],
		cwd: `repo/${dir}`,
		image: IMAGE,
		instanceSize: SIZE,
		command: "pnpm install --frozen-lockfile",
		outputs: { modules: `repo/${dir}/node_modules` },
		cache: { key: SALT },
		retries: 2,
	});
	return result.passed ? { inputs: [...src.inputs, result.outputs.modules], cwd: `repo/${dir}` } : null;
}

async function node(ci: Ci, src: Src, manifests: Manifests, name: string, list: Record<string, string>) {
	const ws = await pnpmInstall(ci, src, manifests, name);
	if (!ws) return ci.skip(name, `${name}-install failed`);
	await checks(ci, name, ws, list, { static: { cache: { key: SALT } }, build: { cache: { key: SALT } } });
}

async function history(ci: Ci, src: Src, manifests: Manifests) {
	const dir = MANIFESTS.history.dir;
	// Module downloads plus compiled std and dependencies (normal and -race): what setup-go's cache
	// saves on GitHub. Only go.mod/go.sum are present, so dependencies are built per direct dependency;
	// sub-packages that need test-only deps fail and are skipped, which only costs a warmer cache.
	const deps = await ci.check("history-deps", {
		inputs: [manifests.history],
		cwd: `repo/${dir}`,
		image: IMAGE,
		instanceSize: SIZE,
		env: GO_ENV,
		command:
			"go mod download && go build std && go build -race std && " +
			"for m in $(go list -m -f '{{if not (or .Main .Indirect)}}{{.Path}}{{end}}' all); do go build \"$m/...\" 2>/dev/null; go build -race \"$m/...\" 2>/dev/null; done; " +
			// One archive instead of tens of thousands of small files: restoring those took minutes.
			"du -sh /workspace/gomod /workspace/gocache; mkdir -p /workspace/gotar && tar -cf /workspace/gotar/go.tar -C /workspace gomod gocache",
		outputs: { gotar: "gotar" },
		cache: { key: SALT },
		retries: 2,
	});
	if (!deps.passed) return ci.skip("history", "history-deps failed");
	const ws = { inputs: [...src.inputs, deps.outputs.gotar], cwd: `repo/${dir}` };
	const untar = "tar -xf /workspace/gotar/go.tar -C /workspace && ";
	await checks(
		ci,
		"history",
		ws,
		{
			static:
				untar +
				'out="$(gofmt -l .)"; if [ -n "$out" ]; then echo "gofmt needed:"; echo "$out"; exit 1; fi; ' +
				"go vet ./... && go vet -tags integration ./... && go build ./...",
			test: `${untar}go test -race -count=1 ./... && start-services && ${MIGRATE} && go test -race -count=1 -tags integration ./...`,
		},
		{ static: { env: GO_ENV, cache: { key: SALT } }, test: { env: GO_ENV } },
	);
}

async function moderation(ci: Ci, src: Src, manifests: Manifests) {
	const dir = MANIFESTS.moderation.dir;
	const python: Opts = { image: "workflows/python", instanceSize: SIZE };
	const deps = await ci.check("moderation-deps", {
		...python,
		inputs: [manifests.moderation],
		cwd: `repo/${dir}`,
		command: "uv sync --frozen --no-install-project",
		outputs: { venv: `repo/${dir}/.venv` },
		cache: { key: SALT },
		retries: 2,
	});
	if (!deps.passed) return ci.skip("moderation", "moderation-deps failed");
	const ws = { inputs: [...src.inputs, deps.outputs.venv], cwd: `repo/${dir}` };
	await Promise.all([
		ci.check("moderation-static", {
			...ws,
			...python,
			cache: { key: SALT },
			command: "uv sync --frozen && uv run --frozen ruff check . && uv run --frozen ruff format --check . && uv run --frozen mypy",
		}),
		ci.check("moderation-test", { ...ws, ...python, command: "uv sync --frozen && uv run --frozen pytest" }),
	]);
}

async function e2e(ci: Ci, src: Src, manifests: Manifests) {
	const ws = await pnpmInstall(ci, src, manifests, "e2e");
	if (!ws) return ci.skip("e2e", "e2e-install failed");
	await ci.check("e2e", {
		...ws,
		image: IMAGE,
		instanceSize: SIZE,
		timeoutMinutes: 25,
		command: [
			"pnpm run lint && pnpm run format:check && pnpm run typecheck",
			"(dockerd > /tmp/dockerd.log 2>&1 &)",
			"for i in $(seq 1 60); do docker info > /dev/null 2>&1 && break; sleep 0.5; done",
			"cd .. && docker compose build && docker compose up -d --wait --wait-timeout 180 && cd e2e",
			"pnpm run test || { docker compose -f ../docker-compose.yml logs --no-color | tail -200; exit 1; }",
		].join(" && "),
	});
}

/** One check per concern, each on its own machine, all from the same restored workspace. */
function checks(ci: Ci, prefix: string, ws: Pick<CheckOptions, "inputs" | "cwd">, list: Record<string, string>, opts: Record<string, Opts> = {}) {
	return Promise.all(
		Object.entries(list).map(([name, command]) =>
			ci.check(`${prefix}-${name}`, { ...ws, image: IMAGE, instanceSize: SIZE, ...opts[name], command }),
		),
	);
}
