// `npm run ci`: starts a run, prints where to follow it, and waits for the result.
//
//   npm run ci -- --pr 12          the latest commit of pull request 12
//   npm run ci -- --branch main    the latest commit on a branch
//   npm run ci -- --sha <SHA>      one commit (the full 40-character SHA)
//   add --no-wait to return as soon as the run starts
//
// `npm run logs`: shows the steps of a run, with the end of each log.
//
//   npm run logs                   the latest run
//   npm run logs -- <RUN_ID>
import { PLACEHOLDER_REPO, bold, dashboardUrl, dim, fail, jsonFrom, parseArgs, readConfig, wrangler } from "./lib.mjs";

const args = parseArgs(process.argv.slice(2));
const { json } = readConfig();
const workflow = json.workflows?.[0]?.name;
const repo = json.vars?.GITHUB_REPO;
if (!repo || repo === PLACEHOLDER_REPO) fail("This pipeline is not connected to a repository yet. Run `npm run setup` first.");

if (args.logs) {
	const id = args._[0] ?? (typeof args.logs === "string" ? args.logs : "latest");
	const run = await describe(id);
	if (!run) fail(`No run ${id}. List runs with: npx wrangler workflows instances list ${workflow}`);
	printRun(run);
	process.exit(0);
}

let params;
let target;
let checksUrl;
if (args.pr !== undefined) {
	const pr = Number(String(args.pr).replace(/^#/, ""));
	if (!Number.isInteger(pr) || pr <= 0) fail("Pass a pull request number: npm run ci -- --pr 12");
	params = { mr: pr };
	target = `pull request #${pr}`;
	checksUrl = `https://github.com/${repo}/pull/${pr}/checks`;
} else if (typeof args.sha === "string") {
	if (!/^[0-9a-f]{40}$/.test(args.sha)) fail("Pass the full 40-character SHA, from `git rev-parse HEAD`.");
	params = { sha: args.sha };
	target = `commit ${args.sha.slice(0, 7)}`;
	checksUrl = `https://github.com/${repo}/commit/${args.sha}`;
} else if (typeof args.branch === "string" || typeof args.ref === "string") {
	const ref = args.branch ?? args.ref;
	params = { ref };
	target = `the latest commit on ${ref}`;
	checksUrl = `https://github.com/${repo}/commits/${ref}`;
} else {
	fail("Say what to test:\n  npm run ci -- --pr <NUMBER>\n  npm run ci -- --branch <NAME>\n  npm run ci -- --sha <FULL_SHA>");
}

const trigger = await wrangler(["workflows", "trigger", workflow, JSON.stringify(params)]);
const id = trigger.output.match(/\b(cf_[0-9a-f]{20,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/)?.[1];
if (trigger.code !== 0 || !id) {
	if (/not found|does not exist|10007/i.test(trigger.output)) {
		fail(`No pipeline named ${workflow} on your account. Run \`npm run setup\` first.\n\n${trigger.output.trim()}`);
	}
	fail(`Could not start a run:\n${trigger.output.trim()}`);
}

console.log(`${bold("Started run")} ${id} on ${target} of ${repo}.\n`);
console.log(`  GitHub checks  ${checksUrl}`);
console.log(`  Dashboard      ${dashboardUrl(json, id)}`);
console.log(`  Steps and logs npm run logs -- ${id}`);

if (args.wait === false || args["no-wait"]) process.exit(0);

console.log(dim("\nWaiting for the result. Press Ctrl+C to stop waiting. The run keeps going.\n"));
const seen = new Set();
const started = Date.now();
while (true) {
	await new Promise((resolve) => setTimeout(resolve, 8000));
	const run = await describe(id);
	if (!run) continue;
	for (const { check, done, result } of checks(run)) {
		const key = `${check}:${done}`;
		if (seen.has(key)) continue;
		seen.add(key);
		console.log(done ? `  ${line(check, result)}` : `  … ${check}`);
	}
	if (["complete", "errored", "terminated"].includes(run.status)) {
		const output = parse(run.output);
		const passed = run.status === "complete" && run.output?.conclusion !== "failed";
		console.log(`\n${passed ? "✅ CI passed" : "❌ CI failed"} in ${Math.round((Date.now() - started) / 1000)}s${passed ? "" : `: ${errorText(run)}`}`);
		console.log(`  ${checksUrl}`);
		if (output?.sha && params.mr) console.log(dim(`  commit ${output.sha}`));
		process.exit(passed ? 0 : 1);
	}
}

async function describe(id) {
	const result = await wrangler(["workflows", "instances", "describe", workflow, id, "--json"]);
	return jsonFrom(result.stdout);
}

// One entry per GitHub check, from the pipeline's `start ci/...` and `finish ci/...` steps.
function checks(run) {
	const list = [];
	for (const step of run.steps ?? []) {
		const match = /^(start|finish|skip|cancel) (cf\/[^\s]+)-\d+$/.exec(step.name ?? "");
		if (!match || match[2] === "cf/summary" || !step.end) continue;
		const [, kind, check] = match;
		if (kind === "start") list.push({ check, done: false });
		else list.push({ check, done: true, result: kind === "finish" ? parse(step.output) : { result: kind === "skip" ? "skipped" : "cancelled" } });
	}
	return list;
}

function line(check, result) {
	const mark = { passed: "✓", skipped: "–", cancelled: "–" }[result?.result] ?? "✗";
	const details = [result?.cached ? "reused from cache" : result?.seconds !== undefined ? `${result.seconds}s` : "", result?.result && result.result !== "passed" ? result.result : "", result?.exitCode ? `exit ${result.exitCode}` : ""].filter(Boolean).join(", ");
	const why = result?.why && !result?.cached ? `\n      ${result.why}` : "";
	return `${mark} ${check} ${dim(details)}${why}`;
}

function parse(value) {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function errorText(run) {
	const error = run.error;
	return (typeof error === "string" ? error : error?.message ?? JSON.stringify(error ?? run.status)).replace(/^Error: /, "");
}

function printRun(run) {
	const output = parse(run.output);
	console.log(`${bold("Run")} ${run.id}  ${run.status}  ${dim(run.start ?? run.queued ?? "")}`);
	if (run.params) console.log(dim(`  ${JSON.stringify(run.params)}${output?.sha ? `  commit ${output.sha}` : ""}`));
	console.log(`  Dashboard  ${dashboardUrl(json, run.id)}\n`);
	const done = new Set();
	for (const { check, done: finished, result } of checks(run)) {
		if (!finished) continue;
		done.add(check);
		console.log(`  ${line(check, result)}`);
		if (result?.tail && result.result !== "passed") {
			for (const text of result.tail.split("\n")) console.log(dim(`      │ ${text}`));
		}
	}
	for (const { check, done: finished } of checks(run)) {
		if (!finished && !done.has(check)) console.log(`  … ${check} ${dim("running")}`);
	}
	if (run.error) console.log(`\n  ${run.status}: ${errorText(run)}`);
	// Failed commands are already shown with their check. Show other failed steps.
	const failedSteps = (run.steps ?? []).filter(
		(step) => step.success === false && !/Command exited with code/.test(step.attempts?.at(-1)?.error?.message ?? ""),
	);
	for (const step of failedSteps) {
		const error = step.attempts?.at(-1)?.error;
		console.log(`  ✗ step "${step.name.replace(/-\d+$/, "")}" failed${error ? `: ${String(error.message ?? JSON.stringify(error)).slice(0, 300)}` : ""}`);
	}
	console.log(dim(`\nThe GitHub checks have the last 60 lines of each step's log.`));
}
