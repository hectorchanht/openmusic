// lyric-script — the Chinese script lock for LYRIC text (quick-260919-2jo, follow-up).
//
// 2jo put the lock at `names.resolve`, which covers every NAME (dnTitle / dnArtist / dnLastfm /
// dnBio and their ~26 call sites: rows, now-playing meta, the OS media-session card, the document
// title, the download filename). Lyrics never touch that seam — LRC text is its own pipeline
// (`readLyrics` → `parseLRC` → the pane / the Nowbar line), so the lock did not reach it and a
// Simplified-locked user kept reading Traditional lyrics. This file is that seam.
//
// WHY HERE, and not at each display site (the argument that made `names.resolve` the right place):
//   - `parseLRC`'s OUTPUT is the single thing every lyric renderer consumes — NowPlaying's pane,
//     the Nowbar's one-liner, and TrackMenu's Fix-lyrics candidate preview are its only three
//     display callers. One wrapper covers all three with no per-line call in any template.
//   - `readLyrics` (one rung earlier) would have been the tighter choke point, but it is NOT
//     display-only: TrackMenu feeds it to the retag writer and the metadata editor. Locking there
//     would convert the LRC that gets written into the user's DOWNLOADED FILE and into an editable
//     field — a persistent mutation, not a display choice. Parse-time is the last read-only rung.
//   - `parseLRC` itself stays a pure `.ts` (node-testable, no runes, no store imports). This file
//     is the `.svelte.ts` wrapper — the same "wrap, don't rewrite" split as
//     cover-cache.ts / cover-version.svelte.ts.
//
// REACTIVITY ("instantly", the other half of the requirement): the conversion goes through
// `names.zhLock`, so it inherits BOTH of the store's reactive dependencies — `settings.zhScript`
// (flipping the setting invalidates the caller's `$derived` and repaints the lyrics already on
// screen, mid-song, with no reload and no track change) and `names.rev` (the `warmLock` latch
// bumps it when a cold tongwen dict finishes loading, so the first cold render repaints converted
// instead of sitting in the source script). Reusing `zhLock` is also what keeps this to ONE
// converter and ONE setting read for the whole app.
//
// COST: every caller invokes this inside a `$derived`, so Svelte's own memoisation is the memo —
// the whole LRC is converted ONCE per invalidation (track change / pin write / lock flip / a rev
// bump), never per line per timeupdate tick. The per-tick work is unchanged: `activeLineAt` scans
// an already-converted array.

import { parseLRC, type LyricLine } from '$lib/services/lrc';
import { names } from '$lib/stores/names.svelte';
import { reflowCharText } from '$lib/services/lyric-chars';

/** Kana or hangul: the line is not Chinese, so `zhLock` leaves it whole. */
const FOREIGN = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** Brackets that hold an aside: a translation, or a kanji-only backing vocal. */
const ASIDE = /（[^）]*）|\([^)]*\)|【[^】]*】|\[[^\]]*\]|［[^］]*］/g;
/** ASIDE plus the quotation marks, which in a Japanese line normally quote Japanese. */
const CLAUSE = new RegExp(`${ASIDE.source}|「[^」]*」|『[^』]*』|〈[^〉]*〉|《[^》]*》`, 'g');
/**
 * A credit label: the Han words right before a colon (`作词 :`, `作词/编曲：`, `监制 Producer:`). It
 * starts at a word boundary and never spans a space, so a name in front of it stays out.
 */
const LABEL =
	/(?<![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー])\p{Script=Han}+(?:\s*[/／&、·・+]\s*\p{Script=Han}+)*(?=(?:\s*[A-Za-z][A-Za-z ]*)?\s*[:：])/gu;
/** Credit words Japanese spells with the same characters as Simplified Chinese. */
const SHARED_CREDIT = /制作|和声|人声|企划|后期/;

let jis: Set<string> | null = null;
/** Every kanji of JIS X 0208, the everyday Japanese set, read out of the platform's own decoder. */
function jisKanji(): Set<string> | null {
	if (jis) return jis;
	const bytes: number[] = [];
	for (let lead = 0x88; lead <= 0xea; lead++) {
		if (lead > 0x9f && lead < 0xe0) continue;
		for (let trail = 0x40; trail <= 0xfc; trail++) if (trail !== 0x7f) bytes.push(lead, trail);
	}
	try {
		return (jis = new Set(new TextDecoder('shift_jis').decode(new Uint8Array(bytes))));
	} catch {
		return null; // no such decoder: nothing is proven Chinese, nothing is converted
	}
}

