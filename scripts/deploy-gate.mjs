#!/usr/bin/env node
// Dawn Deploy Gate for the OpenMusic build output (.svelte-kit/cloudflare).
// Runs the ONE shared gate (hectorchanht/dawn-test-kit deploy-gate/deploy_gate.py),
// fetched at a pinned commit - never a forked copy. Fails the build (exit 1) when
// the output carries a dotfile, a secret-pattern file or an internal *.md, so a
// failing set never reaches Cloudflare. Allowlists live in .deploy-gate.json.
//
// On a Cloudflare Pages build it first runs the regression gate (`pnpm test:gate`): a push to
// main deploys through that build alone, so a red gate must fail it. `pnpm deploy` and
// web-deploy run `pnpm test:gate` as their own step before the build, so it is not repeated there.
//
// When it runs: every Cloudflare Pages build (CF_PAGES=1), `pnpm deploy` and the
// web-deploy workflow (DEPLOY_GATE=1). A plain local `pnpm build` says it skipped.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATE_REF = 'cf362be0df66d31ddb45c5c866a1f1c0e8d63604';
export const GATE_URL = `https://raw.githubusercontent.com/hectorchanht/dawn-test-kit/${GATE_REF}/deploy-gate/deploy_gate.py`;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const setDir = join(root, '.svelte-kit', 'cloudflare');

if (!process.env.CF_PAGES && !process.env.DEPLOY_GATE) {
	console.log('deploy gate: skipped (local build). It runs on every Cloudflare build, `pnpm deploy` and web-deploy.');
	process.exit(0);
}
if (process.env.CF_PAGES) {
	const started = Date.now();
	const tests = spawnSync('pnpm', ['test:gate'], { cwd: root, stdio: 'inherit' });
	const secs = Math.round((Date.now() - started) / 1000);
	if (tests.status !== 0) {
		console.error(`deploy gate: FAIL - pnpm test:gate is red after ${secs}s (${tests.error?.message ?? `exit ${tests.status ?? tests.signal}`}); nothing deploys`);
		process.exit(tests.status || 1);
	}
	console.log(`deploy gate: pnpm test:gate passed in ${secs}s`);
}
if (!existsSync(setDir)) {
	console.error(`deploy gate: FAIL - build output ${setDir} missing`);
	process.exit(1);
}
let source;
try {
	const res = await fetch(GATE_URL, { signal: AbortSignal.timeout(30000) });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	source = await res.text();
} catch (e) {
	console.error(`deploy gate: FAIL - could not fetch the gate (${GATE_URL}): ${e.message}`);
	process.exit(1);
}
const gate = join(mkdtempSync(join(tmpdir(), 'deploy-gate-')), 'deploy_gate.py');
writeFileSync(gate, source);
try {
	execFileSync('python3', [gate, setDir, '--config', join(root, '.deploy-gate.json')], { stdio: 'inherit' });
} catch (e) {
	process.exit(typeof e.status === 'number' && e.status ? e.status : 1);
}
