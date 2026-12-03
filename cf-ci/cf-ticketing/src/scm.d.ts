// Types for the scm binding and step.runner(). Wrangler does not generate these yet.
// You do not need to edit this file.

interface ScmRepository {
	checkout(target: { sha: string }): Promise<ScmCheckout & Disposable>;
	checkout(target: {
		mr: number;
	}): Promise<ScmMergeRequestCheckout & Disposable>;
	outbound(): Promise<Fetcher>;
}

interface ScmCheckout {
	readonly checks: {
		write(
			name: string,
			update: ScmCheckUpdate,
		): Promise<{ checkRunId: number; url: string }>;
	};
	readFile(file: { path: string }): Promise<string>;
}

interface ScmCheckUpdate {
	status: "queued" | "in_progress" | "completed";
	conclusion?: "success" | "failure" | "neutral" | "cancelled";
	title?: string;
	summary?: string;
	detailsUrl?: string;
}

interface ScmMergeRequestCheckout extends ScmCheckout {
	readonly comments: {
		write(body: string): Promise<{ commentId: number; url: string }>;
	};
}

interface Env {
	REPO: ScmRepository;
	CI_WORKFLOW: Workflow;
	GITHUB_REPO: string;
	// Set by `npm run setup`. Used for links to runs in the Cloudflare dashboard.
	ACCOUNT_ID: string;
}

// step.runner(), from https://developers.cloudflare.com/ci/reference/step-runner/
// A saved output. You can change `path` to restore it somewhere else.
type RunnerOutput = {
	readonly store: string;
	readonly version: number;
	path: string;
	/** SHA-256 of the files: the same files give the same hash. */
	readonly hash: string;
	/** Epoch ms after which the files may be gone (7 days after they were saved). */
	readonly expiresAt: number;
	readonly data: Record<string, string | number | boolean | null>;
};
type RunnerSize =
	| "lite"
	| "basic"
	| "standard-1"
	| "standard-2"
	| "standard-3"
	| "standard-4";
// workflows/node: Node.js 24, npm, pnpm and yarn (corepack), Bun, git, curl, jq, build-essential.
// cloudflare/debian-trixie: Node.js 24 and npm only. workflows/python: Python and uv.
type RunnerImage =
	| "workflows/node"
	| "workflows/python"
	| "cloudflare/debian-trixie"
	| { repository: string; digest: `sha256:${string}` };

interface RunnerOptions {
	command: string;
	inputs?: (RunnerOutput | null | undefined)[];
	outputs?: Record<string, string>;
	env?: Record<string, string>;
	image?: RunnerImage;
	instanceSize?: RunnerSize;
	allowFailure?: boolean;
	// Receives every HTTP(S) request the command makes. With it, the container has no other network.
	globalOutbound?: Fetcher;
	// The key covers image, command, env, outputs, allowFailure, and each input's hash and path.
	// Not instanceSize or globalOutbound. Allowed failures are cached; failures that throw are not.
	cache?: boolean | { key?: string };
}

interface RunnerStream {
	data: string;
	truncated: boolean;
}

interface RunnerResult {
	exitCode: number;
	// stdout and stderr combined. `{ stdout, stderr }` is an older shape, kept as a fallback.
	logs: RunnerStream | { stdout: RunnerStream; stderr: RunnerStream };
	outputs: Record<string, RunnerOutput | null>;
	// Set when the result came from the cache and no container ran.
	cached?: true;
}

// Types `this.ctx.exports`, so the Credentials proxy can be passed to runners.
declare namespace Cloudflare {
	interface GlobalProps {
		mainModule: typeof import("./index");
	}
}

declare module "cloudflare:workers" {
	interface WorkflowStep {
		runner(name: string, options: RunnerOptions): Promise<RunnerResult>;
		runner(
			name: string,
			config: WorkflowStepConfig,
			options: RunnerOptions,
		): Promise<RunnerResult>;
	}
}
