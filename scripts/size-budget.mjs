#!/usr/bin/env node
// Poteto size budget (Hector 2026-12-28, Dawn-Poteto-Standard): the build FAILS
// when the first download or the service-worker precache grows past budget.
// Measured on the real client output (.svelte-kit/output/client), gzip level 9.
//
// first-download = entry + root layout + app layout + home node static-import
// closure (what a cold visitor must fetch+parse before the home screen is
// interactive) + the three route stylesheets SvelteKit inlines into the HTML.
// precache = everything the SW install downloads (all client files minus the
// lazy-only exclusions in src/service-worker.ts: wasm, locale/dict chunks,
// /show, og images, 512 icons).
//
// Baseline 2026-12-28 before slimming: first 449.9 KB gz, precache 2372.9 KB gz.
// Budgets below are set just above the slimmed build (ratchet: lower them as
// the queue in docs/poteto-queue.md lands; never raise without Hector's call).
// The game standard is 200 KB first download; OpenMusic is a full player
// (queue/library/i18n/zh script lock) so its ratchet starts higher — the gate
// exists so it can only move down.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const BUDGETS = {
	firstDownloadGzKb: 370,
	precacheGzKb: 1200
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const client = join(root, '.svelte-kit', 'output', 'client');
const gzKb = (p) => gzipSync(readFileSync(p), { level: 9 }).length / 1024;

function walk(dir) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
	);
}

export function measure(clientDir = client) {
	const files = walk(clientDir);
	const rel = (p) => relative(clientDir, p);
	const find = (re) => files.filter((p) => re.test(rel(p)));

	// first-download static closure
	const seeds = find(/_app\/immutable\/(entry\/(start|app)\.|nodes\/(0|2|3)\.)[^/]+\.js$/);
	const seen = new Set();
	const stack = [...seeds];
	while (stack.length) {
		const p = stack.pop();
		if (seen.has(p)) continue;
		seen.add(p);
		const txt = readFileSync(p, 'utf8');
		for (const m of txt.matchAll(/(?:from|import)\s*["'](\.[^"']+)["']/g)) {
			const target = resolve(dirname(p), m[1]);
			if (existsSync(target)) stack.push(target);
		}
	}
	const css = find(/_app\/immutable\/assets\/(0|2|3)\.[^/]+\.css$/);
	const firstKb = [...seen, ...css].reduce((a, p) => a + gzKb(p), 0);

	const lazyOnly =
		/\.wasm$|\/chunks\/(locale-|dict\.)|^show\/|^og(-boost)?\.jpg$|^icons\/icon(-maskable)?-512\.png$|^service-worker\.js$/;
	const precache = files.filter((p) => !lazyOnly.test(rel(p)));
	const precacheKb = precache.reduce((a, p) => a + gzKb(p), 0);

	return { firstKb, firstFiles: seen.size, precacheKb, precacheFiles: precache.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	if (!existsSync(client)) {
		console.error('size budget: FAIL - client output missing (run vite build first)');
		process.exit(1);
	}
	const m = measure();
	console.log(
		`size budget: first download ${m.firstKb.toFixed(1)} KB gz (${m.firstFiles} js + inline css, budget ${BUDGETS.firstDownloadGzKb}) · ` +
			`SW precache ${m.precacheKb.toFixed(1)} KB gz (${m.precacheFiles} files, budget ${BUDGETS.precacheGzKb})`
	);
	let fail = false;
	if (m.firstKb > BUDGETS.firstDownloadGzKb) {
		console.error(`size budget: FAIL - first download ${m.firstKb.toFixed(1)} > ${BUDGETS.firstDownloadGzKb} KB gz. Lazy-load it or ask Hector to raise the ratchet.`);
		fail = true;
	}
	if (m.precacheKb > BUDGETS.precacheGzKb) {
		console.error(`size budget: FAIL - SW precache ${m.precacheKb.toFixed(1)} > ${BUDGETS.precacheGzKb} KB gz. Exclude lazy-only assets in src/service-worker.ts.`);
		fail = true;
	}
	if (fail) process.exit(1);
	console.log('size budget: PASS');
}
