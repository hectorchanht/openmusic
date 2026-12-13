#!/usr/bin/env node
// Dependency preflight (local-env-missing-devdeps-2026-12-13).
//
// A test run whose node_modules is missing or behind package.json fails deep inside vitest with
// "Cannot find package 'happy-dom'" or "findScriptLeaks is not a function" — red for a reason
// that has nothing to do with the code, so the red gets waved off. This runs BEFORE the tests
// and fails with the dep's name and the exact install command instead.
//
// It must work when node_modules is broken, so it imports nothing outside node:*.
//
// Checks every dependency + devDependency in package.json:
//   - installed at node_modules/<name>/package.json            (else: missing)
//   - `github:owner/repo#vX.Y.Z`: installed version == X.Y.Z    (else: stale)
//   - `X.Y.Z`, `^X.Y.Z`, `~X.Y.Z`: installed version satisfies  (else: stale)
//   Other specs (tags, ranges, workspace:) only need to be present.
//
// CLI: node scripts/check-deps.mjs [root]   exit 1 + one line per problem.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const VER = /^(\d+)\.(\d+)\.(\d+)/;

/** @param {string} v */
function parse(v) {
	const m = VER.exec(v);
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** @param {number[]} a @param {number[]} b */
function cmp(a, b) {
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return 0;
}

/**
 * Does `installed` satisfy `spec`? Returns null when the spec is not one this check reads.
 * @param {string} spec @param {string} installed @returns {boolean | null}
 */
export function satisfies(spec, installed) {
	const have = parse(installed);
	const git = /#v?(\d+\.\d+\.\d+)$/.exec(spec);
	if (git) return have ? cmp(have, /** @type {number[]} */ (parse(git[1]))) === 0 : false;
	const m = /^([\^~]?)(\d+\.\d+\.\d+)$/.exec(spec.trim());
	if (!m) return null;
	const want = /** @type {number[]} */ (parse(m[2]));
	if (!have || cmp(have, want) < 0) return false;
	if (m[1] === '') return cmp(have, want) === 0;
	if (m[1] === '~') return have[0] === want[0] && have[1] === want[1];
	// ^: same leftmost non-zero part
	if (want[0] > 0) return have[0] === want[0];
	if (want[1] > 0) return have[0] === 0 && have[1] === want[1];
	return cmp(have, want) === 0;
}

/** @param {string} root */
export function installCommand(root) {
	if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm install --frozen-lockfile';
	if (existsSync(join(root, 'yarn.lock'))) return 'yarn install --frozen-lockfile';
	return 'npm ci';
}

/**
 * @param {string} root
 * @returns {{ name: string, kind: 'dependency' | 'devDependency', spec: string, problem: 'missing' | 'stale', installed?: string }[]}
 */
export function checkDeps(root) {
	const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
	/** @type {ReturnType<typeof checkDeps>} */
	const out = [];
	for (const [field, kind] of /** @type {const} */ ([
		['dependencies', 'dependency'],
		['devDependencies', 'devDependency']
	])) {
		for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
			const file = join(root, 'node_modules', name, 'package.json');
			if (!existsSync(file)) {
				out.push({ name, kind, spec: String(spec), problem: 'missing' });
				continue;
			}
			const installed = String(JSON.parse(readFileSync(file, 'utf8')).version ?? '');
			if (satisfies(String(spec), installed) === false)
				out.push({ name, kind, spec: String(spec), problem: 'stale', installed });
		}
	}
	return out;
}

/** @param {ReturnType<typeof checkDeps>} problems @param {string} root */
export function formatProblems(problems, root) {
	const cmd = installCommand(root);
	return problems
		.map((p) =>
			p.problem === 'missing'
				? `check-deps: ${p.kind} "${p.name}" (${p.spec}) is not installed — run: ${cmd}`
				: `check-deps: ${p.kind} "${p.name}" is ${p.installed}, package.json wants ${p.spec} — run: ${cmd}`
		)
		.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const root = resolve(process.argv[2] ?? '.');
	const problems = checkDeps(root);
	if (problems.length) {
		console.error(formatProblems(problems, root));
		process.exit(1);
	}
	console.log('check-deps: OK');
}
