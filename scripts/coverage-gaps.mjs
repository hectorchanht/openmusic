#!/usr/bin/env node
// Coverage gap list: runs the full suite and prints the files with the most lines no test runs.
// This is the first step of a coverage cycle. The second is `scripts/mutate.mjs`, which shows
// whether the tests that do run a line would notice when it breaks.
//
//   pnpm add -D @vitest/coverage-v8@<the vitest version in package.json>   (then restore package.json
//                                                                           and pnpm-lock.yaml)
//   node scripts/coverage-gaps.mjs [rows]      default 40 rows, about 4 minutes
//
// The suite runs as four parts side by side (three server shards, one client) and the parts are
// merged by line. Vitest's own merged figure counts functions another way: compare function figures
// only with this script. Exits 1 when a test fails or a part gives no report.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const rows = Number(process.argv[2] ?? 40);
if (!existsSync('node_modules/@vitest/coverage-v8')) {
	console.error('missing @vitest/coverage-v8: see the header of this script');
	process.exit(2);
}
const out = mkdtempSync(join(tmpdir(), 'coverage-gaps-'));
process.on('exit', () => rmSync(out, { recursive: true, force: true }));

const PARTS = {
	server1: ['--project', 'server', '--shard', '1/3', '--maxWorkers', '3'],
	server2: ['--project', 'server', '--shard', '2/3', '--maxWorkers', '3'],
	server3: ['--project', 'server', '--shard', '3/3', '--maxWorkers', '3'],
	client: ['--project', 'client', '--maxWorkers', '2']
};
const run = (name, args) =>
	new Promise((done) => {
		const p = spawn(
			process.execPath,
			[
				'node_modules/vitest/vitest.mjs', '--run', ...args,
				'--coverage.enabled', '--coverage.provider=v8', '--coverage.reporter=json', '--coverage.reportOnFailure',
				`--coverage.reportsDirectory=${join(out, name)}`,
				'--coverage.include=src/**/*.ts', '--coverage.exclude=src/**/*.test.ts',
				'--reporter=json', `--outputFile=${join(out, `${name}.json`)}`
			],
			{ stdio: 'ignore' }
		);
		p.on('close', done);
	});
await Promise.all(Object.entries(PARTS).map(([n, a]) => run(n, a)));

const total = { files: 0, passed: 0, failed: 0, skipped: 0 };
const files = new Map(); // path -> { lines: Map<line, hits>, fns: Map<name:line, hits> }
let bad = false;
for (const name of Object.keys(PARTS)) {
	const [report, cover] = [join(out, `${name}.json`), join(out, name, 'coverage-final.json')];
	if (!existsSync(report) || !existsSync(cover)) {
		console.error(`${name}: no report`);
		bad = true;
		continue;
	}
	const r = JSON.parse(readFileSync(report, 'utf8'));
	total.files += r.testResults.length;
	total.passed += r.numPassedTests;
	total.failed += r.numFailedTests;
	total.skipped += r.numPendingTests;
	for (const f of r.testResults) {
		if (f.status === 'passed') continue;
		bad = true;
		console.log(`FAIL ${relative('.', f.name)} ${f.message.split('\n')[0]}`);
		for (const t of f.assertionResults) if (t.status === 'failed') console.log(`     ${t.fullName}`);
	}
	for (const [path, c] of Object.entries(JSON.parse(readFileSync(cover, 'utf8')))) {
		const e = files.get(path) ?? { lines: new Map(), fns: new Map() };
		files.set(path, e);
		const add = (m, k, hits) => m.set(k, Math.max(m.get(k) ?? 0, hits));
		for (const [i, s] of Object.entries(c.statementMap)) add(e.lines, s.start.line, c.s[i]);
		for (const [i, f] of Object.entries(c.fnMap)) add(e.fns, `${f.name}:${f.loc.start.line}`, c.f[i]);
	}
}

const missed = (m) => [...m].filter(([, hits]) => !hits).map(([k]) => k);
const share = (key) => {
	const all = [...files.values()].reduce((n, e) => n + e[key].size, 0);
	const miss = [...files.values()].reduce((n, e) => n + missed(e[key]).length, 0);
	return `${all - miss}/${all} ${((100 * (all - miss)) / all).toFixed(2)}%`;
};
console.log(total, 'passed includes known-bug pins (it.fails)');
console.log(`lines ${share('lines')}, functions ${share('fns')}`);
[...files]
	.map(([path, e]) => ({ path, miss: missed(e.lines), all: e.lines.size, fns: missed(e.fns) }))
	.sort((a, b) => b.miss.length - a.miss.length)
	.slice(0, rows)
	.forEach((f) =>
		console.log(`${f.miss.length} of ${f.all}  ${relative('.', f.path)}  ${f.fns.filter((n) => !n.startsWith('(')).slice(0, 8).join(', ')}`)
	);
process.exitCode = bad ? 1 : 0;
