// HOME-ENTRANCES-GATE (feat/home-audio-entrances, Hector 2026-12-23) — failing-if-broken
// pins for the home quick-entrance row: every entrance exists, in order, with a real
// in-app destination; the book-genre entrances agree with BOOK_GENRES (seeds + labels)
// so the row, the home shelves and the Books tab chips can never drift apart; and the
// fans + audio shelves sit in the prominent block of the default order, not buried.
import { describe, expect, it, vi } from 'vitest';

// books-shelf imports the catalog client; the gate only reads its genre table.
vi.mock('$lib/services/catalog', () => ({ searchAll: async () => ({ interleaved: [] }) }));

import { HOME_ENTRANCES } from './home-entrances';
import { BOOK_GENRES } from './books-shelf';
import { DEFAULT_SECTION_ORDER, HOME_SECTIONS } from './home-layout';

describe('HOME-ENTRANCES-GATE', () => {
	it('the row is fans chart + every audio family + Cantonese opera, in that order', () => {
		expect(HOME_ENTRANCES.map((e) => e.id)).toEqual([
			'fans-chart',
			'audiobooks',
			'radio-drama',
			'storytelling',
			'podcast',
			'crosstalk',
			'kids-stories',
			'cantonese-opera'
		]);
	});

	it('every destination is a fixed in-app path with its state in the URL', () => {
		const byId = Object.fromEntries(HOME_ENTRANCES.map((e) => [e.id, e.dest]));
		expect(byId['fans-chart']).toBe('/charts/fans');
		expect(byId['cantonese-opera']).toBe(`/search?q=${encodeURIComponent('粤剧')}`);
		for (const e of HOME_ENTRANCES) {
			expect(e.dest.startsWith('/')).toBe(true);
			expect(e.dest).not.toContain('http');
		}
	});

	it('book-genre entrances agree with BOOK_GENRES seeds and labels (no drift)', () => {
		for (const genre of BOOK_GENRES) {
			const entrance = HOME_ENTRANCES.find((e) => e.id === genre.id);
			expect(entrance, genre.id).toBeDefined();
			expect(entrance!.label).toBe(genre.label);
			expect(entrance!.dest).toBe(`/library?tab=books&genre=${encodeURIComponent(genre.q)}`);
		}
		// And every non-fans/opera entrance is a real book genre with a home section.
		for (const e of HOME_ENTRANCES) {
			if (e.id === 'fans-chart' || e.id === 'cantonese-opera') continue;
			expect(BOOK_GENRES.some((g) => g.id === e.id)).toBe(true);
			expect(HOME_SECTIONS).toContain(e.id);
		}
	});

	it('the fans + audio shelves are in the prominent block of the default order', () => {
		const at = (id: string) => DEFAULT_SECTION_ORDER.indexOf(id as never);
		// Right after the HK/USA/UK region run (chart-songs, regions), before the rest.
		expect(at('fans-chart')).toBe(at('regions') + 1);
		for (const genre of BOOK_GENRES) {
			expect(at(genre.id)).toBeGreaterThan(at('fans-chart'));
			expect(at(genre.id)).toBeLessThan(at('new-releases'));
		}
	});
});
