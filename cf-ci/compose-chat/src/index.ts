// Wiring for your pipeline: finds the commit, reports GitHub checks, writes the
// summary and the pull request comment. You do not need to edit this file.
// Edit src/pipeline.ts instead.
import {
	WorkerEntrypoint,
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
	type WorkflowStepConfig,
} from "cloudflare:workers";
import {
	Commit,
	cloneCommand,
	commentOnPullRequest,
	pullRequestHead,
	readFiles,
	repositoryStatus,
	resolveRef,
	writeCheck,
} from "./github";
import pipeline from "./pipeline";

export type Params = { sha?: string; mr?: number; ref?: string };
export type PackageManager = "npm" | "pnpm" | "yarn";

export interface CheckOptions {
	/** Shell command. Runs with /bin/sh in `cwd`. */
	command: string;
	/** Files from earlier steps to restore first, such as `workspace.inputs`. */
	inputs?: (RunnerOutput | null | undefined)[];
	/** Paths to save for later steps, relative to /workspace, as { name: path }. */
	outputs?: Record<string, string>;
	/** Folder to run in, relative to /workspace. Defaults to "repo", your code. */
	cwd?: string;
	/** Environment variables. They are not secret: values can appear in logs. */
	env?: Record<string, string>;
	/** Machine size. Defaults to "standard-2" (1 vCPU). "standard-4" has 4 vCPUs. */
	instanceSize?: RunnerSize;
	/** Stop the command after this many minutes. Defaults to 10. */
	timeoutMinutes?: number;
	/** How many times to retry if the command fails. Defaults to 0. */
	retries?: number;
	/** The container image. Defaults to "workflows/node": Node.js 24, npm, pnpm, yarn, Bun, git, curl, and jq. */
	image?: RunnerImage;
	/**
	 * Reuse the result of an earlier run when nothing this step depends on changed: the command, env, image,
	 * outputs, and the files in `inputs`. Add `{ key: "..." }` for anything else it depends on, such as a tool
	 * version it downloads. Off by default for checks: a step that fails without retries is still cached, so a
	 * flaky failure would be shown again on every run until its inputs change. Results last 7 days.
	 */
	cache?: boolean | { key?: string };
	/**
	 * Credentials to add to the step's HTTPS requests. The value comes from a Worker secret and never enters
	 * the container. Each one is added only for its exact `host`. See the examples in src/pipeline.ts.
	 */
	credentials?: Credential[];
	/** With credentials: refuse every host that is not in `credentials`, instead of letting it through without credentials. */
	strict?: boolean;
}

export interface Credential {
	/** Exact host name, such as "registry.npmjs.org". No wildcards. */
	host: string;
	/** Name of the Worker secret that holds the value. Set it with `npm run setup` or `npx wrangler secret put <NAME>`. */
	secret: string;
	/** Header to set. Defaults to "authorization". */
	header?: string;
	/** Text before the value, such as "Bearer" or "token". Defaults to none. */
	scheme?: string;
	/** Allowed methods, such as ["GET", "HEAD"] for a read-only step. Other methods get 405. Defaults to all. */
	methods?: string[];
}

export interface CredentialsProps {
	credentials: Credential[];
	strict: boolean;
}

export interface CheckResult {
	name: string;
	passed: boolean;
	exitCode: number | null;
	seconds: number;
	/** True when the result came from the cache and no container ran. */
	cached: boolean;
	outputs: Record<string, RunnerOutput | null>;
}

/** The code and installed dependencies, to pass to later steps. */
export interface Workspace {
	inputs: RunnerOutput[];
	cwd: string;
}

export interface NodeProject {
	/** Folder that holds package.json, relative to the repository root. */
	dir: string;
	packageManager: PackageManager;
	lockfile: string | null;
	scripts: Record<string, string>;
	/** The install command, such as `npm ci`. */
	install: string;
	/** Why ci.install() does not cache this project by default, or "" if it does. */
	noCache: string;
	/** The `packageManager` field from package.json, such as "pnpm@9.15.0", or null. */
	packageManagerField: string | null;
	/** The command that runs a package.json script, such as `npm run test`. */
	run(script: string): string;
	/** The scripts from `names` that exist in package.json, in order. */
	scriptsToRun(names: string[]): string[];
}

export interface Ci {
	repo: string;
	sha: string;
	mr?: number;
	/** The Workflow step, for step.do(), step.sleep(), or step.runner(). */
	step: WorkflowStep;
	env: Env;
	/** Reads a file at the commit being tested. Returns null if it does not exist. */
	readFile(path: string): Promise<string | null>;
	/** Reads package.json and the lockfile, and picks npm, pnpm, or yarn. */
	node(options?: { dir?: string }): Promise<NodeProject>;
	/** Downloads your code and installs dependencies once, cached by your lockfile. Reported as ci/install. */
	install(project: NodeProject, options?: Partial<CheckOptions>): Promise<Workspace>;
	/** Downloads your code without installing anything. */
	source(): Promise<Workspace>;
	/** Runs a command and reports it as the GitHub check ci/<name>. */
	check(name: string, options: CheckOptions): Promise<CheckResult>;
	/** Reports a step that did not run, such as one that needs a failed build. */
	skip(name: string, reason: string): Promise<void>;
	/** Adds a line to the summary check. */
	note(text: string): void;
}

