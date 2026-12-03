// `npm run setup`: connects this pipeline to a GitHub repository and deploys it.
// Safe to run again. `npm run deploy` runs only the deploy part.
//
//   npm run setup                         asks for the repository
//   npm run setup -- --repo owner/name    no questions
//
// It also offers to set the Worker secrets that `credentials` in
// src/pipeline.ts use. Values are read without being shown, and are passed to
// Wrangler on stdin. They are never printed or written to a file.
import {
	APP_HELP,
	PLACEHOLDER_REPO,
	ask,
	askHidden,
	bold,
	credentialSecrets,
	githubRepoStatus,
	dim,
	fail,
	jsonFrom,
	parseArgs,
	readConfig,
	setAccountId,
	setValue,
	wrangler,
	writeConfig,
} from "./lib.mjs";

const args = parseArgs(process.argv.slice(2));
let { text, json } = readConfig();
// `npm run deploy` on a project that is not set up yet runs the whole setup.
const deployOnly = Boolean(args["deploy-only"]) && json.vars?.GITHUB_REPO !== PLACEHOLDER_REPO;

const name = json.name;
if (!name || name.includes("<")) {
	fail(`Set "name" in wrangler.jsonc first. Projects created with \`npm create cloudflare\` have it already.`);
}
if (json.workflows?.[0]?.name !== name) {
	console.warn(`⚠ The Workflow is named "${json.workflows?.[0]?.name}" and the Worker "${name}". Commands here use the Workflow name.`);
}

// 1. Cloudflare account
step(1, "Cloudflare account");
let who = jsonFrom((await wrangler(["whoami", "--json"])).stdout);
if (!who?.loggedIn && !who?.accounts) {
	if (!process.stdin.isTTY) fail("Wrangler is not logged in. Run `npx wrangler login`, then run this again.");
	console.log("Log in to Cloudflare in your browser.");
	await wrangler(["login"], { interactive: true });
	who = jsonFrom((await wrangler(["whoami", "--json"])).stdout);
	if (!who?.accounts) fail("Could not log in. Run `npx wrangler login`, then run this again.");
}
const accounts = who.accounts ?? [];
let accountId = process.env.CLOUDFLARE_ACCOUNT_ID || json.account_id;
if (!accountId) {
	if (accounts.length === 1) {
		accountId = accounts[0].id;
	} else {
		accounts.forEach((account, index) => console.log(`  ${index + 1}. ${account.name} ${dim(account.id)}`));
		const choice = await ask("Which account should run your CI? Enter a number:");
		accountId = accounts[Number(choice) - 1]?.id;
		if (!accountId) fail("No account chosen. Run `npm run setup` again, or set CLOUDFLARE_ACCOUNT_ID.");
	}
}
const account = accounts.find((item) => item.id === accountId);
console.log(`Using ${account ? `${account.name} ` : ""}${dim(accountId)}${who.email ? dim(` as ${who.email}`) : ""}`);
text = setValue(setAccountId(text, accountId), "ACCOUNT_ID", accountId);

// 2. GitHub repository
step(2, "GitHub repository");
const current = json.vars?.GITHUB_REPO !== PLACEHOLDER_REPO ? json.vars?.GITHUB_REPO : undefined;
let repo = current;
if (!deployOnly) {
	repo = normalizeRepo(typeof args.repo === "string" ? args.repo : await ask("Which GitHub repository should this pipeline test? (owner/name)", current));
	if (!repo && !process.stdin.isTTY) fail("Pass the repository: npm run setup -- --repo <owner>/<name>");
	if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[\w.-]{1,100}$/.test(repo ?? "") || /\/\.{1,2}$/.test(repo)) {
		fail(`"${repo ?? ""}" is not a GitHub repository. Use the form owner/name, such as octocat/hello-world.`);
	}
	// Check the name before deploying, so a typo does not deploy a pipeline for the wrong repository.
	const found = await githubRepoStatus(repo);
	if (found.status === "missing") {
		const where = found.how === "gh" ? "with your GitHub login (gh)" : "on GitHub (private repositories look missing without a login)";
		console.warn(`⚠ ${repo} was not found ${where}. Check the spelling.`);
		if (process.stdin.isTTY && !/^y/i.test(await ask("Continue with this name anyway? (y/N)"))) {
			fail("Stopped before deploying. Run `npm run setup` again with the right owner/name.");
		}
	} else if (found.status === "ok") {
		console.log(dim(`Found ${repo} on GitHub.`));
	}
}
console.log(`Testing ${bold(repo)}`);
text = setValue(setValue(text, "GITHUB_REPO", repo), "repo", repo);
writeConfig(text);

// 3. Deploy
step(3, "Deploy");
const origin = await deploy();

