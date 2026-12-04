// CI for tomashobza/synth-rust-logq on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

// note: step.runner() without a config gets the Workflows default of 5 retries with backoff, so a failing check retries for minutes
const CONFIG = { retries: { limit: 0, delay: "1 second" }, timeout: "20 minutes" } as const;

const IMAGE = "workflows/node";
const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
// note: bump to start the toolchain and dependency caches cold
const CACHE = { key: "rust-ci-2" };
const CHEF = "0.1.78";
const DENY = "0.22.3";
const TARGETS = ["x86_64-unknown-linux-gnu", "x86_64-unknown-linux-musl", "aarch64-unknown-linux-gnu"];
const ENV = { RUSTUP_HOME: "/workspace/rustup", CARGO_HOME: "/workspace/cargo", CARGO_INCREMENTAL: "0", CI: "true" };
// ring compiles C, so the cross targets need a target C compiler and linker (same packages as GHA)
const APT: Record<string, string> = {
	"x86_64-unknown-linux-musl": "musl-tools",
	"aarch64-unknown-linux-gnu": "gcc-aarch64-linux-gnu libc6-dev-arm64-cross",
};
const CROSS = {
	CC_x86_64_unknown_linux_musl: "musl-gcc",
	CC_aarch64_unknown_linux_gnu: "aarch64-linux-gnu-gcc",
	CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER: "aarch64-linux-gnu-gcc",
};

type Result = { name: string; exitCode: number; cached: boolean; log: string };

export class CI extends WorkflowEntrypoint<Env, { sha: string }> {
	async run(event: WorkflowEvent<{ sha: string }>, step: WorkflowStep) {
		const { sha } = event.payload;
		const results: Result[] = [];

		const run = async (name: string, options: RunnerOptions) => {
			// note: cached steps must not allow failure, or a flaky failure would be cached too
			const r = await step
				.runner(name, CONFIG, { image: IMAGE, instanceSize: SIZE, env: ENV, allowFailure: !options.cache, ...options,
					// note: the runner does not take PATH from `env`, so every command sets it
					command: `set -e; export PATH=/workspace/cargo/bin:$PATH; ${options.command}` })
				.catch((error) => ({ exitCode: -1, cached: false, outputs: {} as Record<string, RunnerOutput | null>, logs: { data: String(error), truncated: false } }));
			const log = "data" in r.logs ? r.logs.data : r.logs.stdout.data + r.logs.stderr.data;
			results.push({ name, exitCode: r.exitCode, cached: !!r.cached, log: log.slice(-3000) });
			if (r.exitCode !== 0) throw new Error(`${name} failed`);
			return r.outputs;
		};

		try {
			// One container: fetch the commit and pull out rust-toolchain.toml, the toolchain step's only input.
			const src = await run("checkout", {
				command: [
					`git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${this.env.GITHUB_REPO} ${sha}`,
					"git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git",
					"mkdir -p deps && cp repo/rust-toolchain.toml deps/",
				].join(" && "),
				outputs: { repo: "repo", deps: "deps" },
				globalOutbound: await this.env.REPO.outbound(),
			});

			const tc = await run("toolchain", {
				inputs: [src.deps],
				cache: CACHE,
				command: [
					"curl -sSf https://sh.rustup.rs | sh -s -- -y -q --no-modify-path --profile minimal --default-toolchain none",
					`cd deps && rustup toolchain install && rustup target add ${TARGETS.join(" ")}`,
					'rustup default "$(rustup show active-toolchain | cut -d" " -f1)"',
					`curl -sSfL https://github.com/LukeMathWalker/cargo-chef/releases/download/v${CHEF}/cargo-chef-x86_64-unknown-linux-musl.tar.xz | tar -xJ --strip-components=1 -C /workspace/cargo/bin cargo-chef-x86_64-unknown-linux-musl/cargo-chef`,
					`curl -sSfL https://github.com/EmbarkStudios/cargo-deny/releases/download/${DENY}/cargo-deny-${DENY}-x86_64-unknown-linux-musl.tar.gz | tar -xz --strip-components=1 -C /workspace/cargo/bin cargo-deny-${DENY}-x86_64-unknown-linux-musl/cargo-deny`,
					"rustc -V && cargo chef --version && cargo deny --version",
				].join(" && "),
				outputs: { rustup: "rustup", cargo: "cargo" },
			});
			const rust = [tc.rustup, tc.cargo];
			const inputs = [src.repo, ...rust];

			// note: kept as its own step because cargo-chef comes from the toolchain step, not the checkout image;
			// its recipe only changes with the manifests and Cargo.lock, which keys every deps-* step
			const { recipe } = await run("recipe", {
				inputs,
				cache: CACHE,
				command: "cd repo && cargo chef prepare --recipe-path recipe.json",
				outputs: { recipe: "repo/recipe.json" },
			});

			const lane = async (name: string, cook: string, command: string, extra: Partial<RunnerOptions> = {}) => {
				const deps = await run(`deps-${name}`, {
					...extra,
					inputs: [...rust, recipe],
					cache: CACHE,
					command: `cd repo && ${cook}`,
					outputs: { target: "repo/target", registry: "cargo/registry" },
				});
				return run(name, { ...extra, inputs: [...inputs, deps.target, deps.registry], command: `cd repo && ${command}` });
			};
			const apt = (target: string) =>
				APT[target] ? `apt-get update -qq && apt-get install -y -qq --no-install-recommends ${APT[target]} > /dev/null && ` : "";

			await Promise.allSettled([
				run("fmt", { inputs, command: "cd repo && cargo fmt --all -- --check" }),
				run("deny", { inputs, command: "cd repo && cargo deny check advisories bans licenses sources" }),
				lane(
					"clippy",
					"cargo chef cook --clippy --workspace --all-targets --locked",
					"cargo clippy --workspace --all-targets --locked -- -D warnings",
				),
				lane(
					"test",
					"cargo chef cook --workspace --all-targets --locked",
					"cargo test --workspace --locked --no-run && cargo test --workspace --lib --bins --locked && " +
						"cargo test --workspace --test '*' --locked && cargo test --workspace --doc --locked",
				),
				lane(
					"docs-benches",
					"cargo chef cook --check --workspace --locked && cargo chef cook --profile bench --benches --workspace --locked",
					"RUSTDOCFLAGS='-D warnings' cargo doc --workspace --no-deps --locked && cargo bench --workspace --no-run --locked",
				),
				...TARGETS.map((t) =>
					lane(
						`build-${t}`,
						`${apt(t)}cargo chef cook --release --locked --target ${t} -p logq-cli -p logq-server`,
						`${apt(t)}cargo build --release --locked --target ${t} -p logq-cli -p logq-server && ` +
							`mkdir -p dist && cp target/${t}/release/logq target/${t}/release/logq-server dist/ && ls -l dist`,
						{ env: { ...ENV, ...CROSS }, outputs: { binaries: "repo/dist" } },
					),
				),
			]);
		} catch {
			// a failed checkout, toolchain or recipe: report what ran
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