/** Throw this to stop the run with a message that customers see in the summary. */
export class PipelineError extends Error {}

/**
 * Receives every HTTP(S) request of a step that has `credentials`, adds the credential for exact HTTPS host
 * matches, and forwards the request. The value is read here, from a Worker secret, so the container never
 * has it. Configured per step through props by Run.check().
 */
export class Credentials extends WorkerEntrypoint<Env, CredentialsProps> {
	async fetch(request: Request): Promise<Response> {
		// Parse the URL: request.url can keep segments such as "/../" that servers remove.
		const url = new URL(request.url);
		const { credentials, strict } = this.ctx.props;
		const rule = credentials.find((item) => item.host === url.host);
		if (rule) {
			if (url.protocol !== "https:") return refuse(`credentials for ${url.host} are sent only over https`);
			if (rule.methods && !rule.methods.includes(request.method)) {
				return refuse(`${request.method} to ${url.host} is not allowed in this step`, 405);
			}
			const value = (this.env as unknown as Record<string, unknown>)[rule.secret];
			if (typeof value !== "string" || value === "") return refuse(`the secret ${rule.secret} is not set`, 500);
			const authed = new Request(request);
			authed.headers.set(rule.header ?? "authorization", rule.scheme ? `${rule.scheme} ${value}` : value);
			// manual: a redirect goes back to the command, and its next request comes through here again,
			// so the credential is never sent to the redirect's host.
			return fetch(authed, { redirect: "manual" });
		}
		if (strict) return refuse(`${url.protocol}//${url.host} is not in this step's credentials (strict: true)`);
		return fetch(request, { redirect: "manual" });
	}
}

function refuse(why: string, status = 403) {
	return new Response(`Blocked by the CI credentials proxy: ${why}\n`, { status });
}

// Returns a problem with a step's credentials, or "".
function credentialProblem(credentials: Credential[], env: Env) {
	for (const item of credentials) {
		const host = String(item.host ?? "");
		if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?$/.test(host)) {
			return `\`${host}\` is not a host name. Use the exact lowercase host, such as "registry.npmjs.org", without https:// or a path.`;
		}
		const bare = host.replace(/:\d+$/, "");
		if (ECHO_HOSTS.some((echo) => bare === echo || bare.endsWith(`.${echo}`))) {
			return `${host} sends request headers back in its responses, so a credential sent there would appear in the logs. Credentials cannot be sent to it.`;
		}
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(item.secret ?? ""))) {
			return `\`${item.secret}\` is not a secret name. Use letters, numbers, and "_", such as NPM_TOKEN.`;
		}
		if (["GITHUB_REPO", "ACCOUNT_ID"].includes(item.secret)) {
			return `${item.secret} is used by the pipeline itself. Store the credential in its own secret.`;
		}
		const value = (env as unknown as Record<string, unknown>)[item.secret];
		if (typeof value !== "string" || value === "") {
			return `The secret ${item.secret} is not set. Run \`npm run setup\`, or \`npx wrangler secret put ${item.secret}\`.`;
		}
		if (item.header !== undefined && !/^[A-Za-z0-9-]+$/.test(item.header)) return `\`${item.header}\` is not a header name.`;
		if (["host", "cookie", "content-length", "transfer-encoding"].includes((item.header ?? "").toLowerCase())) {
			return `Credentials cannot be sent in the ${item.header} header.`;
		}
	}
	return "";
}

const PREFIX = "cf/";
const SUMMARY = "cf/summary";
const NO_RETRIES = { limit: 0, delay: "1 second" } as const;
const DEFAULT_SIZE: RunnerSize = "standard-2";
const DEFAULT_IMAGE: RunnerImage = "workflows/node";
// Bump to start every project's install cache cold.
const CACHE_VERSION = "ci-starter-1";
// Files the install reads. Only these go into deps/, so editing anything else keeps the cache.
const INSTALL_FILES = [".npmrc", ".yarnrc", ".yarnrc.yml", "pnpm-workspace.yaml", ".pnpmfile.cjs"];
const INSTALL_DIRS = ["patches", ".yarn/releases", ".yarn/plugins", ".yarn/patches"];
// Install scripts that work with only the package files present.
const SAFE_LIFECYCLE = /^(npx )?(husky( install)?|patch-package)( .*)?$/;
// Install errors that are worth a retry. Anything else fails at once.
const NETWORK_ERROR =
	/ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|EAI_AGAIN|ECONNREFUSED|EPIPE|ENETUNREACH|socket hang up|network (error|connectivity|timeout)|fetch failed|ERR_SOCKET|ERR_PNPM_(META_FETCH_FAIL|FETCH_\d+|TARBALL_|BAD_TARBALL)|\b(429|50[0234])\b.*(Too Many|Server Error|Bad Gateway|Unavailable|Timeout)|Too Many Requests|Service Unavailable|Bad Gateway|Gateway Time-?out|unexpected end of file|EINTEGRITY.*(tarball|corrupt)|corepack.*(fetch|download)/i;
