// CI for tomashobza/synth-kt-ledger on plain step.runner(). Mirrors the project's .github/workflows/ci.yml.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";

const SIZE = "standard-4"; // 4 vCPU, like ubuntu-latest
// Temurin 21, the JDK the GitHub Actions jobs get from actions/setup-java.
const JDK_URL =
	"https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz";
const JDK_SHA256 = "bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e";
// note: a Gradle daemon would outlive the step for nothing
const ENV = { CI: "true", GRADLE_USER_HOME: "/workspace/.gradle-home", GRADLE_OPTS: "-Dorg.gradle.daemon=false" };
const JAVA = 'export JAVA_HOME=/workspace/jdk PATH="/workspace/jdk/bin:$PATH"';

// Everything that decides what Gradle downloads, copied to deps/ so gradle-deps' cache key only changes with them.
const GRADLE_FILES = [
	"gradlew gradle settings.gradle.kts settings-gradle.lockfile build.gradle.kts gradle.properties",
	"build-logic/settings.gradle.kts build-logic/settings-gradle.lockfile build-logic/build.gradle.kts build-logic/gradle.lockfile build-logic/src",
	"ledger-*/build.gradle.kts ledger-*/gradle.lockfile",
].join(" ");

// note: runners have no Docker daemon, but they run as root without seccomp, so Debian's dockerd starts in the step
const startDocker = (extra = "") =>
	[
		"apt-get update -qq",
		`apt-get install -y -qq --no-install-recommends docker.io docker-cli ${extra} > /dev/null`,
		"(dockerd > /tmp/dockerd.log 2>&1 &)",
		"for i in $(seq 60); do docker info > /dev/null 2>&1 && break; sleep 1; done",
		"docker info > /dev/null || { tail -20 /tmp/dockerd.log; exit 1; }",
	].join(" && ");

const minutes = (n: number): WorkflowStepConfig => ({ retries: { limit: 0, delay: "1 second" }, timeout: `${n} minutes` });

type Result = { name: string; exitCode: number; cached: boolean; log: string };

export class CI extends WorkflowEntrypoint<Env, { sha: string }> {
	async run(event: WorkflowEvent<{ sha: string }>, step: WorkflowStep) {
		const { sha } = event.payload;
		const results: Result[] = [];

		const run = async (name: string, options: RunnerOptions, config = minutes(15)) => {
			// note: cached steps must not allow failure, or a flaky failure would be cached too
			const r = await step
				.runner(name, config, { image: "workflows/node", instanceSize: SIZE, env: ENV, allowFailure: !options.cache, ...options })
				.catch((error) => ({ exitCode: -1, cached: false, outputs: {} as Record<string, RunnerOutput | null>, logs: { data: String(error), truncated: false } }));
			const log = "data" in r.logs ? r.logs.data : r.logs.stdout.data + r.logs.stderr.data;
			results.push({ name, exitCode: r.exitCode, cached: !!r.cached, log: log.slice(-3000) });
			if (r.exitCode !== 0) throw new Error(`${name} failed`);
			return r.outputs;
		};

		try {
			const src = await run("checkout", {
				instanceSize: "standard-2",
				command: [
					`git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${this.env.GITHUB_REPO} ${sha}`,
					"git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git",
					`mkdir deps && cd repo && cp -R --parents ${GRADLE_FILES} ../deps/`,
				].join(" && "),
				outputs: { repo: "repo", deps: "deps" },
				globalOutbound: await this.env.REPO.outbound(),
			});

			// The counterpart of setup-java + setup-gradle's cache: JDK, Gradle distribution, plugins and dependencies.
			const deps = await run(
				"gradle-deps",
				{
					inputs: [src.deps],
					cache: true,
					command: [
						`curl -fsSL -o /tmp/jdk.tgz '${JDK_URL}'`,
						`echo '${JDK_SHA256}  /tmp/jdk.tgz' | sha256sum -c -`,
						"mkdir -p /workspace/jdk && tar -xzf /tmp/jdk.tgz -C /workspace/jdk --strip-components=1",
						`cd deps && ${JAVA} && ./gradlew --version`,
						"./gradlew -q --no-configuration-cache :ledger-domain:dependencies :ledger-persistence:dependencies :ledger-api:dependencies > /dev/null",
						// note: per-build state, not worth restoring into later builds
						"rm -rf /workspace/.gradle-home/daemon /workspace/.gradle-home/.tmp /workspace/.gradle-home/caches/*/kotlin-dsl /workspace/.gradle-home/caches/build-cache-1",
					].join(" && "),
					outputs: { jdk: "jdk", gradle: ".gradle-home" },
				},
				{ ...minutes(20), retries: { limit: 1, delay: "10 seconds" } },
			);
			const inputs = [src.repo, deps.jdk, deps.gradle];
			const gradle = (tasks: string) => `cd repo && ${JAVA} && ./gradlew ${tasks}`;

			await Promise.allSettled([
				run("static-checks", { inputs, cache: true, command: gradle("detekt ktlintCheck classes testClasses integrationTestClasses") }),
				run("unit-tests", { inputs, cache: true, command: gradle("test :ledger-domain:jacocoTestCoverageVerification") }),
				run("integration-tests", { inputs, command: `${startDocker()} && ${gradle("integrationTest jacocoTestReport")}` }, minutes(25)),
				// docker-buildx makes `docker build` use BuildKit, as docker/build-push-action does
				run("build", {
					inputs,
					command: `${gradle(":ledger-api:bootJar")} && cd .. && ${startDocker("docker-buildx")} && docker build -t kt-ledger:ci repo`,
					outputs: { jar: "repo/ledger-api/build/libs/kt-ledger.jar" },
				}, minutes(20)),
			]);
		} catch {
			// a failed checkout or gradle-deps: report what ran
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
