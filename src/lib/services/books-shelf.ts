// quick-261214-books-home (Hector 2026-12-14): home entrances for the long-form
// resources — Audiobooks / Radio drama / Storytelling shelves on the home page,
// like the other important shelves. Content = series tiles from the EXISTING
// scoped discovery (same genre seeds + groupSeries as the Books tab Discover),
// never raw scattered chapters. Last good shelf persists per genre so it renders
// stale-but-honest offline. Tap-through lands on /library?tab=books&genre=<q>
// (the re-entrance: Continue/resume lives there).
//
// feat/home-audio-entrances (Hector 2026-12-23, more home entrances for all the
// audio stuff): the set is completed with Podcast / Crosstalk / Kids' stories —
// each seed verified live 2026-12-23 to return real grouped series through
// groupSeries (Kuwo alone: 3 podcast series, a 3-chapter crosstalk collection,
// a 23-chapter kids' series; Kugou totals 480 each). Cantonese opera is
// deliberately NOT a book genre: its seed returns 30 tracks but ZERO grouped
// series (songs, not chapters) — it gets a home entrance tile to /search
// instead (home-entrances.ts), never an empty shelf.
import { searchAll } from '$lib/services/catalog';
import { groupSeries } from '$lib/services/book-chapters';
import type { TranslationKey } from '$lib/i18n';

export type BookGenreId =
	| 'audiobooks'
	| 'radio-drama'
	| 'storytelling'
	| 'podcast'
	| 'crosstalk'
	| 'kids-stories';

export interface BookGenre {
	id: BookGenreId;
	/** Search seed in the catalogues' own language (BooksList GENRES derives from this). */
	q: string;
	label: TranslationKey;
}

export const BOOK_GENRES: BookGenre[] = [
	{ id: 'audiobooks', q: '有声书', label: 'books.genreAudiobook' },
	{ id: 'radio-drama', q: '广播剧', label: 'books.genreDrama' },
	{ id: 'storytelling', q: '评书', label: 'books.genreStorytelling' },
	{ id: 'podcast', q: '播客', label: 'books.genrePodcast' },
	{ id: 'crosstalk', q: '相声', label: 'books.genreCrosstalk' },
	{ id: 'kids-stories', q: '儿童故事', label: 'books.genreKidsStories' }
];

export interface BookShelfSeries {
	key: string;
	name: string;
	narrator: string;
	cover: string | null;
}

const storeKey = (id: BookGenreId) => `openmusic:books-shelf:${id}:v1`;

export function readCachedBookShelf(id: BookGenreId): BookShelfSeries[] {
	try {
		const raw = localStorage.getItem(storeKey(id));
		if (!raw) return [];
		const parsed = JSON.parse(raw) as BookShelfSeries[];
		return Array.isArray(parsed) ? parsed.filter((s) => s && typeof s.name === 'string') : [];
	} catch {
		return [];
	}
}

/** Fetch one genre shelf (series tiles, deduped by groupSeries); empty/failure
 *  falls back to the last cached shelf so offline never blanks the entrance. */
export async function fetchBookShelf(genre: BookGenre): Promise<BookShelfSeries[]> {
	try {
		const r = await searchAll(genre.q);
		const series = groupSeries(r.interleaved).map((s) => ({
			key: s.key,
			name: s.name,
			narrator: s.narrator,
			cover: s.chapters.find((c) => c.cover)?.cover ?? null
		}));
		if (series.length) {
			try {
				localStorage.setItem(storeKey(genre.id), JSON.stringify(series));
			} catch {
				/* quota — non-fatal */
			}
			return series;
		}
	} catch {
		/* fall through to cache */
	}
	return readCachedBookShelf(genre.id);
}
