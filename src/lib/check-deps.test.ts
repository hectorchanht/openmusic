// DEVDEPS-GATE (local-env-missing-devdeps-2026-12-13): `pnpm test:gate` runs scripts/check-deps.mjs
// first, so a checkout with a missing or stale dep fails naming the dep and the install command —
// not deep inside vitest ("Cannot find package 'happy-dom'"). Seeded cases MUST fail; the wiring
// case fails if test:gate stops running the preflight before vitest.
import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkDeps, lockVersions, satisfies } from '../../scripts/check-deps.mjs';
import setup, { preflight } from '../../scripts/vitest-deps-preflight.mjs';

// These tests start real node processes (2.5 s at load 35); the limit only stops a hang.
vi.setConfig({ testTimeout: 20_000 });

const ROOT = resolve(__dirname, '../..');
const SCRIPT = join(ROOT, 'scripts/check-deps.mjs');

function fixture(pkg: object, installed: Record<string, string>, lock = '') {
	const dir = mkdtempSync(join(tmpdir(), 'cdeps-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
	writeFileSync(join(dir, 'pnpm-lock.yaml'), lock);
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

	// openmusic-worktree-stale-shared-node-modules-2026-12-17: install == the lockfile, not just
	// "inside the package.json range" — a borrowed node_modules can satisfy ^x and still drift.
	const LOCK_V6 = [
		"lockfileVersion: '6.0'",
		'',
		'dependencies:',
		"  '@dawn-studio/zh-convert':",
		'    specifier: github:o/z#v0.8.2',
		'    version: github.com/o/z/cbfde68cf39270924f56d1630bdbf02935f54ff5',
		"  '@capacitor/app':",
		'    specifier: ^8.1.2',
		'    version: 8.1.2(@capacitor/core@8.5.2)',
		'',
		'devDependencies:',
		'  happy-dom:',
		'    specifier: ^20.0.0',
		'    version: 20.14.6',
		'',
		'packages:',
		'  /happy-dom@20.14.6:',
		'    resolution: {integrity: sha512-x}',
		''
	].join('\n');

	it('reads root resolved versions from a v6 lockfile (peer suffix stripped, git skipped)', () => {
		const v = lockVersions(LOCK_V6);
		expect(v.get('happy-dom')).toBe('20.14.6');
		expect(v.get('@capacitor/app')).toBe('8.1.2');
		expect(v.has('@dawn-studio/zh-convert')).toBe(false);
		expect(v.size).toBe(2);
	});

	it('reads the root importer of a v9 lockfile only', () => {
		const v9 = [
			"lockfileVersion: '9.0'",
			'importers:',
			'  .:',
			'    devDependencies:',
			'      vitest:',
			'        specifier: ^4.1.3',
			'        version: 4.1.8(happy-dom@20.14.6)',
			'  packages/other:',
			'    dependencies:',
			'      vitest:',
			'        specifier: 1.0.0',
			'        version: 1.0.0',
			'packages:',
			''
		].join('\n');
		expect([...lockVersions(v9)]).toEqual([['vitest', '4.1.8']]);
	});

	it('SEEDED: installed inside the range but off the lockfile fails as stale node_modules', () => {
		const dir = fixture({ devDependencies: { 'happy-dom': '^20.0.0' } }, { 'happy-dom': '20.1.0' }, LOCK_V6);
		expect(checkDeps(dir)).toEqual([
			{ name: 'happy-dom', kind: 'devDependency', spec: '^20.0.0', problem: 'stale', installed: '20.1.0', locked: '20.14.6' }
		]);
		const r = run(dir);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain('stale node_modules');
		expect(r.stderr).toContain('pnpm-lock.yaml pins 20.14.6 — run: pnpm install --frozen-lockfile');
	});

	it('the real repo lockfile parses to every semver dep in package.json', () => {
		const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
		const names = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
			.filter(([, spec]) => !String(spec).startsWith('github:'))
			.map(([n]) => n)
			.sort();
		expect([...lockVersions(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8')).keys()].sort()).toEqual(names);
	});

	it('WIRING: every vitest run (pnpm test, npx vitest run <file>) runs the preflight as globalSetup', () => {
		const cfg = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8');
		expect(cfg).toMatch(/globalSetup:\s*\[\s*'\.\/scripts\/vitest-deps-preflight\.mjs'\s*\]/);
	});

	it('SEEDED: the globalSetup preflight throws on the 0.5.0-vs-v0.8.2 borrowed node_modules case', () => {
		expect(() => setup()).not.toThrow(); // this checkout's own install is clean
		const dir = fixture(
			{ dependencies: { '@dawn-studio/zh-convert': 'github:o/z#v0.8.2' } },
			{ '@dawn-studio/zh-convert': '0.5.0' }
		);
		expect(() => preflight(dir)).toThrow(/stale node_modules — dependency "@dawn-studio\/zh-convert" is 0\.5\.0.*pnpm install --frozen-lockfile/);
	});
});
