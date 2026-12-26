// openmusic-academy-tap-to-define — "Hear it": put the listener's ear on the word.
//
// The song playing now wins when it has that part; else the word's example song plays and, once its
// lyrics and length are in, jumps to the part. 🔴 CLIENT-ONLY: imports the player store.
import { KNOWN_SONGS, getTerm, type KnownSong, type TermId } from '$lib/data/glossary';
import { knownSong, sectionToHear, songSections, type SongSection } from '$lib/services/song-sections';
import { lineSeekFraction, reorderPairs, splitParenLines } from '$lib/services/lrc';
import { parseLyrics } from '$lib/stores/lyric-script.svelte';
import { readLyrics } from '$lib/stores/lyric-pins.svelte';
import { getEffectiveLyricOffset } from '$lib/stores/lyric-offset.svelte';
import { player } from '$lib/stores/player.svelte';

/** Reactive: the labelled parts of the current song. `as` = the song we asked for, when the copy
 *  that came back spells its artist another way. */
export function currentSections(as?: KnownSong): SongSection[] {
	const track = player.current;
	const src = readLyrics(track);
	if (!track || !src) return [];
	return songSections(splitParenLines(reorderPairs(parseLyrics(src))), player.duration, as ?? track);
}

export const exampleSong = (id: TermId): KnownSong => KNOWN_SONGS[getTerm(id).example.song];

/** Reactive: does the song playing now contain this part? */
export const inCurrentSong = (id: TermId): boolean => currentSections().some((s) => s.id === id);

function seekTo(s: SongSection): boolean {
	const frac = lineSeekFraction(s.time, player.duration, getEffectiveLyricOffset(player.current?.uid));
	if (frac === null) return false;
	player.seekFraction(frac); // plays if paused
	return true;
}

/** 'here' = jumped inside the current song. 'example' = the example plays at the part. 'start' =
 *  the example plays but the part could not be placed. 'miss' = no playable copy. 'gone' = the
 *  listener moved on, say nothing. */
export type ListenResult = 'here' | 'example' | 'start' | 'miss' | 'gone';

/** Once the example has sound: how long its lyrics may take before the part is given up on. */
export const PART_WAIT_MS = 15_000;
/** Until it has sound: the player may walk several sources first. */
export const SOUND_WAIT_MS = 60_000;
let run = 0;

export async function hearWord(id: TermId, opts: { exampleOnly?: boolean } = {}): Promise<ListenResult> {
	const mine = ++run;
	if (!opts.exampleOnly) {
		const here = sectionToHear(currentSections(), id, player.currentTime);
		if (here && seekTo(here)) return 'here';
	}
	const song = exampleSong(id);
	const fromStart = getTerm(id).example.from === 'start';
	const isExample = () => !!player.current && knownSong(player.current.artist, player.current.title)?.title === song.title;
	if (!isExample()) {
		// Splice, never replace: looking a word up must not cost the listener their queue.
		const tr = await player.spliceStub(song.artist, song.title);
		if (mine !== run) return 'gone';
		if (!tr) return player.pendingTrack ? 'gone' : 'miss';
	} else if (fromStart) player.seekFraction(0);
	if (fromStart) return 'example';

	// The player may swap in another copy of the same song when a source fails: still our example.
	const uid = player.current?.uid;
	const ours = () => player.current?.uid === uid || isExample();
	let copy = uid;
	let target = -1;
	let lastSeek = 0;
	let sound = 0;
	for (let waited = 0; waited <= SOUND_WAIT_MS && sound <= PART_WAIT_MS; waited += 250) {
		if (mine !== run || !ours()) return 'gone';
		if (player.current?.uid !== copy) {
			copy = player.current?.uid; // a new copy starts at 0 with its own lyrics
			target = -1;
			sound = 0;
		}
		if (player.duration > 0) sound += 250;
		// Landed is what the clock says, not that a seek was asked for: a stream with nothing buffered
		// yet can drop the first seek back to 0, so ask again (at most every 2 s) until it holds.
		if (target >= 0 && player.currentTime >= target - 1) return 'example';
		const s = player.duration > 0 ? sectionToHear(currentSections(song), id, 0) : null;
		if (s && (target < 0 || waited - lastSeek >= 2000) && seekTo(s)) {
			target = s.time + getEffectiveLyricOffset(copy);
			lastSeek = waited;
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	return 'start';
}
