// Repeated GitHub Actions vs Cloudflare CI runs on the synthetics projects.
//   node bench.mjs [--n 5] [--lanes 2] [project...]
// Per project, iteration 0..n: "change" = new commit touching one source file (GHA starts from the push,
// CF is triggered on the new SHA), then "rerun" = both systems again on that same SHA. Iteration 0 is a
// warm-up. Rows append to results.csv; raw run data goes to data/.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;
const ACCOUNT = "8c27781009621cb0d142d841bd33a911";
const TOUCH = {
	"cf-ticketing": ["packages/shared/src/domain.ts", "//"],
	"rust-logq": ["crates/logq-core/src/lib.rs", "//"],
	"turbo-shop": ["packages/core/src/index.ts", "//"],
	"go-taskq": ["internal/api/api.go", "//"],
	"py-feedhub": ["src/feedhub/__init__.py", "#"],
	"kt-ledger": ["ledger-domain/src/main/kotlin/dev/ktledger/domain/Ids.kt", "//"],
	"expo-habits": ["src/domain/habit.ts", "//"],
	"compose-chat": ["services/gateway/src/app.ts", "//"],
};
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? Number(args[args.indexOf(k) + 1]) : d);
const N = opt("--n", 5);
const LANES = opt("--lanes", 2);
const projects = args.filter((a, i) => !a.startsWith("--") && !["--n", "--lanes", "--from"].includes(args[i - 1]));
const queue = projects.length ? projects : Object.keys(TOUCH);

mkdirSync(`${ROOT}bench/data`, { recursive: true });
const CSV = `${ROOT}bench/results.csv`;
if (!existsSync(CSV)) writeFileSync(CSV, "project,scenario,iter,system,sha,id,wall_s,queue_s,ok,started_at\n");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, a, cwd) => execFileSync(cmd, a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, maxBuffer: 64 << 20 });
const t = (iso) => Date.parse(iso) / 1000;
const log = (p, ...m) => console.log(new Date().toISOString().slice(11, 19), p.padEnd(13), ...m);
const repo = (p) => `tomashobza/synth-${p}`;

async function retry(fn, tries = 4) {
	for (let i = 0; ; i++) {
		try {
			return fn();
		} catch (e) {
			if (i >= tries) throw e;
			await sleep(5000 * (i + 1));
		}
	}
}

function touch(p, iter) {
	const [file, c] = TOUCH[p];
	const dir = `${ROOT}projects/${p}`;
	const path = `${dir}/${file}`;
	const lines = readFileSync(path, "utf8").replace(/\n$/, "").split("\n");
	const mark = `${c} bench: ${Date.now()}`;
	if (lines.at(-1).startsWith(`${c} bench: `)) lines.pop();
	// note: gofmt wants a blank line between the last declaration and a trailing comment
	if (lines.at(-1) !== "") lines.push("");
	lines.push(mark);
	writeFileSync(path, lines.join("\n") + "\n");
	sh("git", ["commit", "-qam", `bench: touch ${file} (${iter})`], dir);
	for (let i = 0; ; i++) {
		try {
			sh("git", ["push", "-q", "origin", "HEAD:main"], dir);
			break;
		} catch (e) {
			if (i >= 4) throw e;
			execFileSync("sleep", [String(10 * (i + 1))]);
		}
	}
	return sh("git", ["rev-parse", "HEAD"], dir).trim();
}

async function ghaRun(p, sha, event, since) {
	for (let i = 0; i < 60; i++) {
		let runs = [];
		try {
			runs = JSON.parse(sh("gh", ["run", "list", "-R", repo(p), "-c", sha, "-e", event, "--json", "databaseId,createdAt", "-L", "10"]));
		} catch {}
		const run = runs.find((r) => t(r.createdAt) >= since - 5);
		if (run) return run.databaseId;
		await sleep(5000);
	}
	throw new Error("GHA run never appeared");
}

async function ghaWait(p, id) {
	for (let i = 0; i < 240; i++) {
		let run;
		try {
			run = JSON.parse(sh("gh", ["api", `repos/${repo(p)}/actions/runs/${id}`]));
		} catch {
			await sleep(10000);
			continue;
		}
		if (run.status === "completed") {
			const jobs = JSON.parse(sh("gh", ["api", `repos/${repo(p)}/actions/runs/${id}/attempts/${run.run_attempt}/jobs?per_page=100`])).jobs;
			writeFileSync(`${ROOT}bench/data/gha-${id}-${run.run_attempt}.json`, JSON.stringify({ run, jobs: { jobs } }));
			const end = Math.max(...jobs.map((j) => t(j.completed_at)));
			const firstJob = Math.min(...jobs.map((j) => t(j.started_at)));
			return { wall: end - t(run.run_started_at), queue: firstJob - t(run.run_started_at), ok: run.conclusion === "success", started: run.run_started_at };
		}
		await sleep(10000);
	}
	throw new Error("GHA run timed out");
}

