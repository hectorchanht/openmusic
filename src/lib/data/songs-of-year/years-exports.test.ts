import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// gapfinder 2026-12-05 (T8 dead code): every year file carried PACK_META_SOY_<year>_<cc> exports that
// nothing read — the registry loads only SOY_<year> / SOY_SOURCES_<year>, and the chart-source facts
// they repeated live in SOY_SOURCES_<year>. A year file exports exactly what the registry consumes,
// so a new unread export (a dead copy of a fact) fails here instead of shipping.
const dir = resolve(__dirname, 'years');

describe('songs-of-year year files export only what the registry reads', () => {
	const files = readdirSync(dir).filter((f) => /^\d{4}\.ts$/.test(f));
	it('has year files', () => {
		expect(files.length).toBeGreaterThan(0);
	});
	for (const f of files) {
		it(f, () => {
			const y = f.slice(0, 4);
			const src = readFileSync(resolve(dir, f), 'utf8');
			const names = [...src.matchAll(/^export\s+(?:const|let|function|type|interface)\s+(\w+)/gm)].map((m) => m[1]);
			expect(names.sort()).toEqual([`SOY_${y}`, `SOY_SOURCES_${y}`].sort());
		});
	}
});
