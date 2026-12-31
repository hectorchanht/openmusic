// conv-445 — PROGRESSIVE-PLAY-GATE, the caller seam (failing-if-broken).
//
// player.playFirstPlayable is the ONE list-starter primitive: it resolves only the song it starts
// (a dead one hands over to the next) and leaves the tail as lazy name stubs. Its behaviour is
// pinned in player.svelte.test.ts; this file pins that every list Play / Shuffle button actually
// goes through it. A page that drifts back to `playStub(list[0]…)` (one dead first song fails the
// whole list) or awaits a bulk resolve of the list before playing turns this red.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LIST_STARTERS = [
	'src/routes/(app)/album/[name]/+page.svelte',
	'src/routes/(app)/artist/[name]/albums/+page.svelte',
	'src/routes/(app)/charts/cantopop-2026/+page.svelte',
	'src/routes/(app)/charts/jpop-2026/+page.svelte',
	'src/routes/(app)/charts/kpop-2026/+page.svelte',
	'src/routes/(app)/charts/mandopop-2026/+page.svelte',
	'src/routes/(app)/charts/western-2026/+page.svelte',
	'src/routes/(app)/charts/songs-of-year/[year]/[country]/+page.svelte'
];

describe('PROGRESSIVE-PLAY-GATE callers — list starters route through playFirstPlayable (conv-445)', () => {
	for (const rel of LIST_STARTERS) {
		it(rel, () => {
			const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
			// Play AND Shuffle both start through the progressive primitive (the album and all-albums pages share one
			// startAlbum body for both, so one call there).
			const min = /\/albums?\//.test(rel) ? 1 : 2;
			expect(src.match(/player\.playFirstPlayable\(/g)?.length ?? 0).toBeGreaterThanOrEqual(min);
			// No list starter resolves its first song directly (the old single-shot path).
			expect(src).not.toMatch(/player\.playStub\(\s*\w+\[0\]/);
			// The queue install starts AT the song that played, so dead songs before it are dropped.
			expect(src).toMatch(/\.slice\(hit\.index\)/);
		});
	}
});
