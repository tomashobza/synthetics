// Shared helpers for `npm run setup`, `npm run deploy`, `npm run ci`, and `npm run logs`.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

export const CONFIG = "wrangler.jsonc";
export const PLACEHOLDER_REPO = "<OWNER>/<REPO>";
export const APP_HELP = [
	"Give the Cloudflare GitHub app access to the repository:",
	"  1. In the Cloudflare dashboard, go to Workers & Pages and select any Worker.",
	"  2. Go to Settings > Builds and select Connect.",
	"  3. Select GitHub, install the app on the account that owns the repository,",
	"     and give it access to the repository.",
	"     Already installed? On GitHub, go to Settings > Applications >",
	"     Cloudflare Workers and Pages > Configure, and add the repository.",
].join("\n");

export const bold = (text) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[22m` : text);
export const dim = (text) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[22m` : text);

export function fail(message) {
	console.error(`\n✖ ${message}`);
	process.exit(1);
}

// Reads JSON with comments and trailing commas.
export function parseJsonc(text) {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (char === '"') {
			let j = i + 1;
			while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
			out += text.slice(i, j + 1);
			i = j;
		} else if (char === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			out += "\n";
		} else if (char === "/" && text[i + 1] === "*") {
			i = text.indexOf("*/", i + 2) + 1;
		} else {
			out += char;
		}
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export function readConfig() {
	let text;
	try {
		text = readFileSync(CONFIG, "utf8");
	} catch {
		fail(`No ${CONFIG} here. Run this from your pipeline project's folder.`);
	}
	return { text, json: parseJsonc(text) };
}

// Sets every `"key": "<value>"` in wrangler.jsonc, keeping comments and layout.
export function setValue(text, key, value) {
	const pattern = new RegExp(`("${key}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "g");
	if (!pattern.test(text)) throw new Error(`"${key}" not found in ${CONFIG}`);
	return text.replace(pattern, (_match, prefix) => `${prefix}${JSON.stringify(value)}`);
}

export function setAccountId(text, accountId) {
	if (/"account_id"\s*:/.test(text)) return setValue(text, "account_id", accountId);
	return text.replace(/^(\s*)("name"\s*:\s*"[^"]*",)$/m, `$1$2\n$1"account_id": ${JSON.stringify(accountId)},`);
}

export function writeConfig(text) {
	writeFileSync(CONFIG, text);
}

// Runs `npx wrangler <args>`. With `show`, output is printed as it arrives.
export function wrangler(args, { show = false, input, interactive = false } = {}) {
	return new Promise((resolve) => {
		const child = spawn("npx", ["--no-install", "wrangler", ...args], {
			stdio: interactive ? "inherit" : ["pipe", "pipe", "pipe"],
			shell: process.platform === "win32",
		});
		let output = "";
		let stdout = "";
		if (!interactive) {
			child.stdout.on("data", (chunk) => {
				stdout += chunk;
				output += chunk;
				if (show) process.stdout.write(chunk);
			});
			child.stderr.on("data", (chunk) => {
				output += chunk;
				if (show) process.stderr.write(chunk);
			});
			child.stdin.end(input ?? "");
		}
		child.on("close", (code) => resolve({ code, output: stripAnsi(output), stdout: stripAnsi(stdout) }));
	});
}

// Wrangler can print warnings before JSON output.
export function jsonFrom(text) {
	const start = text.search(/^[[{]/m);
	if (start === -1) return null;
	try {
		return JSON.parse(text.slice(start));
	} catch {
		return null;
	}
}

export function stripAnsi(text) {
	return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export async function ask(question, fallback) {
	if (!process.stdin.isTTY) return fallback ?? "";
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const answer = (await rl.question(`${question}${fallback ? dim(` (${fallback})`) : ""} `)).trim();
	rl.close();
	return answer || fallback || "";
}

export function parseArgs(argv) {
	const args = { _: [] };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!arg.startsWith("--")) {
			args._.push(arg);
			continue;
		}
		const [key, inline] = arg.slice(2).split("=", 2);
		if (inline !== undefined) args[key] = inline;
		else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) args[key] = argv[++i];
		else args[key] = true;
	}
	return args;
}

export function dashboardUrl(json, id) {
	const account = json.account_id || json.vars?.ACCOUNT_ID;
	const base = account
		? `https://dash.cloudflare.com/${account}/workers/workflows/${json.workflows[0].name}`
		: "https://dash.cloudflare.com/?to=/:account/workers/workflows";
	return id && account ? `${base}/instance/${id}` : base;
}

// Reads a value without showing it on screen. Returns "" when there is no terminal.
export function askHidden(question) {
	if (!process.stdin.isTTY) return Promise.resolve("");
	return new Promise((resolve) => {
		process.stdout.write(`${question} `);
		const stdin = process.stdin;
		let value = "";
		stdin.setRawMode(true);
		stdin.resume();
		stdin.setEncoding("utf8");
		const done = (result) => {
			stdin.setRawMode(false);
			stdin.pause();
			stdin.off("data", onData);
			process.stdout.write("\n");
			resolve(result);
		};
		const onData = (chunk) => {
			for (const char of chunk) {
				if (char === "\u0003") {
					done("");
					process.exit(130);
				} else if (char === "\r" || char === "\n" || char === "\u0004") {
					return done(value);
				} else if (char === "\u007f" || char === "\b") {
					value = value.slice(0, -1);
				} else if (char >= " ") {
					value += char;
				}
			}
		};
		stdin.on("data", onData);
	});
}

// Secret names used by `credentials` in src/pipeline.ts, ignoring commented-out examples.
export function credentialSecrets(file = "src/pipeline.ts") {
	let source;
	try {
		source = readFileSync(file, "utf8");
	} catch {
		return [];
	}
	const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
	const found = new Map();
	for (const match of code.matchAll(/\{[^{}]*\bsecret\s*:\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`][^{}]*\}/g)) {
		const host = /\bhost\s*:\s*["'`]([^"'`]+)["'`]/.exec(match[0])?.[1];
		found.set(match[1], [...(found.get(match[1]) ?? []), ...(host ? [host] : [])]);
	}
	return [...found].map(([name, hosts]) => ({ name, hosts }));
}

// Checks a GitHub repository name with `gh` if it is logged in, or GitHub's public API.
// Returns "ok", "missing" (not found, or private and not visible), or "unknown".
export async function githubRepoStatus(repo) {
	const viaGh = await new Promise((resolve) => {
		const child = spawn("gh", ["api", `repos/${repo}`, "--jq", ".full_name"], { stdio: ["ignore", "pipe", "pipe"] });
		let output = "";
		child.stdout.on("data", (chunk) => (output += chunk));
		child.stderr.on("data", (chunk) => (output += chunk));
		child.on("error", () => resolve("unknown"));
		child.on("close", (code) => resolve(code === 0 ? "ok" : /Not Found|HTTP 404/.test(output) ? "missing-gh" : "unknown"));
	});
	if (viaGh === "ok") return { status: "ok", how: "gh" };
	if (viaGh === "missing-gh") return { status: "missing", how: "gh" };
	try {
		const response = await fetch(`https://api.github.com/repos/${repo}`, {
			headers: { "user-agent": "cloudflare-ci-starter", accept: "application/vnd.github+json" },
			signal: AbortSignal.timeout(8000),
		});
		if (response.ok) return { status: "ok", how: "api" };
		if (response.status === 404) return { status: "missing", how: "api" };
	} catch {}
	return { status: "unknown", how: "" };
}
