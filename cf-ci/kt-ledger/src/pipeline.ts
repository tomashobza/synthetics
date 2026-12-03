// kt-ledger CI: the same four jobs as .github/workflows/ci.yml in the project repo.
// After you change it, run `npx wrangler deploy`.
import type { CheckOptions, Ci } from "./index";

// Eclipse Temurin 21, the same JDK the GitHub Actions jobs get from actions/setup-java.
const JDK_URL =
	"https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz";
const JDK_SHA256 = "bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e";

// Paths are relative to /workspace. The JDK and the Gradle user home (wrapper distribution and
// dependency cache) are built once by gradle-deps and restored into every check.
const JAVA = 'export JAVA_HOME=/workspace/jdk PATH="/workspace/jdk/bin:$PATH"';
const GRADLE_ENV = {
	GRADLE_USER_HOME: "/workspace/.gradle-home",
	// Single-use builds: a daemon would outlive the step for nothing.
	GRADLE_OPTS: "-Dorg.gradle.daemon=false",
};

// Files that decide which dependencies Gradle downloads. Only these go into gradle-deps, so its
// cached result is reused until a build script, the version catalog, or a lockfile changes.
const GRADLE_FILES = [
	"gradlew",
	"gradle",
	"settings.gradle.kts",
	"settings-gradle.lockfile",
	"build.gradle.kts",
	"gradle.properties",
	"build-logic/settings.gradle.kts",
	"build-logic/settings-gradle.lockfile",
	"build-logic/build.gradle.kts",
	"build-logic/gradle.lockfile",
	"build-logic/src",
	"ledger-*/build.gradle.kts",
	"ledger-*/gradle.lockfile",
];

// The runner has no Docker daemon, but it runs as root without seccomp, so dockerd from Debian
// starts inside the step. Testcontainers and `docker build` then use /var/run/docker.sock as usual.
const startDocker = (extra = "") => [
	"apt-get update -qq",
	`apt-get install -y -qq --no-install-recommends docker.io docker-cli ${extra} > /dev/null`,
	"(dockerd > /tmp/dockerd.log 2>&1 &)",
	"for i in $(seq 60); do docker info > /dev/null 2>&1 && break; sleep 1; done",
	"docker info > /dev/null || { tail -20 /tmp/dockerd.log; exit 1; }",
].join(" && ");

const SIZE: Partial<CheckOptions> = { instanceSize: "standard-4" };

export default async function pipeline(ci: Ci) {
	const source = await ci.source();

	const files = await ci.check("gradle-files", {
		...source,
		command: `mkdir -p /workspace/gradle-inputs && cp -R --parents ${GRADLE_FILES.join(" ")} /workspace/gradle-inputs/`,
		outputs: { files: "gradle-inputs" },
	});
	if (!files.passed) return skipAll(ci, "cf/gradle-files failed");

	// The equivalent of setup-gradle's cache: JDK, Gradle distribution, plugins and every
	// dependency, keyed by the build files above.
	const deps = await ci.check("gradle-deps", {
		...SIZE,
		inputs: [files.outputs.files],
		cwd: "gradle-inputs",
		env: GRADLE_ENV,
		timeoutMinutes: 15,
		retries: 1,
		cache: true,
		command: [
			`curl -fsSL -o /tmp/jdk.tgz '${JDK_URL}'`,
			`echo '${JDK_SHA256}  /tmp/jdk.tgz' | sha256sum -c -`,
			"mkdir -p /workspace/jdk && tar -xzf /tmp/jdk.tgz -C /workspace/jdk --strip-components=1",
			JAVA,
			"./gradlew --version",
			"./gradlew -q --no-configuration-cache :ledger-domain:dependencies :ledger-persistence:dependencies :ledger-api:dependencies > /dev/null",
			// note: these folders are per-build state, not something to restore into later builds
			"rm -rf /workspace/.gradle-home/daemon /workspace/.gradle-home/.tmp /workspace/.gradle-home/caches/*/kotlin-dsl /workspace/.gradle-home/caches/build-cache-1",
		].join(" && "),
		outputs: { jdk: "jdk", gradle: ".gradle-home" },
	});
	if (!deps.passed) return skipAll(ci, "cf/gradle-deps failed");

	const toolchain = { inputs: [...source.inputs, deps.outputs.jdk, deps.outputs.gradle], env: GRADLE_ENV, ...SIZE };
	const gradle = (tasks: string) => `${JAVA} && ./gradlew ${tasks}`;

	await Promise.all([
		ci.check("static-checks", {
			...toolchain,
			// Deterministic for a given commit and dependency set, so a rerun may reuse it.
			cache: true,
			command: gradle("detekt ktlintCheck classes testClasses integrationTestClasses"),
		}),
		ci.check("unit-tests", {
			...toolchain,
			cache: true,
			command: gradle("test :ledger-domain:jacocoTestCoverageVerification"),
		}),
		ci.check("integration-tests", {
			...toolchain,
			timeoutMinutes: 20,
			command: `${startDocker()} && ${gradle("integrationTest jacocoTestReport")}`,
		}),
		ci.check("build", {
			...toolchain,
			timeoutMinutes: 15,
			// docker-buildx makes `docker build` use BuildKit, as docker/build-push-action does.
			command: `${gradle(":ledger-api:bootJar")} && ${startDocker("docker-buildx")} && docker build -t kt-ledger:ci .`,
			outputs: { jar: "repo/ledger-api/build/libs/kt-ledger.jar" },
		}),
	]);
}

async function skipAll(ci: Ci, why: string) {
	for (const name of ["static-checks", "unit-tests", "integration-tests", "build"]) {
		await ci.skip(name, `Skipped because ${why}.`);
	}
}