// Services that send request headers back in the response. A credential sent there would end up in the logs.
const ECHO_HOSTS = [
	"httpbin.org",
	"httpbingo.org",
	"postman-echo.com",
	"echo.hoppscotch.io",
	"webhook.site",
	"requestbin.com",
	"requestcatcher.com",
	"pipedream.net",
	"beeceptor.com",
	"mockbin.org",
	"mockbin.io",
	"reqbin.com",
	"httpdump.app",
	"ptsv2.com",
	"ptsv3.com",
	"requestinspector.com",
	"hookbin.com",
	"ngrok.io",
	"ngrok-free.app",
];
const NODE_ENV = {
	CI: "true",
	NO_COLOR: "1",
	DEBIAN_FRONTEND: "noninteractive",
	NPM_CONFIG_UPDATE_NOTIFIER: "false",
	NPM_CONFIG_FUND: "false",
	COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
	COREPACK_HOME: "/workspace/.corepack",
};
const NPM_PLACEHOLDER_TEST = /no test specified/;
const LOCKFILES: Record<string, PackageManager | "unsupported"> = {
	"pnpm-lock.yaml": "pnpm",
	"yarn.lock": "yarn",
	"package-lock.json": "npm",
	"npm-shrinkwrap.json": "npm",
	"bun.lock": "unsupported",
	"bun.lockb": "unsupported",
	"deno.lock": "unsupported",
};

type Row = {
	name: string;
	result: "passed" | "failed" | "skipped" | "timed out" | "error";
	seconds: number | null;
	detail: string;
	tail: string;
	cached?: boolean;
};

class Run implements Ci {
	readonly repo: string;
	readonly rows: Row[] = [];
	readonly notes: string[] = [];
	readonly open = new Set<string>();
	readonly names = new Set<string>();
	private downloads = new Map<string, Promise<{ repo: RunnerOutput; deps: RunnerOutput }>>();
	installCached: boolean | null = null;
	// Final state of checks that finished within seconds of starting, to write again at the end of the run.
	/** GitHub writes that nothing waits for. CI.run() waits for all of them before it finishes. */
	readonly pending: Promise<unknown>[] = [];

	/** Runs a GitHub write without waiting for it. A failure still fails the run, at the end. */
	later<T>(write: Promise<T>): Promise<T> {
		write.catch(() => {}); // note: handled at the end, in CI.run's Promise.all
		this.pending.push(write);
		return write;
	}

	constructor(
		readonly env: Env,
		readonly step: WorkflowStep,
		readonly sha: string,
		readonly mr: number | undefined,
		readonly detailsUrl: string,
		private readonly outbound: (props: CredentialsProps) => Fetcher,
		readonly commit: Commit,
	) {
		this.repo = env.GITHUB_REPO;
	}

	note(text: string) {
		this.notes.push(text);
	}

	readFile(path: string) {
		return this.step.do(`read ${path}`, async () => {
			const files = await readFiles(this.commit, [path]);
			return files[path];
		});
	}

