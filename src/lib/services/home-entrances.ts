// feat/home-audio-entrances (Hector 2026-12-23): the quick-entrance row at the
// top of home — Fans chart + every long-form audio family, one tap each.
//
// Why this exists: the fans/books shelves shipped 2026-12-14 but sat deep in the
// default order (fans 9th, books trio 17th–19th of 22), existing users' saved
// orders appended them at the very end, and an empty fetch hid the shelf (and
// its title) entirely — so the entrances were effectively undiscoverable and
// Hector asked for them again. The row is ALWAYS rendered (it needs no data),
// sits above the shelves, and every tile deep-links to the real destination
// with the state in the URL. The shelves themselves also moved up in the
// default order (defaults.ts) with a v4 migration for old-default installs.
//
// PURE module (no stores/$app/DOM) so the node Vitest gate can pin every
// destination. Genre seeds/labels mirror BOOK_GENRES in books-shelf.ts — that
// module imports the catalog client, so it cannot be imported here; the gate
// test asserts the two lists agree, so they cannot drift silently.
import type { TranslationKey } from '$lib/i18n';

export interface HomeEntrance {
	/** Stable id; the home page maps it to a Lucide icon. */
	id:
		| 'fans-chart'
		| 'audiobooks'
		| 'radio-drama'
		| 'storytelling'
		| 'podcast'
		| 'crosstalk'
		| 'kids-stories'
		| 'cantonese-opera';
	label: TranslationKey;
	/** In-app destination, state in the URL. Fixed paths only — no user input. */
	dest: string;
}

const booksDest = (q: string) => `/library?tab=books&genre=${encodeURIComponent(q)}`;

export const HOME_ENTRANCES: HomeEntrance[] = [
	{ id: 'fans-chart', label: 'home.fansChart', dest: '/charts/fans' },
	{ id: 'audiobooks', label: 'books.genreAudiobook', dest: booksDest('有声书') },
	{ id: 'radio-drama', label: 'books.genreDrama', dest: booksDest('广播剧') },
	{ id: 'storytelling', label: 'books.genreStorytelling', dest: booksDest('评书') },
	{ id: 'podcast', label: 'books.genrePodcast', dest: booksDest('播客') },
	{ id: 'crosstalk', label: 'books.genreCrosstalk', dest: booksDest('相声') },
	{ id: 'kids-stories', label: 'books.genreKidsStories', dest: booksDest('儿童故事') },
	// Cantonese opera is music, not chapters: the seed returns tracks but zero
	// grouped series, so the entrance lands on search (which runs the query on
	// mount from ?q=) instead of a Books genre that would render empty.
	{ id: 'cantonese-opera', label: 'home.cantoneseOpera', dest: `/search?q=${encodeURIComponent('粤剧')}` }
];