function cfTrigger(p, sha, wf = `synth-${p}-ci`) {
	const out = sh("npx", ["wrangler", "workflows", "trigger", wf, JSON.stringify({ sha })], `${ROOT}cf-ci/${p}`);
	return out.match(/\b(cf_[0-9a-f]{20,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/)[1];
}

async function cfWait(p, id, wf = `synth-${p}-ci`) {
	for (let i = 0; i < 240; i++) {
		await sleep(10000);
		let d;
		try {
			d = JSON.parse(sh("npx", ["wrangler", "workflows", "instances", "describe", wf, id, "--json"], `${ROOT}cf-ci/${p}`));
		} catch {
			continue;
		}
		if (["complete", "errored", "terminated"].includes(d.status)) {
			writeFileSync(`${ROOT}bench/data/cf-${id}.json`, JSON.stringify(d));
			const fin = d.steps.find((s) => s.name?.startsWith("finish cf/summary"));
			const end = fin?.end ? t(fin.end) : t(d.end);
			return { wall: end - t(d.queued), queue: t(d.start) - t(d.queued), ok: d.status === "complete" && d.output?.conclusion === "passed", started: d.queued };
		}
	}
	throw new Error("CF run timed out");
}

function record(p, scenario, iter, system, sha, id, r) {
	appendFileSync(CSV, [p, scenario, iter, system, sha.slice(0, 7), id, r.wall.toFixed(1), r.queue.toFixed(1), r.ok, r.started].join(",") + "\n");
	log(p, `${scenario}#${iter}`, system.padEnd(3), `${r.wall.toFixed(0)}s`, r.ok ? "" : "FAILED");
}

async function both(p, scenario, iter, sha, ghaStart) {
	const since = Date.now() / 1000;
	const cfId = await retry(() => cfTrigger(p, sha));
	const ghaId = await ghaStart(since);
	const [g, c] = await Promise.all([ghaWait(p, ghaId), cfWait(p, cfId)]);
	record(p, scenario, iter, "gha", sha, ghaId, g);
	record(p, scenario, iter, "cf", sha, cfId, c);
}

// Empty caches on both: GHA by deleting the repo's Actions caches, CF by a fresh copy of the same pipeline
// under a new workflow name (the step cache is scoped to the workflow).
async function cold(p, iter) {
	const dir = `${ROOT}cf-ci/${p}`;
	const wf = `synth-${p}-cold${iter}-${Date.now() % 100000}`;
	writeFileSync(`${dir}/wrangler.cold.jsonc`, readFileSync(`${dir}/wrangler.jsonc`, "utf8").replaceAll(`"synth-${p}-ci"`, `"${wf}"`));
	await retry(() => sh("npx", ["wrangler", "deploy", "-c", "wrangler.cold.jsonc"], dir));
	// note: triggering right after the deploy can fail with "Worker not found" while it propagates
	await sleep(20000);
	try { sh("gh", ["cache", "delete", "--all", "-R", repo(p)]); } catch {}
	const sha = sh("git", ["rev-parse", "HEAD"], `${ROOT}projects/${p}`).trim();
	const since = Date.now() / 1000;
	const cfId = await retry(() => cfTrigger(p, sha, wf));
	sh("gh", ["workflow", "run", "ci.yml", "-R", repo(p), "--ref", "main"]);
	const ghaId = await ghaRun(p, sha, "workflow_dispatch", since);
	const [g, c] = await Promise.all([ghaWait(p, ghaId), cfWait(p, cfId, wf)]);
	record(p, "cold", iter, "gha", sha, ghaId, g);
	record(p, "cold", iter, "cf", sha, cfId, c);
	try { sh("npx", ["wrangler", "delete", "-c", "wrangler.cold.jsonc", "--force"], dir); } catch {}
}

async function project(p) {
	if (args.includes("--cold")) {
		for (let iter = opt("--from", 1); iter < opt("--from", 1) + N; iter++) {
			try {
				await cold(p, iter);
			} catch (e) {
				log(p, `cold ${iter} error:`, String(e.message ?? e).slice(0, 300));
			}
		}
		return;
	}
	if (["go-taskq", "py-feedhub"].includes(p)) {
		while (!existsSync(`${ROOT}.agent-results/${p}.docker-done`)) await sleep(30000);
	}
	for (let iter = 0; iter <= N; iter++) {
		try {
			const since = Date.now() / 1000;
			const sha = touch(p, iter);
			await both(p, "change", iter, sha, () => ghaRun(p, sha, "push", since));
			await both(p, "rerun", iter, sha, async (s) => {
				sh("gh", ["workflow", "run", "ci.yml", "-R", repo(p), "--ref", "main"]);
				return ghaRun(p, sha, "workflow_dispatch", s);
			});
		} catch (e) {
			log(p, `iter ${iter} error:`, String(e.message ?? e).slice(0, 300));
		}
	}
}

const pool = [...queue];
await Promise.all(
	Array.from({ length: LANES }, async () => {
		while (pool.length) await project(pool.shift());
	}),
);
log("all", "done");