	async node(options: { dir?: string } = {}): Promise<NodeProject> {
		const dir = (options.dir ?? ".").replace(/^\.?\/+|\/+$/g, "") || ".";
		const prefix = dir === "." ? "" : `${dir}/`;
		// Start the download runner now: its container boots while the files are read through SCM.
		this.download(dir).catch(() => {});
		const found = await this.step.do("read package.json", async () => {
			const files = await readFiles(this.commit, [
				`${prefix}package.json`,
				...Object.keys(LOCKFILES).map((name) => prefix + name),
				`${prefix}pnpm-workspace.yaml`,
				`${prefix}.yarnrc.yml`,
			]);
			const raw = files[`${prefix}package.json`];
			let pkg: { scripts?: Record<string, string>; packageManager?: string; workspaces?: unknown } | null = null;
			let invalid = "";
			if (raw !== null) {
				try {
					pkg = JSON.parse(raw);
				} catch (error) {
					invalid = String(error);
				}
			}
			const yarn = files[`${prefix}yarn.lock`];
			return {
				exists: raw !== null,
				invalid,
				scripts: pkg?.scripts ?? {},
				packageManager: pkg?.packageManager ?? null,
				lockfiles: Object.keys(LOCKFILES).filter((name) => files[prefix + name] !== null),
				yarnBerry: yarn !== null && yarn.includes("__metadata"),
				workspaces: Boolean(pkg?.workspaces) || /^packages\s*:/m.test(files[`${prefix}pnpm-workspace.yaml`] ?? ""),
				nodeModulesLinker: /^nodeLinker\s*:\s*["']?(node-modules|pnpm)/m.test(files[`${prefix}.yarnrc.yml`] ?? ""),
			};
		});

		const where = dir === "." ? "the root of the repository" : `\`${dir}/\``;
		if (!found.exists) {
			throw new PipelineError(
				`No package.json at ${where}. This pipeline runs Node.js projects. ` +
					`If your package.json is in a folder, pass it to ci.node({ dir: "<folder>" }) in src/pipeline.ts.`,
			);
		}
		if (found.invalid) {
			throw new PipelineError(`package.json at ${where} is not valid JSON: ${found.invalid}`);
		}

		const fromField = found.packageManager?.split("@")[0];
		const lockfile = found.lockfiles[0] ?? null;
		const fromLockfile = lockfile ? LOCKFILES[lockfile] : null;
		if (fromLockfile === "unsupported" && !fromField) {
			throw new PipelineError(
				`\`${lockfile}\` is not supported yet. This template installs with npm, pnpm, or yarn. ` +
					`To use another tool, install it in a custom step in src/pipeline.ts.`,
			);
		}
		const manager = (fromField ?? fromLockfile ?? "npm") as PackageManager;
		if (!["npm", "pnpm", "yarn"].includes(manager)) {
			throw new PipelineError(
				`package.json asks for \`${found.packageManager}\`, which is not supported yet. ` +
					`This template installs with npm, pnpm, or yarn.`,
			);
		}
		if (!lockfile) {
			this.note(`⚠️ No lockfile found, so dependencies were installed with \`${manager} install\`, which can pick different versions on every run. Commit a lockfile to fix this.`);
		}
		if (found.lockfiles.length > 1) {
			this.note(`More than one lockfile found (${found.lockfiles.join(", ")}). Used ${manager}.`);
		}

		const install = {
			npm: lockfile ? "npm ci" : "npm install",
			pnpm: lockfile ? "pnpm install --frozen-lockfile" : "pnpm install",
			yarn: !lockfile ? "yarn install" : found.yarnBerry ? "yarn install --immutable" : "yarn install --frozen-lockfile",
		}[manager];
		const scripts = found.scripts;
		const lifecycle = ["preinstall", "install", "postinstall", "prepare"].filter(
			(name) => typeof scripts[name] === "string" && !SAFE_LIFECYCLE.test(scripts[name].trim()),
		);
		const noCache = found.workspaces
			? "it is a workspace (monorepo), and the cached install sees only the root package files"
			: manager === "yarn" && found.yarnBerry && !found.nodeModulesLinker
				? "Yarn Plug'n'Play does not use node_modules. Set `nodeLinker: node-modules` in .yarnrc.yml to cache it"
				: lifecycle.length
					? `package.json has ${lifecycle.map((name) => `a \`${name}\``).join(" and ")} script, which may need files other than the package files`
					: "";
		const run = (script: string) => `${manager} run ${script}`;
		const scriptsToRun = (names: string[]) => {
			const present = names.filter((name) => typeof scripts[name] === "string");
			const placeholder = present.filter((name) => name === "test" && NPM_PLACEHOLDER_TEST.test(scripts[name]));
			const missing = names.filter((name) => !present.includes(name));
			if (placeholder.length) this.note("Skipped `test`: it is npm's placeholder script (`echo \"Error: no test specified\"`).");
			if (missing.length) this.note(`Not in package.json, so not run: ${missing.map((name) => `\`${name}\``).join(", ")}.`);
			return present.filter((name) => !placeholder.includes(name));
		};
		return {
			dir,
			packageManager: manager,
			packageManagerField: found.packageManager,
			lockfile,
			scripts,
			install,
			noCache,
			run,
			scriptsToRun,
		};
	}

	async install(project: NodeProject, options: Partial<CheckOptions> = {}): Promise<Workspace> {
		const cwd = project.dir === "." ? "repo" : `repo/${project.dir}`;
		const { cache: cacheOption, ...rest } = options;
		const defaults = { retries: 2, timeoutMinutes: 10, retryIf: NETWORK_ERROR };
		const cached = cacheOption ?? !project.noCache;
		if (!cacheOption && project.noCache) {
			this.note(
				`\`${PREFIX}install\` is not cached, because ${project.noCache}. To cache it anyway, use \`ci.install(project, { cache: true })\` in src/pipeline.ts.`,
			);
		}

		if (cached === false) {
			// Installs into the downloaded code. Nothing is reused between runs.
			const { repo } = await this.download(project.dir, options.image);
			const result = await this.check("install", {
				...defaults,
				...rest,
				cwd,
				inputs: [repo, ...(options.inputs ?? [])],
				command: options.command ?? project.install,
				outputs: { repo: "repo", corepack: ".corepack", ...options.outputs },
			});
			this.installCached = false;
			if (!result.passed) {
				throw new PipelineError(`Install failed, so no other steps ran. See \`${PREFIX}install\`.`);
			}
			return { inputs: [result.outputs.repo!, result.outputs.corepack!], cwd };
		}

		// The code changes on every commit, so it is downloaded without the cache. The install sees only
		// deps/: package.json, the lockfile, and the package manager's config. Its result is reused until
		// one of those changes.
		const { repo, deps } = await this.download(project.dir, options.image);
		// Corepack downloads pnpm or yarn when the step runs. The options cannot show which version, so it
		// goes in the key. The image is part of the key already.
		const manager = project.packageManagerField ?? `${project.packageManager}@image`;
		const key = [CACHE_VERSION, manager, typeof cached === "object" ? cached.key : ""].filter(Boolean).join(" ");
		const result = await this.check("install", {
			...defaults,
			...rest,
			cwd: "deps",
			inputs: [deps, ...(options.inputs ?? [])],
			command: options.command ?? project.install,
			outputs: { node_modules: "deps/node_modules", corepack: ".corepack", ...options.outputs },
			cache: { key },
		});
		this.installCached = result.cached;
		if (!result.passed) {
			throw new PipelineError(`Install failed, so no other steps ran. See \`${PREFIX}install\`.`);
		}
		// Restore node_modules next to package.json in the code, instead of in deps/.
		const modules = { ...result.outputs.node_modules!, path: `${cwd}/node_modules` };
		return { inputs: [repo, modules, result.outputs.corepack!], cwd };
	}

	async source(): Promise<Workspace> {
		const { repo } = await this.download(".");
		return { inputs: [repo], cwd: "repo" };
	}

	// Downloads the commit to repo/, and copies the files the install reads to deps/.
	private download(dir: string, image: RunnerImage = DEFAULT_IMAGE) {
		const key = `${dir} ${JSON.stringify(image)}`;
		let download = this.downloads.get(key);
		if (!download) {
			download = (async () => {
				const from = dir === "." ? "repo" : `repo/${dir}`;
				const files = ["package.json", ...Object.keys(LOCKFILES), ...INSTALL_FILES].join(" ");
				const command = [
					`cd /workspace && ${cloneCommand(this.repo, this.sha)} && mkdir -p deps/node_modules`,
					`cd ${from}`,
					`for file in ${files}; do if [ -f "$file" ]; then cp "$file" /workspace/deps/; fi; done`,
					`for folder in ${INSTALL_DIRS.join(" ")}; do if [ -d "$folder" ]; then mkdir -p "/workspace/deps/$folder" && cp -R "$folder/." "/workspace/deps/$folder/"; fi; done`,
				].join(" && ");
				const result = await this.runner(
					this.downloads.size ? `download code (${dir})` : "download code",
					{ retries: { limit: 3, delay: "5 seconds" }, timeout: "10 minutes" },
					{ image, command, outputs: { repo: "repo", deps: "deps" }, globalOutbound: await this.env.REPO.outbound() },
				).catch((error) => {
					throw new PipelineError(`Could not download the code: ${String(error).slice(0, 500)}`);
				});
				return { repo: result.outputs.repo!, deps: result.outputs.deps! };
			})();
			this.downloads.set(key, download);
		}
		return download;
	}

	async check(name: string, options: CheckOptions & { retryIf?: RegExp }): Promise<CheckResult> {
		const check = this.claim(name);
		const minutes = options.timeoutMinutes ?? 10;
		const retries = options.retries ?? 0;
		const startedAt = await this.step.do(`clock ${check}`, async () => Date.now());
		// The runner doesn't wait for this write; the finish write waits for it, so they land in order.
		const started = this.later(
			this.step.do(`start ${check}`, () =>
				writeCheck(this.commit, check, {
					status: "in_progress",
					title: `Running \`${options.command}\``,
					detailsUrl: this.detailsUrl,
				}),
			),
		);
		this.open.add(check);

		const config: WorkflowStepConfig = {
			retries: NO_RETRIES,
			// Leave time to restore inputs and save outputs, so `timeout` stops the
			// command first and the logs are kept.
			timeout: `${minutes + 5} minutes`,
		};
		const command =
			"mkdir -p /workspace/.corepack; command -v corepack > /dev/null && corepack enable > /dev/null 2>&1; " +
			`cd ${options.cwd ?? "repo"} && timeout -k 10 ${minutes * 60} sh -c ${quote(options.command)}`;

		const credentials = (options.credentials ?? []).map((item) => ({
			...item,
			methods: item.methods?.map((method) => method.toUpperCase()),
		}));
		const problem = credentialProblem(credentials, this.env);
		let error = problem;
		const props: CredentialsProps = { credentials, strict: options.strict ?? false };
		// The cache key does not include the proxy. Without this, a step with credentials and one without
		// could reuse each other's results.
		const proxyKey = credentials.length
			? `credentials ${JSON.stringify(props.credentials.map(({ host, header, scheme, secret, methods }) => [host, header, scheme, secret, methods]))} strict=${props.strict}`
			: "";
		const cache = options.cache
			? { key: [typeof options.cache === "object" ? options.cache.key : "", proxyKey].filter(Boolean).join(" ") || undefined }
			: false;
		const base: RunnerOptions = {
			image: options.image ?? DEFAULT_IMAGE,
			command,
			inputs: options.inputs,
			outputs: options.outputs,
			env: { ...NODE_ENV, ...options.env },
			instanceSize: options.instanceSize ?? DEFAULT_SIZE,
			...(credentials.length ? { globalOutbound: this.outbound(props) } : {}),
		};

		// Every try but the last fails the step when the command fails, so a failure is never cached.
		// The last try reports the exit code and keeps the full end of the log, so it is not cached.
		let result: RunnerResult | null = null;
		let tries = 0;
		for (let attempt = 1; !error && attempt <= retries + 1; attempt++) {
			const last = attempt === retries + 1;
			tries++;
			try {
				result = await this.runner(attempt === 1 ? name : `${name} (attempt ${attempt})`, config, {
					...base,
					allowFailure: last,
					cache: last && retries > 0 ? false : cache,
				});
				break;
			} catch (caught) {
				const message = caught instanceof Error ? caught.message : String(caught);
				if (last) {
					error = message;
					break;
				}
				// A failure that is not worth retrying goes straight to the last try, for its log.
				const failed = /Command exited with code \d+/.test(message);
				if (failed && options.retryIf && !options.retryIf.test(message)) attempt = retries;
				else await this.step.sleep(`wait to retry ${check} (${attempt})`, "10 seconds");
			}
		}

		// With retries, a failed command throws. Its message has the exit code and the end of the log.
		const thrown = /Command exited with code (\d+):?\n?([\s\S]*)$/.exec(error);
		const exitCode = result ? result.exitCode : thrown ? Number(thrown[1]) : null;
		const log = result ? logText(result.logs) : thrown ? thrown[2].replace(/^…\d*\n/, "") : "";
		if (thrown) error = "";
		const attempts = tries > 1 ? ` It ran ${tries} times.` : "";
		const row: Row = {
			name: check,
			cached: result?.cached === true,
			result: exitCode === 0 ? "passed" : exitCode === 124 ? "timed out" : exitCode !== null ? "failed" : "error",
			seconds: null,
			detail:
				exitCode === 0
					? result?.cached
						? "reused from cache"
						: ""
					: exitCode === 124
						? `Stopped after ${minutes} min`
						: exitCode === 137
							? "Killed (exit 137): the machine probably ran out of memory. Try a larger instanceSize."
							: exitCode !== null
								? reason(log)
								: error.slice(0, 300),
			tail: tail(log, exitCode === 0 ? 15 : 60),
		};
		const summary = problem
			? `\`${options.command}\`\n\nThis step did not run. Fix its \`credentials\` in src/pipeline.ts: ${problem}`
			: checkSummary(options.command, row, error, exitCode, hint(log) + attempts);
		const seconds = await this.step.do(`time ${check}`, async () => Math.round((Date.now() - startedAt) / 1000));
		row.seconds = seconds;
		const completed: ScmCheckUpdate = {
			status: "completed",
			conclusion: row.result === "passed" ? "success" : "failure",
			title: titleFor(row, exitCode, seconds),
			summary: summary.slice(0, 60000),
			detailsUrl: this.detailsUrl,
		};
		// Returns a short result, so `npm run logs` can show it. `describe` keeps
		// only the first 1 KB of each step's output.
		const finished = started.then(() =>
			this.step.do(`finish ${check}`, async () => {
				await writeCheck(this.commit, check, completed);
				return {
					cached: row.cached,
					result: row.result,
					seconds,
					exitCode,
					why: row.detail.slice(0, 200),
					tail: tail(log, 8).slice(-500),
				};
			}),
		);
		// Two writes a second apart can reach GitHub in either order, so the "Running" title could win.
		this.later<unknown>(
			row.cached || seconds < 5 ? finished.then(() => this.step.do(`confirm ${check}`, () => writeCheck(this.commit, check, completed))) : finished,
		);
		this.open.delete(check);
		this.rows.push(row);
		return {
			name: check,
			passed: row.result === "passed",
			exitCode,
			seconds: row.seconds,
			cached: row.cached === true,
			outputs: result?.outputs ?? {},
		};
	}

	async skip(name: string, reason: string) {
		const check = this.claim(name);
		this.later(this.step.do(`skip ${check}`, () =>
			writeCheck(this.commit, check, {
				status: "completed",
				conclusion: "neutral",
				title: "Skipped",
				summary: reason,
				detailsUrl: this.detailsUrl,
			}),
		));
		this.rows.push({ name: check, result: "skipped", seconds: null, detail: reason, tail: "" });
	}

	private claim(name: string) {
		if (!/^[\w.:-]+$/.test(name)) {
			throw new PipelineError(`Step names can use letters, numbers, ".", ":", "_", and "-". Got "${name}".`);
		}
		if (this.names.has(name)) {
			throw new PipelineError(`Two steps are named "${name}". Give each step its own name.`);
		}
		this.names.add(name);
		return PREFIX + name;
	}

	// A Workflow that was just created can take a minute before runners are ready.
	private async runner(name: string, config: WorkflowStepConfig, options: RunnerOptions) {
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.step.runner(attempt === 1 ? name : `${name} (try ${attempt})`, config, options);
			} catch (error) {
				if (attempt < 4 && String(error).includes('does not implement the method "runner"')) {
					await this.step.sleep(`wait for runners (${name}, ${attempt})`, "30 seconds");
					continue;
				}
				throw error;
			}
		}
	}
}

