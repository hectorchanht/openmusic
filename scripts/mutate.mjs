#!/usr/bin/env node
// Mutation check: does a guard test really guard? Breaks the product code one line at a time and
// runs the tests, to show which breaks they do not see.
//
//   node scripts/mutate.mjs scripts/mutations/cover-heal.json          all of them, a few minutes
//   node scripts/mutate.mjs scripts/mutations/cover-heal.json tunnel   only names containing "tunnel"
//
//   killed     the tests failed, as they should
//   SURVIVED   the tests stayed green on broken code: add a test, then run it again
//   no effect  the break changes no behaviour; the reason is in the file
//   STALE      the code has moved on: update `from` in the file
//
// Exits 1 on SURVIVED or STALE. Refuses to start when the tests already fail (every result would be
// false) or when a file it rewrites has uncommitted changes. Puts each file back after each run. Use
// a worktree, and run no other tests there at the same time.
//
// For another guard, add scripts/mutations/<name>.json: `filter` (vitest -t), `tests` (files), and
// `mutations` with `name`, `file`, `from` (text that occurs exactly once), `to`, and `equivalent` (a
// reason) for a break that has no effect. Write one mutation for each promise the rule makes.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const [spec, ...only] = process.argv.slice(2);
if (!spec) {
	console.error('usage: node scripts/mutate.mjs <mutations.json> [part of a mutation name ...]');
	process.exit(2);
}
const { filter, tests, mutations } = JSON.parse(readFileSync(spec, 'utf8'));
const files = [...new Set(mutations.map((m) => m.file))];
const dirty = spawnSync('git', ['status', '--porcelain', '--', ...files], { encoding: 'utf8' });
if (dirty.status !== 0 || dirty.stdout.trim()) {
	console.error(`commit these files first, this script rewrites them:\n${dirty.stdout}${dirty.stderr}`);
	process.exit(2);
}
const run = () => spawnSync('npx', ['vitest', '--run', '-t', filter, ...tests], { encoding: 'utf8' });

const base = run();
if (base.status !== 0) {
	console.error(`the tests fail on unbroken code, so every result would be false:\n${base.stdout.slice(-3000)}`);
	process.exit(2);
}

let current = null; // the file being broken, put back on every way out
const restore = () => {
	if (current) writeFileSync(current.file, current.source);
	current = null;
};
process.on('exit', restore);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));

let bad = 0;
for (const { name, file, from, to, equivalent } of mutations) {
	if (only.length && !only.some((o) => name.includes(o))) continue;
	const source = readFileSync(file, 'utf8');
	const hits = source.split(from).length - 1;
	if (hits !== 1) {
		console.log(`STALE     ${name}: "from" matches ${hits} times in ${file}`);
		bad++;
		continue;
	}
	current = { file, source };
	writeFileSync(file, source.replace(from, () => to));
	const r = run();
	restore();
	if (r.signal || r.error) process.exit(130);
	if (r.status !== 0) console.log(`killed    ${name}`);
	else if (equivalent) console.log(`no effect ${name}: ${equivalent}`);
	else {
		console.log(`SURVIVED  ${name}`);
		bad++;
	}
}
process.exit(bad ? 1 : 0);