/** Holds a Han character Japanese does not write (你 爱 们 见), and no kana or hangul. */
function surelyChinese(s: string): boolean {
	if (FOREIGN.test(s)) return false;
	const known = jisKanji();
	return !!known && (s.match(/\p{Script=Han}/gu) ?? []).some((c) => !known.has(c));
}

/**
 * Lock the Chinese clauses of a Japanese or Korean line; the rest of the line is never touched.
 * `学園` is spelled the same in Japanese and Simplified Chinese, so a clause needs proof: an aside
 * converts when the song is known to carry Chinese asides (`translated`), a quotation only when
 * its own characters prove it.
 */
function lockClauses(text: string, translated: boolean): string {
	return text.replace(CLAUSE, (c) =>
		surelyChinese(c) || (translated && !/^[「『〈《]/.test(c)) ? names.zhLock(c) : c
	);
}

/**
 * Lock the credit labels of a row whose writer has a Japanese or Korean name. A label converts when
 * its own characters prove it Chinese; a SHARED_CREDIT word needs another label of the song to.
 */
function lockLabels(text: string, chineseCredits: boolean): string {
	return text.replace(LABEL, (c) =>
		surelyChinese(c) || (chineseCredits && SHARED_CREDIT.test(c)) ? names.zhLock(c) : c
	);
}

/**
 * Parse LRC text into display lines with the Chinese script lock applied — the drop-in replacement
 * for `parseLRC` at every LYRIC DISPLAY site.
 *
 * Per-LINE conversion (not one pass over the whole LRC blob) because `lockScriptSync`'s
 * `isChineseLine` gate is per line: a blob-level test would let one kana-bearing line veto the
 * whole song, or one Chinese line drag a Japanese song along with it. Same granularity as names.
 * Inherits 2jo's known ceiling unchanged — a zero-kana Japanese line classifies as Chinese and is
 * converted — and applies it to no wider a unit than a single lyric line.
 *
 * Unchanged lines are returned by IDENTITY (the original object, not a copy), so `fromParen` and
 * every other field survive and a lock-off pass allocates nothing new per line.
 *
 * A Japanese or Korean line can carry its Chinese translation in brackets (Netease ships
 * `愛してる (我爱你)`). The line-level gate leaves such a line whole, so its clauses are locked here,
 * while the brackets are still there to tell a translation from a Japanese quotation. A credit row
 * (`作词 : 茉ひる`) is the same case with a label before a colon: the label is locked, the name is not.
 */
export function parseLyrics(txt: string | null | undefined): LyricLine[] {
	const lines = parseLRC(txt ?? '');
	const translated = lines.some((l) => FOREIGN.test(l.text) && [...l.text.matchAll(ASIDE)].some((m) => surelyChinese(m[0])));
	const chineseCredits = lines.some((l) => (l.text.match(LABEL) ?? []).some(surelyChinese));
	return lines.map((l) => {
		const text = FOREIGN.test(l.text)
			? lockLabels(lockClauses(l.text, translated), chineseCredits)
			: names.zhLock(l.text);
		if (text === l.text) return l;
		// quick-261122-ugcb4: hand-set character spans follow the re-scripted text (same grapheme
		// count → same timing per character); a mismatch drops them to the pre-allocation.
		const chars = l.chars ? reflowCharText(l.chars, text) : null;
		const { chars: _old, ...rest } = l;
		return chars ? { ...rest, text, chars } : { ...rest, text };
	});
}

/**
 * The same lock for the lyrics TRANSLATION column (NowPlaying's `translated[]`, the /api/translate
 * output rendered under — or in `replace` mode instead of — each original line).
 *
 * It needs its own call because the translation is a SECOND source of source-derived text: it is
 * produced after parse time and the pane's translate cache is keyed by `uid:lang:n:skip`, so a lock
 * flip does not (and should not) re-run the round-trip. Locking the rendered array instead repaints
 * it instantly and for free.
 *
 * Ordering matches 2jo's D-6 exactly: translate FIRST, then lock — a user who sets lyricsLang to
 * one script and the lock to the other authored that contradiction, and the lock gets the last word.
 * Positionally aligned (out.length === lines.length) so the caller's `translated[i]` index
 * alignment and its `translated.length === lines.length` render gate are untouched.
 */
export function lockLyricLines(lines: readonly string[]): string[] {
	return lines.map((s) => names.zhLock(s));
}