export class CI extends WorkflowEntrypoint<Env, Params> {
	async run(event: WorkflowEvent<Params>, step: WorkflowStep) {
		const { mr, ref } = event.payload;
		const detailsUrl = this.env.ACCOUNT_ID
			? `https://dash.cloudflare.com/${this.env.ACCOUNT_ID}/workers/workflows/${event.workflowName}/instance/${event.instanceId}`
			: "";

		const sha = await step.do("resolve commit", async () => {
			if (event.payload.sha) return event.payload.sha;
			if (mr) return pullRequestHead(this.env, mr);
			if (ref) return resolveRef(this.env, ref);
			throw new Error('Pass a sha, an mr, or a ref, such as {"mr":12}');
		});

		const commit = new Commit(this.env, sha);
		const startedAt = await step.do(`clock ${SUMMARY}`, async () => Date.now());
		// Nothing waits for this write except the summary's own finish write.
		const summaryStarted = step.do(`start ${SUMMARY}`, () =>
			writeCheck(commit, SUMMARY, { status: "in_progress", title: "Running", detailsUrl }),
		);
		summaryStarted.catch(() => {}); // note: awaited before the summary's finish write

		const run = new Run(this.env, step, sha, mr, detailsUrl, (props) => this.ctx.exports.Credentials({ props }), commit);
		let failure = "";
		try {
			await pipeline(run);
		} catch (error) {
			failure =
				error instanceof PipelineError
					? error.message
					: `The pipeline stopped with an error: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
		}

		for (const check of run.open) {
			run.later(
				step.do(`cancel ${check}`, () =>
					writeCheck(commit, check, {
						status: "completed",
						conclusion: "cancelled",
						title: "Did not finish",
						summary: failure,
						detailsUrl,
					}),
				),
			);
		}

		const failed = run.rows.filter((row) => row.result !== "passed" && row.result !== "skipped");
		const passed = !failure && failed.length === 0;
		const ran = run.rows.filter((row) => row.result !== "skipped").length;
		const title = failure
			? failure.split(". ")[0].slice(0, 120)
			: passed
				? `${ran} of ${ran} steps passed`
				: `${failed.map((row) => row.name).join(", ")} failed`;

		const seconds = await step.do(`time ${SUMMARY}`, async () => Math.round((Date.now() - startedAt) / 1000));
		// The summary goes out alongside the checks' last writes; the run ends when all of them have landed.
		const [summaryCheck] = await Promise.all([
			summaryStarted.then(() =>
				step.do(`finish ${SUMMARY}`, () =>
					writeCheck(commit, SUMMARY, {
						status: "completed",
						conclusion: passed ? "success" : "failure",
						title,
						summary: runSummary(run, failure, seconds, event.instanceId, detailsUrl),
						detailsUrl,
					}),
				),
			),
			...run.pending,
		]);
		commit.dispose();

		if (mr) {
			await step.do("comment on pull request", () =>
				commentOnPullRequest(
					this.env,
					mr,
					`${passed ? "✅ CI passed" : "❌ CI failed"} on ${sha.slice(0, 7)}${passed ? "" : `: ${failure ? title : failed.map((row) => `\`${row.name}\``).join(", ")}`}. [Details](${summaryCheck.url})`,
				),
			);
		}

		const result = {
			conclusion: passed ? "passed" : "failed",
			sha,
			installCached: run.installCached,
			steps: run.rows.map(({ name, result, seconds, cached }) => ({ name, result, seconds, ...(cached ? { cached } : {}) })),
		};
		if (!passed) {
			// Ends the run as failed in the dashboard too. The checks above have the details.
			throw new Error(`CI failed on ${sha.slice(0, 7)}: ${title}`);
		}
		return result;
	}
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.pathname === "/health") {
			return Response.json(
				await repositoryStatus(env).catch((error) => ({
					repo: env.GITHUB_REPO,
					github: String(error).includes("repository_not_installed") ? 404 : 0,
					error: String(error).includes("repository_not_installed") ? "not_installed" : String(error),
				})),
			);
		}
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;

