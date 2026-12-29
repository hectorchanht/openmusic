import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';

// DOCS-DRIFT (config) — claims docs-drift.test.ts does not read: the CI Node version, and what the
// source adapters and the README say about which sources are searched by default. Found by the
// 2026-12-29 sweep. Same convention as docs-drift.test.ts: an exact list is today's known debt (a new
// entry is red, and so is a stale one), and `it.fails` turns red once fixed: make it a plain `it` then.
const read = (p: string) => readFileSync(p, 'utf-8');

describe('DOCS-DRIFT: CI toolchain', () => {
	// 400c193a (2026-11-30) made .nvmrc the single source for the Node version in CI.
	it('every workflow that sets up Node reads .nvmrc, bar the known one', () => {
		const dir = '.github/workflows';
		const usesNode = readdirSync(dir).filter((f) => /uses: actions\/setup-node@/.test(read(`${dir}/${f}`)));
		expect(usesNode.length).toBeGreaterThan(5);
		const pinned = usesNode.filter((f) => {
			const yml = read(`${dir}/${f}`);
			return /^\s*node-version:/m.test(yml) || !/^\s*node-version-file: \.nvmrc$/m.test(yml);
		});
		expect(pinned).toEqual(['yt-doctor.yml']);
	});
});

describe('DOCS-DRIFT: sources searched by default', () => {
	const DIR = 'src/lib/sources';
	const adapters = readdirSync(DIR)
		.filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
		.map((f) => ({ f, src: read(`${DIR}/${f}`) }))
		.map(({ f, src }) => ({ id: f.replace('.ts', ''), src, on: src.match(/^\tenabledByDefault: (true|false),/m)?.[1] }))
		.filter((a) => a.on !== undefined);
	const off = adapters.filter((a) => a.on === 'false').map((a) => a.id);

	it('no adapter comment says "on by default" while its flag is off, bar the known three', () => {
		expect(adapters.length).toBeGreaterThan(10);
		const lying = adapters.filter(
			(a) => a.on === 'false' && /\/\/.*(enabledByDefault: true|is enabledByDefault for SEARCH)/.test(a.src)
		);
		expect(lying.map((a) => a.id).sort()).toEqual(['bilibili', 'fivesing', 'jamendo']);
	});

	// "Search everything at once ... all in one go" names sources a new user's search never asks.
	it.fails.each(['README.md', 'README.en.md'])('%s: the "all in one go" list names only sources that are on', (README) => {
		const shown: Record<string, string> = { fivesing: '5sing', archive: 'Internet Archive' };
		const text = read(README);
		const at = text.indexOf('🔎');
		expect(at).toBeGreaterThan(-1);
		const claim = text.slice(at, text.indexOf('\n\n', at)).toLowerCase();
		expect(off.filter((id) => claim.includes((shown[id] ?? id).toLowerCase()))).toEqual([]);
	});
});
