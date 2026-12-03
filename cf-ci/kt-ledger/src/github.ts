// GitHub helpers: checks, comments, pull request heads, file reads, and the
// command that runners use to fetch your code. You do not need to edit this file.

const GITHUB_HEADERS = { "user-agent": "cloudflare-ci-starter" };

// Fetches one commit into ./repo. Run it with the scm binding's outbound() as the runner's
// globalOutbound, which adds the GitHub app's token to the request.
// note: .git differs on every fetch, so keeping it would change every cache key that hashes the code
export function cloneCommand(repo: string, sha: string) {
	return `git init -q repo && git -C repo fetch -q --depth 1 https://github.com/${repo} ${sha} && git -C repo checkout -q FETCH_HEAD && rm -rf repo/.git`;
}

// One checkout of the commit, shared by every check write and file read in a run. Each checkout()
// re-authorizes in SCM (~5 serial calls), so opening one per write cost ~1 s each.
// note: a checkout is an RPC stub: it can't be a step's result and dies with the isolate, so when a
// call fails with anything but SCM's own error (such as file_not_found), this reconnects once
export class Commit {
	#checkout?: Promise<ScmCheckout & Disposable>;

	constructor(
		readonly env: Env,
		readonly sha: string,
	) {}

	async use<T>(fn: (checkout: ScmCheckout) => Promise<T>): Promise<T> {
		try {
			return await fn(await this.#open());
		} catch (error) {
			if (isScmError(error)) throw error;
			this.dispose();
			return fn(await this.#open());
		}
	}

	dispose() {
		const checkout = this.#checkout;
		this.#checkout = undefined;
		checkout?.then((c) => c[Symbol.dispose](), () => {});
	}

	#open() {
		return (this.#checkout ??= this.env.REPO.checkout({ sha: this.sha }));
	}
}

// SCM's RpcError puts JSON in the message, with the runtime sometimes adding an "RpcError:" prefix.
function isScmError(error: unknown) {
	return error instanceof Error && (error.name === "RpcError" || /^(RpcError: )?\{"message":/.test(error.message));
}

export function writeCheck(commit: Commit, name: string, update: ScmCheckUpdate) {
	return commit.use((checkout) => checkout.checks.write(name, update));
}

export async function commentOnPullRequest(env: Env, mr: number, body: string) {
	const pullRequest = await env.REPO.checkout({ mr });
	try {
		return await pullRequest.comments.write(body);
	} finally {
		pullRequest[Symbol.dispose]();
	}
}

// A pull request checkout does not include its commit SHA, so read it from GitHub.
export async function pullRequestHead(env: Env, mr: number) {
	const outbound = await env.REPO.outbound();
	const response = await outbound.fetch(
		`https://api.github.com/repos/${env.GITHUB_REPO}/commits/refs/pull/${mr}/head`,
		{ headers: GITHUB_HEADERS },
	);
	if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
	const { sha } = await response.json<{ sha: string }>();
	return sha;
}

// Resolves a branch, tag, or pull request ref (such as refs/pull/12/head) to a commit SHA.
export async function resolveRef(env: Env, ref: string) {
	const outbound = await env.REPO.outbound();
	const response = await outbound.fetch(
		`https://api.github.com/repos/${env.GITHUB_REPO}/commits/${encodeURIComponent(ref).replaceAll("%2F", "/")}`,
		{ headers: GITHUB_HEADERS },
	);
	if (response.status === 404 || response.status === 422) {
		throw new Error(`No branch, tag, or commit named "${ref}" in ${env.GITHUB_REPO}`);
	}
	if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
	const { sha } = await response.json<{ sha: string }>();
	return sha;
}

// Reads files at a commit. Missing files are null.
export async function readFiles(commit: Commit, paths: string[]) {
	const contents = await Promise.all(
		paths.map((path) => commit.use((checkout) => checkout.readFile({ path })).catch(() => null)),
	);
	return Object.fromEntries(paths.map((path, i) => [path, contents[i]])) as Record<string, string | null>;
}

// Used by `npm run setup` to check that the Cloudflare GitHub app can reach the repository.
export async function repositoryStatus(env: Env) {
	const outbound = await env.REPO.outbound();
	const response = await outbound.fetch(
		`https://api.github.com/repos/${env.GITHUB_REPO}`,
		{ headers: GITHUB_HEADERS },
	);
	const body = response.ok
		? await response.json<{ default_branch?: string }>()
		: {};
	return {
		repo: env.GITHUB_REPO,
		github: response.status,
		defaultBranch: body.default_branch ?? null,
	};
}
