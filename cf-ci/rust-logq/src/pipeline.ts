// CI for tomashobza/synth-rust-logq, a Rust workspace. Mirrors .github/workflows/ci.yml:
// fmt, clippy, test, docs + bench compile, cargo-deny, and a 3-target release build.
//
// Shape:
//   download code ─┐
//   toolchain ─────┴─ recipe ─┬─ deps-<check> (cached) ─ <check>   for clippy, test, docs-benches, build-*
//                             ├─ fmt
//                             └─ deny
//
// The toolchain (rustup + pinned Rust + cargo-chef + cargo-deny) is one cached step keyed by
// rust-toolchain.toml. Dependencies are compiled per check with cargo-chef from a recipe that
// only depends on the manifests and Cargo.lock, so the deps-* steps are cached until those
// change; this is what Swatinem/rust-cache does on GitHub Actions.
import { PipelineError, type CheckOptions, type CheckResult, type Ci } from "./index";

const SIZE = "standard-4" as const;
// Bump to start the toolchain and dependency caches cold.
const CACHE = { key: "rust-ci-2" };
const CHEF = "0.1.78";
const DENY = "0.22.3";
const TARGETS = ["x86_64-unknown-linux-gnu", "x86_64-unknown-linux-musl", "aarch64-unknown-linux-gnu"];
// ring builds C, so cross targets need a C toolchain for the target (same apt packages as GHA).
const APT: Record<string, string> = {
	"x86_64-unknown-linux-musl": "musl-tools",
	"aarch64-unknown-linux-gnu": "gcc-aarch64-linux-gnu libc6-dev-arm64-cross",
};
const CROSS_ENV = {
	CC_x86_64_unknown_linux_musl: "musl-gcc",
	CC_aarch64_unknown_linux_gnu: "aarch64-linux-gnu-gcc",
	CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER: "aarch64-linux-gnu-gcc",
};
const RUST_ENV = {
	RUSTUP_HOME: "/workspace/rustup",
	CARGO_HOME: "/workspace/cargo",
	CARGO_INCREMENTAL: "0",
};

// note: the runner does not take PATH from `env` reliably, so every command sets it
const sh = (command: string) => `set -e; export PATH=/workspace/cargo/bin:$PATH; ${command}`;
const apt = (packages?: string) =>
	packages ? `apt-get update -qq && apt-get install -y -qq --no-install-recommends ${packages} > /dev/null && ` : "";

export default async function pipeline(ci: Ci) {
	const toolchainFile = await ci.readFile("rust-toolchain.toml");
	const channel = /channel\s*=\s*"([^"]+)"/.exec(toolchainFile ?? "")?.[1];
	if (!channel) throw new PipelineError("rust-toolchain.toml with a `channel` is required.");

	const [source, toolchain] = await Promise.all([
		ci.source(),
		ci.check("toolchain", {
			cwd: ".",
			instanceSize: SIZE,
			env: RUST_ENV,
			cache: CACHE,
			command: sh(
				[
					"curl -sSf https://sh.rustup.rs | sh -s -- -y -q --no-modify-path --profile minimal --default-toolchain none",
					`rustup toolchain install ${channel} --profile minimal -c rustfmt,clippy -t ${TARGETS.join(",")}`,
					`rustup default ${channel}`,
					`curl -sSfL https://github.com/LukeMathWalker/cargo-chef/releases/download/v${CHEF}/cargo-chef-x86_64-unknown-linux-musl.tar.xz | tar -xJ --strip-components=1 -C /workspace/cargo/bin cargo-chef-x86_64-unknown-linux-musl/cargo-chef`,
					`curl -sSfL https://github.com/EmbarkStudios/cargo-deny/releases/download/${DENY}/cargo-deny-${DENY}-x86_64-unknown-linux-musl.tar.gz | tar -xz --strip-components=1 -C /workspace/cargo/bin cargo-deny-${DENY}-x86_64-unknown-linux-musl/cargo-deny`,
					"rustc -V && cargo chef --version && cargo deny --version",
				].join(" && "),
			),
			outputs: { rustup: "rustup", cargo: "cargo" },
		}),
	]);
	if (!toolchain.passed) throw new PipelineError("Installing the Rust toolchain failed. See `cf/toolchain`.");
	const rust = [toolchain.outputs.rustup, toolchain.outputs.cargo];
	const base: Partial<CheckOptions> = { instanceSize: SIZE, env: RUST_ENV, inputs: [...source.inputs, ...rust] };

	const recipe = await ci.check("recipe", {
		...base,
		command: sh("cargo chef prepare --recipe-path recipe.json"),
		outputs: { recipe: "repo/recipe.json" },
		cache: CACHE,
	});
	if (!recipe.passed) throw new PipelineError("`cargo chef prepare` failed. See `cf/recipe`.");

	// Compiles only the dependencies, in an empty repo/ that holds just the recipe, so the
	// result is reused until a manifest or Cargo.lock changes.
	const deps = (name: string, cook: string, extra: Partial<CheckOptions> = {}) =>
		ci.check(`deps-${name}`, {
			...base,
			...extra,
			env: { ...RUST_ENV, ...extra.env },
			inputs: [...rust, recipe.outputs.recipe],
			timeoutMinutes: 30,
			cache: CACHE,
			command: sh(cook),
			outputs: { target: "repo/target", registry: "cargo/registry" },
		});

	// A check that runs on top of its cooked dependencies.
	const withDeps = async (
		name: string,
		cook: string,
		command: string,
		extra: Partial<CheckOptions> = {},
	): Promise<CheckResult | null> => {
		const cooked = await deps(name, cook, extra);
		if (!cooked.passed) {
			await ci.skip(name, `Skipped because cf/deps-${name} failed.`);
			return null;
		}
		return ci.check(name, {
			...base,
			...extra,
			env: { ...RUST_ENV, ...extra.env },
			inputs: [...source.inputs, ...rust, cooked.outputs.target, cooked.outputs.registry],
			timeoutMinutes: 30,
			command: sh(command),
		});
	};

	await Promise.all([
		ci.check("fmt", { ...base, command: sh("cargo fmt --all -- --check") }),
		ci.check("deny", { ...base, command: sh("cargo deny check advisories bans licenses sources") }),
		withDeps(
			"clippy",
			"cargo chef cook --clippy --workspace --all-targets --locked",
			"cargo clippy --workspace --all-targets --locked -- -D warnings",
		),
		withDeps(
			"test",
			"cargo chef cook --workspace --all-targets --locked",
			[
				"cargo test --workspace --locked --no-run",
				"cargo test --workspace --lib --bins --locked",
				"cargo test --workspace --test '*' --locked",
				"cargo test --workspace --doc --locked",
			].join(" && "),
		),
		withDeps(
			"docs-benches",
			"cargo chef cook --check --workspace --locked && cargo chef cook --profile bench --benches --workspace --locked",
			"RUSTDOCFLAGS='-D warnings' cargo doc --workspace --no-deps --locked && cargo bench --workspace --no-run --locked",
		),
		...TARGETS.map((target) =>
			withDeps(
				`build-${target}`,
				`${apt(APT[target])}cargo chef cook --release --locked --target ${target} -p logq-cli -p logq-server`,
				`${apt(APT[target])}cargo build --release --locked --target ${target} -p logq-cli -p logq-server && ` +
					`mkdir -p dist && cp target/${target}/release/logq target/${target}/release/logq-server dist/ && ls -l dist`,
				{ env: CROSS_ENV, outputs: { binaries: "repo/dist" } },
			),
		),
	]);
}
