// Pipeline for tomashobza/synth-go-taskq: the same work as its GitHub Actions
// workflow (.github/workflows/ci.yml), ported to Cloudflare CI.
import type { CheckOptions, Ci } from "./index";

// CI image built from ../image/Dockerfile and pushed to the account registry:
// Go 1.27.4 (the go.mod toolchain), golangci-lint v2.15.0, make, and Postgres 17
// started per check by `start-postgres` (runners have no service containers).
// note: the digest is the linux/amd64 image manifest, not the multi-platform index `docker push` prints;
// the index digest fails with "Image not found".
const IMAGE = {
	repository: "go-taskq-ci",
	digest: "sha256:3609bdfaec1b41a8599001e8836875b496ebcdc948c9bde3ee0430ebc00378ea",
} as const;

const DB_URL = "postgres://taskq:taskq@localhost:5432/taskq?sslmode=disable";

export default async function pipeline(ci: Ci) {
	const [source, goMod, goSum] = await Promise.all([ci.source(), ci.readFile("go.mod"), ci.readFile("go.sum")]);
	if (goMod === null || goSum === null) {
		await ci.skip("deps", "No go.mod/go.sum at this commit.");
		return;
	}

	// Module download, cached like ci.install: the command embeds go.mod and go.sum
	// (not the whole checkout), so the cache key changes only when they do.
	const deps = await ci.check("deps", {
		image: IMAGE,
		instanceSize: "standard-4",
		cwd: "/workspace",
		env: { GOMODCACHE: "/workspace/gomod" },
		command: [
			"mkdir -p mod gomod && cd mod",
			`cat > go.mod <<'GOMOD_EOF'\n${goMod}\nGOMOD_EOF`,
			`cat > go.sum <<'GOSUM_EOF'\n${goSum}\nGOSUM_EOF`,
			"go mod download && du -sh /workspace/gomod",
		].join("\n"),
		outputs: { gomod: "gomod" },
		cache: { key: "go-taskq-gomod-1" },
		retries: 2,
	});
	if (!deps.passed) {
		for (const name of ["lint", "test", "e2e", "build"]) await ci.skip(name, "Skipped because cf/deps failed.");
		await ci.skip("docker", "Skipped because cf/deps failed.");
		return;
	}

	const go: Partial<CheckOptions> = {
		image: IMAGE,
		instanceSize: "standard-4",
		inputs: [...source.inputs, deps.outputs.gomod],
		env: { GOMODCACHE: "/workspace/gomod", TASKQ_TEST_DATABASE_URL: DB_URL },
	};

	await Promise.all([
		// Deterministic for a given commit, so a rerun on the same SHA reuses them.
		ci.check("lint", {
			...go,
			command: "go mod tidy -diff && make fmt-check && make vet && golangci-lint run ./...",
			cache: true,
		} as CheckOptions),
		ci.check("test", {
			...go,
			command: "start-postgres && make test-integration",
			timeoutMinutes: 15,
		} as CheckOptions),
		ci.check("e2e", {
			...go,
			command: "start-postgres && make test-e2e",
			timeoutMinutes: 15,
		} as CheckOptions),
		ci.check("build", { ...go, command: "make build", cache: true } as CheckOptions),
		ci.skip(
			"docker",
			"Cloudflare CI runners have no Docker daemon (no `docker`, no /var/run/docker.sock), so `docker build` of the project's Dockerfile cannot run here. GitHub Actions builds it with buildx.",
		),
	]);
}
