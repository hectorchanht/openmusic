// conv-450 — COVER-SINGLETON-GATE (failing-if-broken). Hector, Dawn-App-Playbook §F: "the same song
// shows the same cover everywhere, and the latest one wins".
//
// Two real surfaces for ONE song, on two different source uids (a cross-source copy, the common case):
//   - HERO: the nowbar / Now Playing art — `player.displayCover` with the song as `player.current`.
//   - ROW:  any list row (search, library, Up Next, Related…) — `pickRowCover` fed the way every row
//           component feeds it (chosen → host → readCoverByUidOrName → its own lazyCover result →
//           track.cover), here with a STALE one-shot result and a stale seeded cover.
// The gate: both surfaces paint the SAME url in every state, and a newer cover written on either uid
// replaces the old one on BOTH. Real cover cache, real record store, real dead-url registry — only
// localStorage is swapped for an in-memory map. Red before conv-450: the hero ran its own ladder with
// a TrackRecord rung the rows never read, and only the rows dead-skipped the cache.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$app/environment', () => ({ browser: false }));

const memStore = new Map<string, string>();
vi.stubGlobal('localStorage', {
	get length() {
		return memStore.size;
	},
	clear: () => memStore.clear(),
	getItem: (k: string) => (memStore.has(k) ? (memStore.get(k) as string) : null),
	key: (i: number) => Array.from(memStore.keys())[i] ?? null,
	removeItem: (k: string) => void memStore.delete(k),
	setItem: (k: string, v: string) => void memStore.set(k, String(v))
} satisfies Storage);

import { player } from './player.svelte';
import { readChosenCover, readCoverByUidOrName, writeCoverBoth } from './cover-version.svelte';
import { pickRowCover } from '$lib/services/row-cover';
import { clearCoverCache } from '$lib/services/cover-cache';
import { recordTrackCoverCandidates } from '$lib/services/track-record';
import { __resetAllForeverStoresForTest } from '$lib/services/record-persist';
import { markCoverUrlDead, __resetDeadCoverUrls } from '$lib/services/dead-cover-urls';
import type { Track } from '$lib/sources/types';

const ARTIST = 'Singleton Artist';
const TITLE = 'Same Song';
const STALE_ROW_RESOLVED = 'https://img.example.com/row-one-shot-old.jpg';
const STALE_SEEDED = 'https://img.example.com/source-thumb-old.jpg';

function song(uid: string, cover: string | null): Track {
	const [source, songid] = uid.split(':');
	return {
		uid,
		source,
		songid,
		title: TITLE,
		artist: ARTIST,
		album: '',
		cover,
		audioUrl: null,
		lrc: null,
		lrcUrl: null,
		detailsLoaded: false
	} as unknown as Track;
}

const heroTrack = song('qq:2', null);
const rowTrack = song('kuwo:1', STALE_SEEDED);

/** The hero surface: what the nowbar / Now Playing paints for the current song. */
function hero(): string | null {
	return player.displayCover;
}
/** A row surface: the exact feed every row component passes to the shared ladder. */
function row(): string | null {
	const t = rowTrack;
	return pickRowCover(
		readChosenCover(t.uid, t.artist, t.title),
		undefined,
		STALE_ROW_RESOLVED,
		t.cover,
		readCoverByUidOrName(t.uid, t.artist, t.title)
	);
}

beforeEach(() => {
	memStore.clear();
	clearCoverCache();
	__resetAllForeverStoresForTest();
	__resetDeadCoverUrls();
	player.current = heroTrack;
	player.resolvedCover = null;
});

describe('COVER-SINGLETON-GATE — same song, same cover everywhere, latest wins (conv-450)', () => {
	it('a newer cover written on ANY uid replaces the old one on both surfaces', () => {
		writeCoverBoth(rowTrack.uid, ARTIST, TITLE, 'https://img.example.com/A.jpg');
		expect(hero()).toBe('https://img.example.com/A.jpg');
		expect(row()).toBe('https://img.example.com/A.jpg');

		// The newer cover lands through the OTHER copy of the song (the hero's uid).
		writeCoverBoth(heroTrack.uid, ARTIST, TITLE, 'https://img.example.com/B.jpg');
		expect(hero()).toBe('https://img.example.com/B.jpg');
		expect(row()).toBe('https://img.example.com/B.jpg');
	});

	it('cache lapsed, record still holds the art: both surfaces paint the record cover', () => {
		recordTrackCoverCandidates(ARTIST, TITLE, [{ url: 'https://img.example.com/R.jpg', source: 'deezer' }]);
		expect(hero()).toBe('https://img.example.com/R.jpg');
		expect(row()).toBe(hero());
	});

	it('a cached url proven dead is skipped by BOTH surfaces, not just the rows', () => {
		writeCoverBoth(heroTrack.uid, ARTIST, TITLE, 'https://img.example.com/DEAD.jpg');
		recordTrackCoverCandidates(ARTIST, TITLE, [{ url: 'https://img.example.com/R.jpg', source: 'deezer' }]);
		markCoverUrlDead('https://img.example.com/DEAD.jpg');
		// The name layer is dead; the uid layers are dead too (same url) → the record is the live answer.
		expect(hero()).toBe('https://img.example.com/R.jpg');
		expect(row()).toBe(hero());
	});

	it('after a newer write, the surfaces still agree with each other in every state', () => {
		recordTrackCoverCandidates(ARTIST, TITLE, [{ url: 'https://img.example.com/R.jpg', source: 'deezer' }]);
		writeCoverBoth(rowTrack.uid, ARTIST, TITLE, 'https://img.example.com/C.jpg');
		// The latest write (cache) beats the record on both.
		expect(hero()).toBe('https://img.example.com/C.jpg');
		expect(row()).toBe('https://img.example.com/C.jpg');
	});
});
