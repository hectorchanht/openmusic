// DEVDEPS-GATE (local-env-missing-devdeps-2026-12-13): `pnpm test:gate` runs scripts/check-deps.mjs
// first, so a checkout with a missing or stale dep fails naming the dep and the install command —
// not deep inside vitest ("Cannot find package 'happy-dom'"). Seeded cases MUST fail; the wiring
// case fails if test:gate stops running the preflight before vitest.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkDeps, satisfies } from '../../scripts/check-deps.mjs';

const ROOT = resolve(__dirname, '../..');
const SCRIPT = join(ROOT, 'scripts/check-deps.mjs');

function fixture(pkg: object, installed: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), 'cdeps-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
	writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
	for (const [name, version] of Object.entries(installed)) {
		mkdirSync(join(dir, 'node_modules', name), { recursive: true });
		writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
	}
	return dir;
}

const run = (dir: string) => spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });

describe('DEVDEPS-GATE preflight', () => {
	it('passes when every declared dep is installed at a matching version', () => {
		const dir = fixture(
			{ dependencies: { a: '1.2.3', z: 'github:o/z#v0.8.2' }, devDependencies: { 'happy-dom': '^20.0.0' } },
			{ a: '1.2.3', z: '0.8.2', 'happy-dom': '20.14.6' }
		);
		expect(checkDeps(dir)).toEqual([]);
		const r = run(dir);
		expect(r.status).toBe(0);
	});

	it('SEEDED: a missing devDependency fails naming the dep and the install command', () => {
		const dir = fixture({ devDependencies: { 'happy-dom': '^20.0.0' } }, {});
		const r = run(dir);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain('"happy-dom"');
		expect(r.stderr).toContain('pnpm install --frozen-lockfile');
	});

	it('SEEDED: a git dep installed behind its tag fails as stale', () => {
		const dir = fixture({ dependencies: { '@dawn-studio/zh-convert': 'github:o/z#v0.8.2' } }, { '@dawn-studio/zh-convert': '0.5.0' });
		const r = run(dir);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/"@dawn-studio\/zh-convert" is 0\.5\.0, package\.json wants github:o\/z#v0\.8\.2/);
	});

	it('reads exact, caret and tilde specs', () => {
		expect(satisfies('1.2.3', '1.2.3')).toBe(true);
		expect(satisfies('1.2.3', '1.2.4')).toBe(false);
		expect(satisfies('^20.0.0', '20.14.6')).toBe(true);
		expect(satisfies('^20.0.0', '19.9.9')).toBe(false);
		expect(satisfies('^20.0.0', '21.0.0')).toBe(false);
		expect(satisfies('^0.2.1', '0.2.9')).toBe(true);
		expect(satisfies('^0.2.1', '0.3.0')).toBe(false);
		expect(satisfies('~1.2.0', '1.2.9')).toBe(true);
		expect(satisfies('~1.2.0', '1.3.0')).toBe(false);
		expect(satisfies('latest', '9.9.9')).toBe(null);
	});

	it('WIRING: test:gate runs the preflight before vitest', () => {
		const gate = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts['test:gate'] as string;
		expect(gate.startsWith('node scripts/check-deps.mjs && vitest')).toBe(true);
		expect(gate).toContain('DEVDEPS-GATE');
		expect(gate).toContain('src/lib/check-deps.test.ts');
	});
});
