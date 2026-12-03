// Pipeline for tomashobza/synth-py-feedhub: the same work as its .github/workflows/ci.yml
// (lint, tests with Postgres + Redis, package build, Docker image build).
// After you change it, run `npx wrangler deploy`.
import type { CheckOptions, Ci } from "./index";
import { cloneCommand } from "./github";

// Built, pushed and prepared by image/push.sh: python:3.13-slim-trixie, uv 0.13.12,
// Postgres 17 and Redis, started per test run by `start-services` (runners have no service containers).
// note: the digest is the linux/amd64 manifest, and runners need it prepared (image-preparations API) first.
const IMAGE = {
	repository: "py-feedhub-ci",
	digest: "sha256:a6deac39a8e6a8c07de09c5c5ce66f72e62e6f4471aec8924c116926a13b42cb",
} as const;
const SIZE = "standard-4";
// Files `uv sync --no-install-project` reads. Only these feed the cached install, so editing code keeps it.
const INSTALL_FILES = ["pyproject.toml", "uv.lock", ".python-version"];

const UV_ENV = {
	// The venv must live at the same absolute path in every step: its scripts' shebangs point into it.
	UV_PROJECT_ENVIRONMENT: "/workspace/venv",
	// Use the image's Python, so the venv never points at an interpreter outside the saved files.
	UV_PYTHON_DOWNLOADS: "never",
	UV_LINK_MODE: "copy",
	UV_LOCKED: "1",
	NO_COLOR: "1",
};

export default async function pipeline(ci: Ci) {
	// One download: the code in repo/, and a copy of the install files in deps/.
	const download = await ci.step.runner(
		"download code",
		{ retries: { limit: 3, delay: "5 seconds" }, timeout: "10 minutes" },
		{
			image: "workflows/node",
			command: `cd /workspace && ${cloneCommand(ci.repo, ci.sha)} && mkdir deps && cd repo && cp ${INSTALL_FILES.join(" ")} /workspace/deps/`,
			outputs: { repo: "repo", deps: "deps" },
			globalOutbound: await ci.env.REPO.outbound(),
		},
	);
	const repo = download.outputs.repo!;

	// Third-party dependencies only; reused until pyproject.toml, uv.lock or .python-version change.
	const install = await ci.check("install", {
		image: IMAGE,
		instanceSize: SIZE,
		cwd: "deps",
		inputs: [download.outputs.deps],
		env: UV_ENV,
		command: "uv sync --no-install-project",
		outputs: { venv: "venv" },
		retries: 2,
		cache: true,
	});
	if (!install.passed) {
		for (const name of ["lint", "test", "build"]) await ci.skip(name, "Skipped because cf/install failed.");
		await ci.skip("image", "Skipped because cf/install failed.");
		return;
	}

	// Each step adds the project itself (an editable install) on top of the restored venv.
	const common: Partial<CheckOptions> = {
		image: IMAGE,
		instanceSize: SIZE,
		inputs: [repo, install.outputs.venv],
		env: UV_ENV,
	};

	await Promise.all([
		ci.check("lint", {
			...common,
			// Deterministic given the code and the venv, so a re-run of the same commit reuses it.
			cache: true,
			command: "uv sync && uv run ruff check . && uv run ruff format --check . && uv run mypy",
		}),
		ci.check("test", {
			...common,
			timeoutMinutes: 15,
			// Services listen on the same ports as compose and GHA, so the project's default URLs work.
			command:
				"start-services && uv sync && uv run alembic upgrade head && uv run alembic check && " +
				"uv run pytest --cov --cov-report=term --cov-report=xml --junitxml=junit.xml",
			outputs: { coverage: "repo/coverage.xml", junit: "repo/junit.xml" },
		}),
		ci.check("build", {
			image: IMAGE,
			instanceSize: SIZE,
			inputs: [repo],
			env: UV_ENV,
			command: "uv build",
			outputs: { dist: "repo/dist" },
		}),
		ci.skip(
			"image",
			"Runners have no Docker daemon (no docker/dockerd/podman binary, no /var/run/docker.sock), so `docker build` cannot run. GitHub Actions builds the image in its build job.",
		),
	]);
}