function quote(value: string) {
	return `'${value.replaceAll("'", `'"'"'`)}'`;
}

// Runners return one stream, `logs.data`. The `{ stdout, stderr }` branch is a fallback for the older shape.
function logText(logs: RunnerResult["logs"] | undefined) {
	if (!logs) return "";
	if ("data" in logs) return logs.data ?? "";
	return [logs.stdout?.data, logs.stderr?.data].filter(Boolean).join("\n");
}

function clean(text: string) {
	return text
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.split("\n")
		.map((line) => line.split("\r").filter(Boolean).pop() ?? "")
		.join("\n");
}

function tail(text: string, lines: number) {
	return clean(text).trimEnd().split("\n").slice(-lines).join("\n").slice(-12000);
}

// Picks the line that most likely explains a failure. Stronger patterns win.
const REASONS = [
	/AssertionError|error TS\d+|ERR_[A-Z_]{4,}|Conflicting peer dependency|SyntaxError|TypeError|ReferenceError|Cannot find (module|package)|ENOENT|ENOSPC|out of memory/,
	/^FAIL\b|^\d+:\d+\s+error\b|\bError:|^error\b|^\s*[×✗✖]/,
	/\bfailed\b|not found|problems? \(/i,
];
const NOISE = /^…|^(ELIFECYCLE|info Visit|A complete log|For a full report|\/root\/\.npm\/_logs)|^(code|path|command|workspace|location) |Lifecycle script|command failed|^error Command failed/;

function reason(log: string) {
	const lines = clean(log)
		.split("\n")
		.map((line) => line.replace(/^npm (error|ERR!|warn|notice)\s*/, "").trim())
		.filter((line) => line && !NOISE.test(line));
	for (const pattern of REASONS) {
		const index = lines.findIndex((line) => pattern.test(line));
		if (index === -1) continue;
		const line = lines[index];
		return (line.endsWith(":") && lines[index + 1] ? `${line} ${lines[index + 1]}` : line).slice(0, 200);
	}
	return (lines.at(-1) ?? "").slice(0, 200);
}

function code(text: string) {
	return "```text\n" + text.replaceAll("```", "`\u200b``") + "\n```";
}

function icon(result: Row["result"]) {
	return { passed: "✅", failed: "❌", skipped: "⏭️", "timed out": "⏱️", error: "⚠️" }[result];
}

function titleFor(row: Row, exitCode: number | null, seconds: number) {
	if (row.result === "passed" && row.cached) return "Passed (reused from cache)";
	if (row.result === "passed") return `Passed in ${duration(seconds)}`;
	if (row.result === "timed out") return `Timed out (${row.detail})`;
	if (row.result === "error") return `Could not run: ${row.detail.slice(0, 100)}`;
	return `Failed (exit ${exitCode}) in ${duration(seconds)}`;
}

// Plain-language fixes for common install errors.
const HINTS: [RegExp, string][] = [
	[/ERR_PNPM_IGNORED_BUILDS/, "pnpm stops in CI when dependencies have build scripts that are not approved. Run `pnpm approve-builds` and commit `pnpm-workspace.yaml`."],
	[/ERR_PNPM_OUTDATED_LOCKFILE|frozen-lockfile|lockfile needs to be updated/i, "The lockfile does not match package.json. Run `pnpm install` and commit `pnpm-lock.yaml`."],
	[/`npm ci` can only install packages when your package\.json and package-lock\.json|are in sync/, "package-lock.json does not match package.json. Run `npm install` and commit `package-lock.json`."],
	[/YN0028|lockfile would have been modified/i, "yarn.lock does not match package.json. Run `yarn install` and commit `yarn.lock`."],
	[/ERESOLVE|Conflicting peer dependency|--legacy-peer-deps/, "npm could not resolve the dependency tree. Fix the peer dependency conflict, or add `--legacy-peer-deps` to the install command in src/pipeline.ts."],
	[/Blocked by the CI credentials proxy/, "The credentials proxy refused a request. See the line above, and the step's `credentials` and `strict` in src/pipeline.ts."],
	[/E401|E403|401 Unauthorized|403 Forbidden/, "The registry refused the request. For a private registry, add `credentials` to the install step in src/pipeline.ts, and check the secret with `npm run setup`."],
	[/E404|404 Not Found/, "A package was not found. If it is private, add `credentials` for your registry to the install step in src/pipeline.ts (see the private registry example there)."],
	[/\/workspace\/deps\b.*(ENOENT|Cannot find module|No such file)|(ENOENT|Cannot find module|No such file).*\/workspace\/deps\b/, "The cached install runs in a folder with only the package files. If an install script needs other files, use `ci.install(project, { cache: false })` in src/pipeline.ts."],
	[/ssh: connect to host|Permission denied \(publickey\)|Host key verification failed/, "Steps with `credentials` can use only HTTP and HTTPS, so SSH does not work. Use https:// URLs, such as for git dependencies."],
	[/wget.*(certificate|ERROR: cannot verify)|cannot verify .* certificate/i, "Steps with `credentials` re-sign HTTPS with a CA in $SSL_CERT_FILE. Use `wget --ca-certificate=\"$SSL_CERT_FILE\"`, or curl."],
];

function hint(log: string) {
	const found = HINTS.find(([pattern]) => pattern.test(log));
	return found ? found[1] : "";
}

function checkSummary(command: string, row: Row, error: string, exitCode: number | null, help: string) {
	const parts = [`\`${command}\``];
	if (help) parts.push(`**How to fix:** ${help.trim()}`);
	if (row.result === "timed out") {
		parts.push("The command ran too long and was stopped. To allow more time, set `timeoutMinutes` for this step in `src/pipeline.ts`.");
	}
	if (error) parts.push(`The runner did not return a result:\n\n${code(error)}`);
	if (row.detail && row.result === "failed") parts.push(`**Why:** \`${row.detail.replaceAll("`", "'")}\``);
	if (row.tail) {
		parts.push(
			`${row.result === "passed" ? "Last lines" : `Last lines of the log (exit ${exitCode})`}. Runners keep the last 16 KiB of output.\n\n${code(row.tail)}`,
		);
	}
	return parts.join("\n\n");
}

function runSummary(run: Run, failure: string, seconds: number, instanceId: string, detailsUrl: string) {
	const lines: string[] = [];
	if (failure) lines.push(`**${failure}**`, "");
	if (run.rows.length) {
		lines.push("| Step | Result | Time | Why |", "| --- | --- | --- | --- |");
		for (const row of run.rows) {
			lines.push(
				`| \`${row.name}\` | ${icon(row.result)} ${row.result} | ${row.seconds === null ? "–" : duration(row.seconds)} | ${row.detail ? `\`${row.detail.replaceAll("|", "\\|").replaceAll("`", "'")}\`` : ""} |`,
			);
		}
		lines.push("");
	}
	for (const row of run.rows.filter((row) => row.result === "failed" || row.result === "timed out")) {
		lines.push(`<details open><summary><code>${row.name}</code>: last lines of the log</summary>`, "", code(row.tail.split("\n").slice(-25).join("\n")), "", "</details>", "");
	}
	lines.push(...run.notes.map((note) => `- ${note}`));
	if (run.notes.length) lines.push("");
	lines.push(`Run \`${instanceId}\` took ${duration(seconds)}.${detailsUrl ? ` [Open it in the Cloudflare dashboard](${detailsUrl}).` : ""}`);
	return lines.join("\n").slice(0, 60000);
}

function duration(seconds: number) {
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
