# Cloudflare CI starter

Run CI for a GitHub repository on [Cloudflare CI](https://developers.cloudflare.com/ci/). Your pipeline installs dependencies once (and reuses them while your lockfile stays the same), then runs `lint`, `format:check`, `typecheck`, `test`, and `build` side by side. Each step shows up as a GitHub check, and pull requests get a short comment with the result.

## Before you begin

You need:

- A Cloudflare account with access to Cloudflare CI.
- A GitHub repository with a `package.json` at its root. npm, pnpm, and yarn are supported.
- The Cloudflare GitHub app, with access to that repository. If you use [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/), you have it already. Otherwise, in the Cloudflare dashboard go to **Workers & Pages**, select any Worker, then go to **Settings** > **Builds** > **Connect**, select **GitHub**, and give the app access to the repository. Connecting does not change that Worker.

## Quickstart

1. Create your pipeline project:

   ```sh
   npm create cloudflare@latest my-ci -- --template dinasaur404/ci-starter --no-deploy
   cd my-ci
   ```

   `--no-deploy` skips the deploy question, because the next step deploys for you. Answer the other questions (git, AGENTS.md) however you like. If the last screen says `npm run deploy`, that works too: on a new project it runs `npm run setup`.

2. Connect your repository and deploy:

   ```sh
   npm run setup
   ```

   It asks for your GitHub repository (`owner/name`). To skip the question, run `npm run setup -- --repo owner/name`. Then it:

   - Checks the name on GitHub before deploying (with `gh` if you are logged in). A private repository can look missing without a login, so it asks before going on.
   - Saves the repository in `wrangler.jsonc`.
   - Deploys your pipeline as a Worker and a Workflow named after your project, such as `my-ci`.
   - Offers to set the secrets that `credentials` in `src/pipeline.ts` use. Values are typed without being shown and go straight to Cloudflare.
   - Checks that the Cloudflare GitHub app can reach the repository. If it cannot, it tells you how to fix it.
   - Prints the command for your first run.

   You can run `npm run setup` again at any time. It keeps your secret and redeploys.

3. Start a run. Setup prints this command with your default branch:

   ```sh
   npm run ci -- --branch main
   ```

   Or test a pull request, such as pull request 12:

   ```sh
   npm run ci -- --pr 12
   ```

   GitHub checks named `ci/install`, `ci/typecheck`, `ci/test`, and so on appear on the commit, with `ci/summary` for the whole run. Only scripts that exist in your `package.json` get a check, so a repository without a `test` script has no `ci/test`. Pull requests also get a comment with the result. The command prints links to the checks and to the run in the Cloudflare dashboard, then waits for the result, which takes about 1–2 minutes for a small project.

   To test one commit, use `npm run ci -- --sha <FULL_COMMIT_SHA>`.

Runs start when you run `npm run ci`. Starting runs on every push and pull request is coming soon.

## What your pipeline does

1. Reads `package.json` and the lockfile at the commit being tested, and picks the package manager: `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, `package-lock.json` → npm. A `packageManager` field in `package.json` wins. Without a lockfile, it uses `npm install` and says so in the summary.
2. Downloads your code, then installs dependencies once, as `ci/install`. The install is cached (see below). Network errors are retried twice; other install failures, such as a lockfile that does not match `package.json`, fail at once with the end of the log.
3. Runs each of `lint`, `format:check`, `typecheck`, `test`, and `build` that exists in `package.json`, side by side, each on its own machine, once. It skips npm's placeholder `test` script.
4. Writes a check for each step, with the end of its log. `ci/summary` has a table of every step, its result, its time, and the line that most likely explains a failure.
5. Posts one comment on the pull request with the result and a link to the checks.

If any step fails, the run also ends as failed in the Cloudflare dashboard.

## Caching

`ci/install` runs in two parts. First, the commit is downloaded, and the files the install reads are copied to their own folder: `package.json`, the lockfile, `.npmrc`, `pnpm-workspace.yaml`, `.pnpmfile.cjs`, `.yarnrc.yml`, and `patches/`. Then the install runs with only those files, and its result is cached. As long as they stay the same, later runs reuse `node_modules` without starting a machine. Editing your code or your README keeps the cache. Changing the lockfile installs again.

- The summary shows `ci/install` as **reused from cache**, and the run's output has `installCached: true`.
- The pnpm or yarn version from `packageManager` is part of the cache key, because corepack downloads it when the step runs.
- Cached results last 7 days. Failed installs are never cached.
- The install is not cached for workspaces (monorepos), Yarn Plug'n'Play, or a `package.json` with its own `preinstall`, `install`, `postinstall`, or `prepare` script, because those can need more than the package files. The summary says why. To cache it anyway, use `ci.install(project, { cache: true })`. To turn it off, use `{ cache: false }`.
- Checks such as `ci/test` are not cached by default. A check without retries that fails is cached too, so a flaky failure would show up again on every run. For steps that always give the same result, add `cache: true` in `OPTIONS`.
- Only `node_modules` is cached. Tool caches that carry over between commits, such as `.tsbuildinfo` or Vite's cache, are not, so `typecheck` and `build` start cold on every commit.

## Credentials

A step can use a token, such as for a private npm registry or for read-only `wrangler` commands, without the token entering the runner. Add `credentials` to the step in `src/pipeline.ts`:

```ts
const workspace = await ci.install(project, {
  credentials: [{ host: "npm.example.com", header: "authorization", secret: "NPM_TOKEN", scheme: "Bearer" }],
});
```

`secret` is the name of a Worker secret. `npm run setup` offers to set it, or run `npx wrangler secret put NPM_TOKEN`. While the step runs, its HTTP(S) requests go through a proxy in your Worker. The proxy adds the header only to HTTPS requests to that exact host, and does not follow redirects, so the token is never sent anywhere else. Requests to other hosts go through without it, so `npm ci` still reaches the public registry. Add `strict: true` to refuse them instead. Add `methods: ["GET", "HEAD"]` to allow only reads. `src/pipeline.ts` has examples for a private registry and for `wrangler` against `api.cloudflare.com`.

- Do not list a host that sends request headers back, such as an echo service. The pipeline refuses known ones.
- **Only HTTP and HTTPS work in a step with credentials.** SSH and other connections are blocked, so use `https://` URLs for git dependencies.
- HTTPS is re-signed by a certificate authority that the step trusts through `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, and `GIT_SSL_CAINFO`. Node.js, npm, pnpm, yarn, curl, git, and pip use them. `wget` does not: run `wget --ca-certificate="$SSL_CERT_FILE"`.
- A step with credentials gets its own cache key, so it never shares a cached result with a step without them.

## Customize your pipeline

Everything you might change is in `src/pipeline.ts`. After you edit it, deploy:

```sh
npm run deploy
```

Runs on every branch use the new version a few minutes later. `src/pipeline.ts` has short examples for:

- Choosing which scripts run (`SCRIPTS`).
- A larger machine, a longer timeout, or environment variables for one step (`OPTIONS`).
- A custom step, such as `npm audit`.
- A step that runs after another and uses its files.
- Caching a check, and credentials for one step.
- Installing tools with `apt-get`.

To test a different repository, run `npm run setup` again and enter it. One pipeline tests one repository. To test several, create one project for each.

## Commands

| Command | What it does |
| --- | --- |
| `npm run setup` | Connects a repository, deploys, and checks access. Safe to run again. |
| `npm run deploy` | Deploys your changes to `src/pipeline.ts`. |
| `npm run ci -- --pr <N>` | Starts a run on a pull request. Also `--branch <NAME>` or `--sha <SHA>`. Add `--no-wait` to return right away. |
| `npm run logs` | Shows the steps of the latest run and the end of each log. Pass a run ID for another run. |

## Good to know

- **Runners start clean.** Each step runs in a new Linux container from the `workflows/node` image: Node.js 24, npm, pnpm and yarn (through corepack), Bun, git, curl, jq, and build-essential. Install other tools with `apt-get update && apt-get install -y <package>` at the start of a command. To use another image, set `image` on a step.
- **Your code arrives without Git history.** Runners fetch the commit through the scm binding, then remove `.git` so the same files always give the same cache key. Commands that need `.git`, such as `git log`, do not work.
- **Logs keep the last 16 KiB of each step.** Checks show the last 60 lines.
- **Environment variables are not secret.** Values in `env` can appear in logs. Do not put tokens there: use `credentials`.
- **The dashboard shows each step as succeeded, even when its command failed**, because the pipeline handles failures itself. The checks, the summary, and the run's final status are correct.
- **The first run can wait a minute.** Right after the first deploy, runners can take a moment to be ready. The pipeline waits and tries again.

## Files

```
src/pipeline.ts   your pipeline: the only file you need to edit
src/index.ts      wiring: checks, summary, comment, and the Workflow class
src/github.ts     GitHub helpers and the clone command
src/scm.d.ts      types for the scm binding and step.runner()
scripts/          npm run setup, deploy, ci, and logs
wrangler.jsonc    the Worker, the Workflow, and the scm binding (filled in by setup)
```