// 4. Secrets that `credentials` in src/pipeline.ts use
const wanted = credentialSecrets();
let number = 4;
if (wanted.length) {
	step(number++, "Secrets for credentials in src/pipeline.ts");
	const list = jsonFrom((await wrangler(["secret", "list", "--format", "json"])).stdout);
	const existing = new Set(Array.isArray(list) ? list.map((secret) => secret.name) : []);
	for (const { name: secret, hosts } of wanted) {
		const forHosts = hosts.length ? ` for ${[...new Set(hosts)].join(", ")}` : "";
		if (existing.has(secret)) {
			console.log(`${secret} is set${forHosts}. To replace it, run \`npx wrangler secret put ${secret}\`.`);
			continue;
		}
		if (deployOnly || !process.stdin.isTTY) {
			console.warn(`⚠ ${secret} is not set${forHosts}. Steps that use it fail until you run \`npm run setup\` or \`npx wrangler secret put ${secret}\`.`);
			continue;
		}
		if (/^n/i.test(await ask(`${secret} is not set${forHosts}. Set it now? (Y/n)`))) {
			console.log(dim(`Skipped. Steps that use ${secret} fail until it is set.`));
			continue;
		}
		const value = await askHidden(`Paste the value for ${secret} (it is not shown), then press Enter:`);
		if (!value) {
			console.log(dim(`No value entered. Skipped ${secret}.`));
			continue;
		}
		const put = await wrangler(["secret", "put", secret], { input: value });
		if (put.code !== 0) fail(`Could not set ${secret}:\n${put.output.replaceAll(value, "[hidden]").trim()}`);
		console.log(`Set ${secret}. It stays on Cloudflare: runners never see it.`);
	}
}

// 5. Check the GitHub app can reach the repository
step(number, "Check access to GitHub");
const health = await waitForHealth(origin);
if (health.github !== 200) {
	const why =
		health.error === "not_installed"
			? "The app is not installed on it, or it does not exist"
			: health.github
				? `GitHub returned ${health.github}`
				: `The check failed: ${health.error}`;
	console.error(`\n✖ The Cloudflare GitHub app cannot reach ${repo}. ${why}.`);
	console.error(`  Check the name. If it is right:\n\n${APP_HELP}\n\nThen run \`npm run setup\` again.`);
	process.exit(1);
}
console.log(`The Cloudflare GitHub app can reach ${repo}.`);

const branch = health.defaultBranch ?? "main";
console.log(`\n${bold("✅ Your pipeline is ready.")} Start your first run:\n`);
const commands = [
	[`npm run ci -- --branch ${branch}`, `latest commit on ${branch}`],
	["npm run ci -- --pr <NUMBER>", "a pull request"],
];
const width = Math.max(...commands.map(([command]) => command.length)) + 4;
for (const [command, note] of commands) console.log(`  ${command.padEnd(width)}${dim(note)}`);
console.log(`\nThe result appears as GitHub checks named ci/... on the commit.`);
console.log(`To change what runs, edit src/pipeline.ts, then run \`npm run deploy\`.`);

function step(number, title) {
	console.log(`\n${bold(`${number}. ${title}`)}`);
}

function normalizeRepo(value) {
	return value
		?.trim()
		.replace(/^(https?:\/\/)?(www\.)?github\.com[/:]/, "")
		.replace(/^git@github\.com:/, "")
		.replace(/\.git$/, "")
		.replace(/\/+$/, "");
}

async function deploy() {
	let result;
	for (let attempt = 1; attempt <= 3; attempt++) {
		result = await wrangler(["deploy"], { show: true });
		// A brand-new Worker can briefly return "does not exist" right after its first upload.
		if (result.code === 0 || !/\b10007\b|does not exist/.test(result.output)) break;
		console.log(dim("Cloudflare is still creating the Worker. Trying again..."));
		await new Promise((resolve) => setTimeout(resolve, 5000));
	}
	if (result.code !== 0) {
		if (/scm|repositor|installation|github/i.test(result.output)) {
			fail(`Deploy failed. The Cloudflare GitHub app might not have access to ${repo}.\n\n${APP_HELP}\n\nThen run \`npm run setup\` again.`);
		}
		fail("Deploy failed. See the Wrangler output above.");
	}
	const url = result.output.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/)?.[0];
	if (!url) {
		fail(
			"Deployed, but Wrangler did not print a workers.dev URL. Setup checks GitHub access through it.\n" +
				"  In the Cloudflare dashboard, go to Workers & Pages, select your Worker, and turn on workers.dev\n" +
				"  under Settings > Domains & Routes. If your account has no workers.dev subdomain yet, choose one\n" +
				"  under Workers & Pages > Overview. Then run `npm run setup` again.",
		);
	}
	return url;
}

async function waitForHealth(origin) {
	let last = { github: 0, error: "no response" };
	for (let attempt = 1; attempt <= 12; attempt++) {
		try {
			const response = await fetch(`${origin}/health`, { headers: { "cache-control": "no-cache" } });
			last = response.ok ? await response.json() : { github: 0, error: `the Worker returned ${response.status}` };
			// Right after a deploy, the previous version can still answer for a few seconds.
			if (last.repo !== repo) {
				last = { github: 0, error: "the new version is not live yet" };
			} else if (last.github === 200) {
				return last;
			} else if ([401, 403, 404].includes(last.github)) {
				return last;
			}
		} catch (error) {
			last = { github: 0, error: error.cause?.code ?? error.message };
		}
		await new Promise((resolve) => setTimeout(resolve, 5000));
	}
	return last;
}
