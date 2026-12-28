#!/usr/bin/env node
// Names the failing step of a red Cloudflare Pages build where anyone can read it: the log itself sits
// behind the Cloudflare dashboard. Reads the deployment's stages + log through the API, then writes the
// failing step, the failing tests and the error lines as a "Cloudflare build log" check on the commit.
// Run by .github/workflows/pages-build-log.yml. Only matched lines are published, never the whole log.
//
// Usage: node scripts/pages-build-log.mjs <deployment id | Cloudflare dashboard URL>
// Env: CLOUDFLARE_API_TOKEN; GITHUB_TOKEN + GITHUB_REPOSITORY to write the check (else it only prints).
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ACCOUNT = 'f1868a071996e836eae6da2b65f37929'; // public: it is in every Cloudflare check link
const PROJECT = 'openmusic';
const MAX_LINES = 25;

/** The deployment id in a bare id, a branch name or a dashboard link; null when there is none.
 * @param {string | undefined} s */
export const deploymentId = (s) => /(?:^|\/)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(String(s ?? '').trim())?.[1] ?? null;

/** @param {string} s */
const clean = (s) => String(s).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trimEnd();
/** @param {string} s */
const redact = (s) => s.replace(/((?:token|secret|password|api[_-]?key)["']?\s*[=:]\s*)\S+/gi, '$1[redacted]').replace(/(bearer\s+)\S+/gi, '$1[redacted]');
/** @param {string[]} a */
const uniq = (a) => [...new Set(a)];

// First match wins: the most specific cause is printed before the generic "command failed" lines.
/** @type {[RegExp, string][]} */
const STEPS = [
	[/deploy gate: FAIL - pnpm test:gate/, 'pnpm test:gate'],
	[/deploy gate: FAIL|deploy_gate/, 'deploy gate (build output)'],
	[/ERR_PNPM|frozen-lockfile.*(fail|error)/i, 'pnpm install'],
	[/error during build|\[vite[^\]]*\].*error/i, 'vite build']
];
const ERROR_LINE = /^\s*(FAIL\s|❯ (src|scripts)\/\S+:\d+:\d+|×\s|AssertionError|\w*Error:|Test timed out|error during build)|deploy gate: FAIL|ERR_PNPM|ELIFECYCLE|^Failed:/;

/** @param {{name:string,status:string}[]} stages @param {string[]} rawLines */
export function failureReport(stages, rawLines) {
	const lines = rawLines.map(clean).filter(Boolean);
	const stage = stages.find((s) => s.status === 'failure')?.name ?? 'unknown';
	const step = STEPS.find(([re]) => lines.some((l) => re.test(l)))?.[1] ?? `Cloudflare stage "${stage}"`;
	const tests = uniq(lines.flatMap((l) => /^\s*FAIL\s+(.+)$/.exec(l)?.[1].trim() ?? []));
	const errors = uniq(lines.filter((l) => ERROR_LINE.test(l)));
	// Nothing recognised: the end of the log is where a build says why it stopped.
	const shown = (errors.length ? errors : lines.slice(-MAX_LINES)).slice(0, MAX_LINES).map(redact);
	const title = redact(`${step} failed${tests.length ? `: ${tests[0]}${tests.length > 1 ? ` (+${tests.length - 1} more)` : ''}` : ''}`).slice(0, 250);
	return { step, stage, tests, title, summary: `**Failing step:** ${step} (Cloudflare stage: ${stage})\n\n\`\`\`\n${shown.join('\n').replaceAll('```', "'''")}\n\`\`\`\n` };
}

/** @param {string} url @param {RequestInit} init */
async function json(url, init) {
	const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
	if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).pathname}`);
	return res.json();
}

async function main() {
	const id = deploymentId(process.argv[2]);
	if (!id) throw new Error('no deployment id in the argument');
	const { CLOUDFLARE_API_TOKEN, GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY } = process.env;
	const api = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/pages/projects/${PROJECT}/deployments/${id}`;
	const headers = { authorization: `Bearer ${CLOUDFLARE_API_TOKEN}` };
	const [dep, log] = await Promise.all([json(api, { headers }), json(`${api}/history/logs?size=100000`, { headers })]);
	const lines = (log.result.data ?? []).map((/** @type {{ line: string }} */ l) => l.line);
	const report = failureReport(dep.result.stages ?? [], lines);
	// Without `size` the API returns only the first part of a long log, and the failure is at its end.
	const missing = (log.result.total ?? 0) - lines.length;
	report.summary += `\n${lines.length} log lines read${missing > 0 ? `, ${missing} missing: the cause may be in the missing part` : ''}.\n`;
	const sha = dep.result.deployment_trigger?.metadata?.commit_hash;
	console.log(`${report.title}\ncommit ${sha}\n\n${report.summary}`);
	if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `## ${report.title}\n\nCommit ${sha}, deployment ${id}\n\n${report.summary}`);
	if (!GITHUB_TOKEN || !GITHUB_REPOSITORY) return;
	await json(`https://api.github.com/repos/${GITHUB_REPOSITORY}/check-runs`, {
		method: 'POST',
		headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
		body: JSON.stringify({ name: 'Cloudflare build log', head_sha: sha, status: 'completed', conclusion: 'failure', output: { title: report.title, summary: report.summary } })
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((e) => { console.error(`pages-build-log: ${e.message}`); process.exit(1); });
}
