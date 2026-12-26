// openmusic-academy-tap-to-define — which part of the song each stretch of lyrics is. PURE.
//
// Hector's rule: "唔肯定唔標" — never label what is not known. Three sources, all facts:
//   1. marker   the lyrics say so themselves: a whole line "[Chorus]" / "【副歌】" / "Verse 1:"
//               (upstream LRC, community lyrics, or a line the user added in the editor)
//   2. known    a song listed in KNOWN_SONGS, located by its own words
//   3. gap      no singing for SECTION_GAP_SEC or more: before the first line = intro, between
//               lines = interlude, after the last = outro. That is what those words mean.
// A chorus is never GUESSED from repetition: a repeated block may be a refrain or a pre-chorus.
import { GLOSSARY, KNOWN_SONGS, type KnownSong, type TermId } from '$lib/data/glossary';
import { sungEndAt, type LyricLine } from '$lib/services/lrc';
import { lyricInterludes } from '$lib/services/lyrics-editor';

export interface SongSection {
	id: TermId;
	/** Lyric-clock start, seconds. */
	time: number;
	/** The label sits before this line; `lines.length` = after the last line. */
	index: number;
	from: 'marker' | 'known' | 'gap';
}

/** Shorter silences are a breath, not a part of the song. */
export const SECTION_GAP_SEC = 8;

/** Lower case, apostrophes dropped, every other run of punctuation one space. */
const norm = (s: string): string =>
	s.normalize('NFKC').toLowerCase().replace(/['’‘`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const PART_BY_ALIAS = new Map<string, TermId>(
	// "[Refrain]" is left out: it is the chorus in French or German and a single line in English, so
	// the marker alone does not say which. Not sure means no label.
	GLOSSARY.filter((g) => g.kind === 'part' && g.id !== 'refrain').flatMap((g) => [...g.aliases, ...(g.markers ?? [])].map((a) => [norm(a), g.id] as const))
);
const BRACKETED = /^\s*(?:\[([^\]]+)\]|【([^】]+)】|\(([^)]+)\)|（([^）]+)）|<([^>]+)>)\s*$/;
const HAN_ONLY = /^\p{Script=Han}+$/u;

/** The part a lyric line NAMES, or null when the line is something to sing. */
export function parseSectionMarker(text: string): TermId | null {
	const m = BRACKETED.exec(text);
	let label = m ? (m.slice(1).find((g) => g !== undefined) ?? '') : '';
	if (!m) {
		const bare = norm(text);
		// "Chorus:" is a marker; a bare "Bridge" may be a lyric. Bare 間奏 / ～副歌～ is never sung.
		if (/[:：]\s*$/.test(text) || HAN_ONLY.test(bare)) label = text;
		else return null;
	}
	// "[Verse 2: Singer]" / "[Chorus x2]" → the word itself.
	const word = norm(label.split(/[:：]/)[0]).replace(/\s*(?:x\s*\d+|\d+\s*x|\d+|[一二三四])$/u, '').trim();
	return PART_BY_ALIAS.get(word) ?? null;
}

/** The KNOWN_SONGS entry for a track, or null. A cover by another artist never matches. */
export function knownSong(artist: string, title: string): KnownSong | null {
	const a = ` ${norm(artist)} `;
	const t = norm(title.replace(/[([（【].*$/, '').replace(/\s[-–—]\s.*$/, ''));
	for (const s of Object.values(KNOWN_SONGS) as KnownSong[]) {
		const name = norm(s.artist).replace(/^the /, '');
		if (a.includes(` ${name} `) && [s.title, ...(s.titles ?? [])].some((x) => norm(x) === t)) return s;
	}
	return null;
}

/** Lines before the singing that only credit people ("作詞：…", "Title - Artist"). */
function leadingCredits(lines: readonly LyricLine[], title: string): number {
	const t = norm(title);
	let i = 0;
	while (i < lines.length && !parseSectionMarker(lines[i].text)) {
		const s = lines[i].text;
		if (!/^[^:：]{1,24}[:：]\s*\S/.test(s) && !(t && norm(s).startsWith(t) && /\s[-–—]\s/.test(s))) break;
		i++;
	}
	return i;
}

export function songSections(
	lines: readonly LyricLine[],
	durationSec: number,
	track: { artist: string; title: string } = { artist: '', title: '' }
): SongSection[] {
	if (!lines.length) return [];
	const out: SongSection[] = [];
	const firstOfGroup = (i: number) => {
		while (i > 0 && lines[i - 1].time === lines[i].time) i--;
		return i;
	};
	lines.forEach((l, i) => {
		const id = parseSectionMarker(l.text);
		if (id) out.push({ id, time: l.time, index: firstOfGroup(i), from: 'marker' });
	});
	const credits = leadingCredits(lines, track.title);
	const sung = lines.map((l, index) => ({ l, index })).filter((x) => x.index >= credits && !parseSectionMarker(x.l.text));
	const sungLines = sung.map((x) => x.l);

	// The song's own markers win outright: two sources describing one song would contradict.
	const known = out.length ? null : knownSong(track.artist, track.title);
	if (known) {
		sung.forEach(({ l, index }, k) => {
			const text = norm(l.text);
			for (const p of known.parts) {
				if (!p.words.some((w) => text.includes(w))) continue;
				if (p.at === 'line') out.push({ id: p.id, time: l.time, index: firstOfGroup(index), from: 'known' });
				else {
					const next = sung.slice(k + 1).find((x) => x.l.time > l.time);
					const end = sungEndAt(sungLines, k, durationSec);
					// Only where the music really carries on alone; a chorus line may repeat elsewhere.
					if ((next?.l.time ?? durationSec) - end >= (p.minGap ?? 4) || p.id === 'outro')
						out.push({ id: p.id, time: end, index: next?.index ?? lines.length, from: 'known' });
				}
			}
		});
	}

	if (sungLines.length) {
		const first = sungLines[0].time;
		const last = sungLines[sungLines.length - 1].time;
		for (const g of lyricInterludes(sungLines, durationSec)) {
			if (g.end - g.start < SECTION_GAP_SEC) continue;
			if (out.some((s) => s.time >= g.start - 1 && s.time < g.end - 0.5)) continue; // already named
			const id: TermId = g.end <= first + 0.1 ? 'intro' : g.start >= last ? 'outro' : 'interlude';
			const at = lines.findIndex((l) => l.time >= g.end - 0.06);
			out.push({ id, time: g.start, index: id === 'outro' || at < 0 ? lines.length : at, from: 'gap' });
		}
	}

	out.sort((a, b) => a.time - b.time || a.index - b.index);
	// One label per part: a sung part still running is not announced again at its next matching
	// line. Two interludes in a row are two real silences with singing between, so both stay.
	return out.filter((s, i) => s.from !== 'known' || s.id === 'interlude' || out[i - 1]?.id !== s.id);
}

/** The next place this part starts after `now`, else its first place; null = not in this song. */
export function sectionToHear(sections: readonly SongSection[], id: TermId, now: number): SongSection | null {
	const all = sections.filter((s) => s.id === id);
	return all.find((s) => s.time > now + 1) ?? all[0] ?? null;
}
