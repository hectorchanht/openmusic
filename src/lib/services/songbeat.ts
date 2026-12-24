// quick-261121-beat: Song Beat （歌曲節奏遊戲） — the PURE core (brief
// ~/workspace/openmusic-songbeat/brief-2026-11-21.md). Everything true about a run lives
// here and is DOM-free / store-free so it is node-testable like lrc.ts / tapalong.ts:
// the deterministic chart pipeline (§4), judgment windows (§5.1), the capped score
// (§5.2), the challenge-mode HP model (§5.3 as amended by C — WHY NOT ALL: no-fail is
// the default, the fail state lives inside the optional 挑戰 toggle), run-state
// derivation (seek/pause fall out of note states, §6), settings + bests + chart cache
// keys (§7/§5.4). Skins and components are thin callers; the core never touches the
// player, audio, or localStorage — callers pass storage values in and out.
//
// Lane identity is fixed HERE (§2.1): lane 0=kick, 1=snare, 2=pluck, 3=shaker — the
// same four sound identities as Tap-Along's PadIds, via LANE_PADS. Skins decide where
// lanes sit on screen; the core decides what they mean.

import { activeLineAt, lineEndAt, sungEndAt, lyricSongRate, type LyricLine } from '$lib/services/lrc';
import { charSpansFor, sungUnitSpans } from '$lib/services/lyric-chars';
import { activeInterludeAt, type InterludeSegment } from '$lib/services/lyrics-editor';
import type { PadId } from '$lib/services/tapalong';
import { loudnessAt, sectionAt, type AudioFeatures, type Voice } from '$lib/services/songbeat-audio';

export type Lane = 0 | 1 | 2 | 3;

/** Lane → instrument identity (brief §2.1). Index by lane number. */
export const LANE_PADS: readonly PadId[] = ['kick', 'snare', 'pluck', 'shaker'];

export function lanePad(lane: number): PadId {
	return LANE_PADS[Math.min(3, Math.max(0, Math.floor(lane) || 0))];
}

// ---- difficulty (§4.1.5 + Hector 2026-11-21 01:26: a fourth, HELL, tier) ----

export type Difficulty = 'relaxed' | 'standard' | 'fever' | 'hell';

export const DIFFICULTIES: readonly Difficulty[] = ['relaxed', 'standard', 'fever', 'hell'];

/** Greedy thinning floor: a fill/break candidate survives only if it lands at least
 *  this long after the last kept note. Anchors are exempt (never thinned). */
export const MIN_INTERVAL: Record<Difficulty, number> = {
	// quick-261223-density2 (Hector 2026-12-23): normal ≈ 1 beat/sec is the anchor;
	// relaxed ~0.5/sec strongest events only; fever 2.5–3/sec; hell ≥5/sec active.
	// Intensity-real: strong events (strength ≥0.95, rap vocal/hat streams) are never
	// thinned away, and subdivision fill only follows loudness — a ballad stays sparse,
	// a rap track runs hot. Difficulty sets threshold+allowance; the song decides.
	relaxed: 1.7,
	standard: 0.85,
	fever: 0.42,
	hell: 0.11
};

// quick-261210-sbtime: v2 — hits sit at each sung unit's ONSET (from the shared character
// layer, language-aware units) inside the line's SUNG window (interludes excluded). Cached v1
// charts are rejected by parseChart/parseCharChart and the cache keys carry the version, so no
// device keeps playing the old centre-of-slot / fill-through-the-interlude chart.
/** quick-261223-density2 (Hector 2026-12-23: hell felt like easy; 「起碼每秒5次先係
 * 地獄難度」+「單靠聽歌就可以知道幾時要點擊」+ learn from industry leaders).
 * Adopted: osu! ranking criteria — every note correlates to a sound in the music,
 * predictable snap (1/4·1/8·1/16) as the only simplification; Guitar Hero — expert
 * charts the audible line, lower difficulties are thinned subsets of the SAME line,
 * chords on accents; Cytus/Deemo — vocal/lyric line is a primary tap source (unit
 * onsets AND ends); auto-charting MIR — spectral-flux onsets + beat grid + loudness
 * intensity curve drive density (drops dense, verses breathe). Rejected: neural
 * transcription / source separation (in-browser budget), off-grid filler (breaks
 * ear-predictability). Hell fills active-passage gaps with on-grid subdivisions of
 * the gap between audible events — the ear tracks equal divisions of a heard span. */
export const TARGET_INTERVAL: Record<Difficulty, number> = {
	relaxed: 1.7, standard: 0.9, fever: 0.36, hell: 0.19 // hell ≈ 5.3 hits/sec active
};

export const CHART_VERSION = 2; // quick-261223-goat lane-walk: version kept — seed feeds density gates; cached charts keep old lanes, fresh charts walk

// ---- skins (brief §2.2/§2.3, Workstream F — skins are RENDERERS over this core) ----
// Skin application order is LOCKED (feel → Square → Round → Highway → Character-Catch →
// Pulse → Rain): SONGBEAT_SKIN_IDS grows by exactly one entry per shipped skin, in that
// order, and the selector (services/songbeat-skins.ts) is driven by this list — an
// unshipped skin is never selectable and a shipped one never reorders.
// quick-261130-drag: 'trace' (Drag/Trace, Hector 2026-11-23 17:21) appended — the locked six
// keep their order; the new skin only grows the list at its end.
export type SongBeatSkinId = 'square' | 'round' | 'highway' | 'character-catch' | 'pulse' | 'rain' | 'trace';

export const SONGBEAT_SKIN_IDS: readonly SongBeatSkinId[] = ['square', 'round', 'highway', 'character-catch', 'pulse', 'rain', 'trace'];

export function isSongBeatSkinId(v: unknown): v is SongBeatSkinId {
	return typeof v === 'string' && (SONGBEAT_SKIN_IDS as readonly string[]).includes(v);
}

// ---- chart model (§4) ----

export interface ChartNote {
	/** Song time (seconds, lyric-clock: line times already carry the song's offset via
	 *  the caller's activeLineAt convention — notes use raw line times). */
	t: number;
	lane: number;
	/** quick-261130-drag: 'drag' = the Drag/Trace action (services/songbeat-trace.ts) —
	 *  the finger follows `path` (the song's pitch contour) inside a corridor for `dur`
	 *  seconds. Only the Trace skin's chart carries drags; lane skins never see one. */
	type: 'tap' | 'hold' | 'drag';
	/** Hold/drag duration in seconds (0 for taps). */
	dur: number;
	/** True for line-start anchors (priority 0 — never thinned, §4.1.1). */
	anchor: boolean;
	// ---- music dimensions (quick-261130-audiogen) — present only on audio-generated
	// charts ('audio' / 'lyric-audio'); lyric-est / grid notes leave them undefined. ----
	/** 0..1 — onset salience × loudness: how hard the music hits here (skins size by it). */
	strength?: number;
	/** Timbre band the hit came from: 'low' = drums/bass, 'high' = voice/lead. */
	voice?: Voice;
	/** 0..1 — the melody's height at this hit (song-relative pitch; 0 = low voice / floor). */
	y?: number;
	/** Section index (verse→chorus phase); skins re-theme on change. */
	section?: number;
	/** quick-261130-drag: Trace-field SCREEN position 0 (top) → 1 (bottom) — where a tap/hold
	 *  sits on the song's pitch shape (high pitch = high on screen). Deliberately NOT `y`
	 *  (the audio engine's song-relative pitch height, 0 = low). Absent off the Trace chart. */
	fy?: number;
	/** quick-261130-drag: a drag's track — time-ordered points (t seconds, y = screen 0 top → 1 bottom). */
	path?: { t: number; y: number }[];
}

/** 'lyric-est' / 'grid' = the text-only path; 'audio' = music-only generation (no lyrics
 *  needed); 'lyric-audio' = the same audio engine with lyrics as an extra input. */
export type ChartSource = 'lyric-est' | 'grid' | 'audio' | 'lyric-audio';

export const CHART_SOURCES: readonly ChartSource[] = ['lyric-est', 'grid', 'audio', 'lyric-audio'];

export interface Chart {
	notes: ChartNote[];
	source: ChartSource;
	version: number;
}

/** mulberry32 — the brief's seeded PRNG (§4.1.6). Same seed → same stream, everywhere. */
export function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Seed derivation (§4.1.6): first 8 hex of the song hash ^ version golden ^ difficulty salt. */
export function chartSeed(songHash: string, difficulty: Difficulty, version = CHART_VERSION): number {
	const head = parseInt((songHash || '0').slice(0, 8), 16) || 0;
	const salt = DIFFICULTIES.indexOf(difficulty) * 0x85ebca6b;
	return (head ^ Math.imul(version, 0x9e3779b9) ^ salt) >>> 0;
}

const SUNG_CHAR = /[\p{L}\p{N}]/u;

/** Sung characters of a lyric line (grapheme-ish code points, spaces/punct stripped —
 *  §4.1.2's `n`). */
export function sungChars(text: string): string[] {
	return [...(text ?? '')].filter((ch) => SUNG_CHAR.test(ch));
}

/** A line's end: explicit end, else the next line's start, else start+8 capped by the
 *  song duration when known (§4.1.1). */
export function lineEnd(lines: readonly LyricLine[], i: number, duration: number): number {
	const start = lines[i].time;
	const explicit = lines[i].end;
	if (typeof explicit === 'number' && explicit > start) return explicit;
	if (i + 1 < lines.length) return Math.max(start, lines[i + 1].time);
	return duration > start ? Math.min(duration, start + 8) : start + 8;
}

// ---- quick-261210-sbtime: PRE-COMPUTED pronunciation timing (Hector 2026-11-23 02:15/02:26) ----
// "字發音要提早準備": every sung unit's onset is computed ONCE, ahead of play, when the chart is
// built — never on the fly while the note approaches. And it follows "the usual" timing: the SAME
// character layer the lyrics sweep paints with (lyric-chars charSpansFor — explicit enhanced-LRC
// stamps when the user set them, else the equal pre-allocation), grouped into language-aware sung
// units (sungUnitSpans: CJK per character, Latin per word). A hit lands on a unit's ONSET — the
// moment its sound starts — not the centre of its slot (v1's (k + 0.5)/n put every syllable half a
// slot LATE). The window is the line's SUNG window (lrc sungEndAt): an instrumental break after a
// line is never stretched into its syllables.

export interface UnitTiming {
	/** The sung unit: one CJK character, or one word in a spaced script. */
	text: string;
	/** Onset (seconds, same clock as the lines) — where the unit's sound begins. */
	t: number;
	end: number;
}

export interface LineTiming {
	/** Index into the lines the table was built from. */
	index: number;
	start: number;
	/** Where singing stops (sungEndAt) — after it, until the next line, is pure music. */
	sungEnd: number;
	/** True when sungEnd is the ESTIMATE (an inferred interlude follows). An estimated window
	 *  assumes the song's normal pace, so it is no evidence of a held note: never a hold. */
	inferred: boolean;
	units: UnitTiming[];
}

/** The pronunciation timetable for a song: one entry per line, units in singing order. Pure;
 *  every chart generator consumes it, so a note's time is always a looked-up onset. */
export function precomputeLineTimings(lines: readonly LyricLine[], duration: number): LineTiming[] {
	const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
	const rate = lyricSongRate(lines ?? [], dur);
	const out: LineTiming[] = [];
	for (let i = 0; i < (lines?.length ?? 0); i++) {
		const line = lines[i];
		const sungEnd = Math.max(line.time, sungEndAt(lines, i, dur, rate));
		const inferred = sungEnd < lineEndAt(lines, i, dur);
		const units = sungUnitSpans(charSpansFor(line, sungEnd)).map((u) => ({ text: u.text, t: u.start, end: u.end }));
		out.push({ index: i, start: line.time, sungEnd, inferred, units });
	}
	return out;
}

interface Candidate {
	t: number;
	priority: 0 | 1 | 2;
	anchor: boolean;
	hold: boolean;
	dur: number;
	chorus: boolean;
	firstChorus: boolean;
}

/**
 * The chart pipeline (§4.1): anchors on every line start, per-character syllable fills
 * (the UGC pre-allocation doctrine), sustained lines become holds, long windows get
 * sparse break notes, greedy thinning by difficulty, seeded rule-bound lane assignment.
 * Pure: same inputs → byte-identical chart (§4.2). No-lyrics input → the subdivision
 * grid fallback, honestly labelled `source: 'grid'`.
 */
export function generateChart(
	lines: readonly LyricLine[],
	duration: number,
	difficulty: Difficulty,
	songHash: string,
	version = CHART_VERSION,
	features: AudioFeatures | null = null
): Chart {
	const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
	// ONE ENGINE (quick-261130-audiogen): when the music has been analysed, the music
	// drives the chart and lyrics are one optional input dimension — never a second game.
	if (features && features.onsets.length > 0) return generateAudioChart(lines ?? [], dur || features.duration, difficulty, features, version);
	if (!lines || lines.length === 0) {
		return { notes: laneAssign(gridCandidates(dur, difficulty), difficulty, songHash, version), source: 'grid', version };
	}

	// Chorus bookkeeping: a line text occurring ≥2× marks its lines as chorus lines;
	// the first such line (in time order) is the chorus group's first anchor (§4.1.6).
	const textCount = new Map<string, number>();
	for (const l of lines) textCount.set(l.text, (textCount.get(l.text) ?? 0) + 1);
	let firstChorusSeen = false;

	const timings = precomputeLineTimings(lines, dur);
	// Median SUNG window → the break-grid phrase step (§4.1.4).
	const windows = timings.map((lt) => Math.max(0, lt.sungEnd - lt.start));
	const sortedW = windows.toSorted((a, b) => a - b);
	const medianWindow = sortedW.length ? sortedW[Math.floor(sortedW.length / 2)] : 0;
	const phraseStep = Math.min(1.6, Math.max(0.8, medianWindow / 2));

	const candidates: Candidate[] = [];
	for (const lt of timings) {
		const line = lines[lt.index];
		const start = lt.start;
		const end = lt.sungEnd;
		const lineDur = Math.max(0, end - start);
		const n = lt.units.length;
		const chorus = (textCount.get(line.text) ?? 0) >= 2;
		const firstChorus = chorus && !firstChorusSeen;
		if (chorus) firstChorusSeen = true;

		const sustained = !lt.inferred && lineDur >= 1.6 && n > 0 && n / Math.max(lineDur, 0.001) <= 2.2;
		// Anchor (§4.1.1) — a sustained line's anchor is a hold (§4.1.3).
		candidates.push({
			t: start,
			priority: 0,
			anchor: true,
			hold: sustained,
			dur: sustained ? Math.min(Math.max(lineDur * 0.75, 0.8), Math.max(0.8, lineDur - 0.3)) : 0,
			chorus,
			firstChorus
		});
		if (sustained && difficulty !== 'hell' && difficulty !== 'fever') continue; // you hold what the singer holds
		if (sustained) {
			// Hell/fever: the held vocal still rides the beat — subdivision taps under
			// the hold (osu!: long note + stream), ear-tracked equal divisions.
			const step = TARGET_INTERVAL[difficulty];
			for (let t = start + step; t < end - 0.05; t += step)
				candidates.push({ t, priority: 2, anchor: false, hold: false, dur: 0, chorus, firstChorus: false });
			continue;
		}

		// Syllable fills (§4.1.2) at each unit's PRE-COMPUTED onset (sbtime). Unit 0's onset is
		// the line start, which the anchor already covers.
		for (let k = 0; k < n; k++) {
			const t = lt.units[k].t;
			if (t > start + 1e-6 && t < end)
				candidates.push({ t, priority: 1, anchor: false, hold: false, dur: 0, chorus, firstChorus: false });
			// Unit END (Hector: 歌詞開始或者完結) — the release is an audible event too.
			const e = lt.units[k].end;
			if (e > start + 0.08 && e < end - 0.02)
				candidates.push({ t: e, priority: 2, anchor: false, hold: false, dur: 0, chorus, firstChorus: false });
			// Subdivision fill between sung units (fever/hell): equal divisions of a
			// heard gap — predictable snap, never random placement.
			if (difficulty === 'hell' || difficulty === 'fever') {
				const nextT = k + 1 < n ? lt.units[k + 1].t : end;
				const gap = nextT - t;
				const parts = Math.floor(gap / TARGET_INTERVAL[difficulty]);
				for (let p = 1; p < parts; p++)
					candidates.push({ t: t + (gap * p) / parts, priority: 2, anchor: false, hold: false, dur: 0, chorus, firstChorus: false });
			}
		}
		// Breaks (§4.1.4): a long SUNG window breathes with a sparse grid.
		if (lineDur >= 4) {
			for (let k = 1; k <= 6; k++) {
				const t = start + k * phraseStep;
				if (t >= end - 0.05) break;
				candidates.push({ t, priority: 2, anchor: false, hold: false, dur: 0, chorus, firstChorus: false });
			}
		}
	}

	// Thinning (§4.1.5): time order, anchors first on ties; anchors exempt.
	candidates.sort((a, b) => a.t - b.t || a.priority - b.priority);
	const minInterval = MIN_INTERVAL[difficulty];
	const kept: Candidate[] = [];
	let lastKept = -Infinity;
	for (const c of candidates) {
		if (c.t < 0) continue;
		if (dur > 0 && c.t > dur) continue;
		if (!c.anchor && c.t - lastKept < minInterval) continue;
		kept.push(c);
		lastKept = c.t;
	}

	return { notes: laneAssign(kept, difficulty, songHash, version), source: 'lyric-est', version };
}

// ---- the audio-generated chart (quick-261130-audiogen, Hector 2026-11-23 17:03) ----
// The music itself writes the chart. Each dimension of songbeat-audio.ts maps to one rule:
//  1. onset     → a hit exists only where the music has an onset (no onset = no hit).
//  2. loudness  → density + strength: the thinning floor widens up to 3× in quiet passages,
//                 and in a crowded neighbourhood the STRONGER onset wins the slot.
//  3. pitch     → note height `y` (song-relative) and, for pitched hits, the lane:
//                 lower melody → pluck (2), upper melody → shaker (3). A rising line climbs.
//  4. timbre    → low band (kick/bass) → kick lane (0); unpitched upper band (snare/hats) →
//                 snare lane (1). One glance tells which voice a hit belongs to.
//  5. section   → every note carries its section; the first hit of a new section is an
//                 anchor (the phase change always lands), skins re-theme per section.
//  6. silence   → onsets in near-silent stretches never become hits; rests stay rests.
// Lyrics (when present) are one more input: line starts snap to the nearest onset as
// never-thinned anchors, sustained lines become holds. They are not a ticket to play.
// The never-3-same-lane rule (§4.1.6) does not apply here: the lane IS the music's voice.

/** Below this loudness (0..1) an onset is treated as silence — no hit. */
export const AUDIO_SILENCE = 0.08;
/** Lyric line starts snap to an onset within this many seconds. */
export const LYRIC_SNAP_SEC = 0.25;

/** Loudness-scaled thinning floor: loud = the difficulty floor, quiet stretches thin out.
 *  The quiet multiplier shrinks with difficulty (quick-261213-density): relaxed verses
 *  breathe at 3x, hell stays dense even in quieter passages at 1.6x. */
export function audioMinInterval(difficulty: Difficulty, loud: number): number {
	const l = loud < 0 ? 0 : loud > 1 ? 1 : loud;
	const quietK = difficulty === 'hell' ? 0.35 : difficulty === 'fever' ? 0.8 : difficulty === 'standard' ? 0.5 : 0.6;
	return MIN_INTERVAL[difficulty] * (1 + quietK * (1 - l));
}

// ---- beat grid (quick-261213-beatgrid, Hector 2026-12-13: "if it is not accurate, people
// will just think it is broken") ----
// Industry charts sit ON a beat grid; raw spectral-flux onsets jitter ±20-50 ms around the
// beat (attack shape, mix, hop quantisation), so un-snapped notes feel drunk even when the
// detection is right. Estimate tempo+phase from the onsets themselves (weighted circular
// mean per candidate period, log-normal prior centred on 120 BPM), then snap kept notes to
// the 16th-note subdivision when they land within 40 ms of it. Gated on fit confidence:
// rubato / free-time songs keep their raw onsets — a wrong grid is worse than none.
export interface BeatGrid {
	/** Seconds per beat. */
	period: number;
	/** Time of a beat (mod period). */
	phase: number;
	/** 0..1 — share of onset strength within 40 ms of the 8th-note grid. */
	confidence: number;
}

export function estimateBeatGrid(onsets: readonly { t: number; strength: number }[]): BeatGrid | null {
	if (onsets.length < 16) return null;
	const span = onsets[onsets.length - 1].t - onsets[0].t;
	if (span < 20) return null;
	const totalW = onsets.reduce((a, o) => a + Math.max(0.05, o.strength), 0);
	let best: { period: number; phase: number; score: number } | null = null;
	for (let period = 0.32; period <= 1.001; period += 0.002) {
		let re = 0;
		let im = 0;
		for (const o of onsets) {
			const w = Math.max(0.05, o.strength);
			const th = (2 * Math.PI * o.t) / period;
			re += w * Math.cos(th);
			im += w * Math.sin(th);
		}
		const r = Math.hypot(re, im) / totalW; // phase coherence 0..1
		// Prior: most pop/hip-hop sits 85-150 BPM; penalise octave-away periods.
		const prior = Math.exp(-0.5 * Math.pow(Math.log2(period / 0.5) / 0.55, 2));
		const score = r * (0.55 + 0.45 * prior);
		if (!best || score > best.score) {
			let phase = (Math.atan2(im, re) / (2 * Math.PI)) * period;
			phase = ((phase % period) + period) % period;
			best = { period, phase, score };
		}
	}
	if (!best) return null;
	// Confidence is measured at the 8TH-note grid, not the 16th we snap to: at 16ths a
	// random onset is already within 45 ms of some grid point ~78% of the time, so that
	// share proves nothing. At 8ths chance is ~36%; a real grid fits most of the strength.
	const sub = best.period / 2;
	let onGrid = 0;
	for (const o of onsets) {
		const k = Math.round((o.t - best.phase) / sub);
		if (Math.abs(o.t - (best.phase + k * sub)) <= 0.04) onGrid += Math.max(0.05, o.strength);
	}
	const confidence = onGrid / totalW;
	if (confidence < 0.6) return null;
	return { period: best.period, phase: best.phase, confidence };
}

/** Snap a time to the grid's 16th subdivision when within 40 ms; else leave it raw. */
export function snapToBeatGrid(t: number, grid: BeatGrid): number {
	const sub = grid.period / 4;
	const snapped = grid.phase + Math.round((t - grid.phase) / sub) * sub;
	return Math.abs(snapped - t) <= 0.04 ? Math.round(snapped * 1000) / 1000 : t;
}

interface AudioCand {
	t: number;
	strength: number;
	voice: Voice;
	pitch: number | null;
	anchor: boolean;
	hold: boolean;
	dur: number;
	loud: number;
}

function generateAudioChart(
	lines: readonly LyricLine[],
	duration: number,
	difficulty: Difficulty,
	f: AudioFeatures,
	version: number
): Chart {
	const dur = duration > 0 ? duration : f.duration;
	const onsets = f.onsets.filter((o) => o.t >= 0 && (dur <= 0 || o.t <= dur));
	const cands: AudioCand[] = [];
	const byOnset = new Map<number, AudioCand>();
	for (let i = 0; i < onsets.length; i++) {
		const o = onsets[i];
		const loud = loudnessAt(f, o.t);
		if (loud < AUDIO_SILENCE) continue; // dimension 6
		const c: AudioCand = { t: o.t, strength: o.strength, voice: o.voice, pitch: o.pitch, anchor: false, hold: false, dur: 0, loud };
		cands.push(c);
		byOnset.set(i, c);
	}

	// Lyrics as an input dimension: snap each line start to its nearest onset (anchor).
	const nearestOnset = (t: number): number => {
		let best = -1;
		let bestAbs = Infinity;
		for (let i = 0; i < onsets.length; i++) {
			const a = Math.abs(onsets[i].t - t);
			if (a < bestAbs) {
				bestAbs = a;
				best = i;
			}
		}
		return bestAbs <= LYRIC_SNAP_SEC ? best : -1;
	};
	// sbtime: the same pre-computed timetable as the text path — a sung line's hold never
	// stretches into the interlude after it (the music decides the interlude's hits).
	const timings = precomputeLineTimings(lines, dur);
	for (let li = 0; li < lines.length; li++) {
		const line = lines[li];
		const lineDur = Math.max(0, timings[li].sungEnd - line.time);
		const nUnits = timings[li].units.length;
		const sustained = !timings[li].inferred && lineDur >= 1.6 && nUnits > 0 && nUnits / Math.max(lineDur, 0.001) <= 2.2;
		const oi = nearestOnset(line.time);
		let c = oi >= 0 ? byOnset.get(oi) : undefined;
		if (!c) {
			// A sung line start with no attack nearby (a soft entry) still anchors — the
			// singer starts here even if the mix does not spike. Silence still wins.
			const loud = loudnessAt(f, line.time);
			if (loud < AUDIO_SILENCE) continue;
			c = { t: line.time, strength: loud, voice: 'high', pitch: null, anchor: true, hold: false, dur: 0, loud };
			cands.push(c);
		}
		c.anchor = true;
		if (sustained) {
			c.hold = true;
			c.dur = Math.min(Math.max(lineDur * 0.75, 0.8), Math.max(0.8, lineDur - 0.3));
		}
	}

	// Vocal line as tap source (Cytus/Deemo): every sung-unit onset + end that the
	// onset detector missed (soft consonants, releases) joins the ranked event set.
	for (const lt of timings) {
		for (const u of lt.units) {
			for (const t of [u.t, u.end]) {
				if (t <= 0 || (dur > 0 && t > dur)) continue;
				if (cands.some((c) => Math.abs(c.t - t) < 0.06)) continue;
				const loud = loudnessAt(f, t);
				if (loud < AUDIO_SILENCE) continue;
				cands.push({ t, strength: 0.55, voice: 'high', pitch: null, anchor: false, hold: false, dur: 0, loud });
			}
		}
	}

	// Section changes (dimension 5): the first hit of each new section is an anchor.
	for (const s of f.sections) {
		if (s <= 0) continue;
		const first = cands.filter((c) => c.t >= s).reduce<AudioCand | null>((a, c) => (!a || c.t < a.t ? c : a), null);
		if (first && first.t - s < 2) first.anchor = true;
	}

	// Music-only holds: a pitched hit followed by a long, still-loud gap is a held note.
	const sortedT = cands.toSorted((a, b) => a.t - b.t);
	for (let i = 0; i < sortedT.length; i++) {
		const c = sortedT[i];
		if (c.hold || c.voice !== 'high' || c.pitch === null) continue;
		const nextT = i + 1 < sortedT.length ? sortedT[i + 1].t : dur;
		const gap = nextT - c.t;
		if (gap < 1.2) continue;
		let sum = 0;
		let n = 0;
		for (let t = c.t + 0.1; t < nextT - 0.1; t += 0.1) {
			sum += loudnessAt(f, t);
			n++;
		}
		if (n && sum / n >= 0.45) {
			c.hold = true;
			c.dur = Math.min(2.4, gap * 0.7);
		}
	}

	// Thinning (dimension 2): anchors first, then strongest-first; a candidate survives
	// only if no kept hit sits within the loudness-scaled floor on either side.
	const order = cands.toSorted(
		(a, b) => Number(b.anchor) - Number(a.anchor) || b.strength - a.strength || a.t - b.t
	);
	const kept: AudioCand[] = [];
	for (const c of order) {
		if (!c.anchor) {
			// Strong events are never thinned to target (rap streams run hot), but a
			// per-difficulty floor keeps them playable: standard caps ~4/sec of pure
			// strong-stream, hell lets the stream through.
			const strongFloor = difficulty === 'hell' ? 0.09 : difficulty === 'fever' ? 0.3 : difficulty === 'standard' ? 0.24 : 0.5;
			const strongAt = difficulty === 'hell' ? 0.9 : difficulty === 'fever' ? 0.95 : difficulty === 'standard' ? 0.97 : 0.99;
			const gap = c.strength >= strongAt ? Math.min(audioMinInterval(difficulty, c.loud), strongFloor) : audioMinInterval(difficulty, c.loud);
			if (kept.some((k) => Math.abs(k.t - c.t) < gap || (k.hold && c.t > k.t && c.t < k.t + k.dur + 0.25))) continue;
		}
		kept.push(c);
	}
	kept.sort((a, b) => a.t - b.t);

	// Beat-grid snap (quick-261213-beatgrid): notes land on the musical grid the player
	// hears, not on detector jitter. Collisions created by snapping keep the anchor /
	// stronger hit — never a surprise chord the music did not play.
	const grid = estimateBeatGrid(onsets);
	if (grid) {
		for (const c of kept) c.t = snapToBeatGrid(c.t, grid);
		kept.sort((a, b) => a.t - b.t || Number(b.anchor) - Number(a.anchor) || b.strength - a.strength);
		for (let i = kept.length - 1; i > 0; i--) {
			if (Math.abs(kept[i].t - kept[i - 1].t) < 0.001 && kept[i].voice === kept[i - 1].voice) kept.splice(i, 1);
		}
	}

	// Intensity-following subdivision fill (quick-261223-density2): in ACTIVE passages
	// (loudness gate — verses/intros breathe, drops go dense) fever/hell divide the
	// gap between audible events into equal on-grid parts down to the target rate.
	// Hell ≥ ~5 hits/sec where the music is loud; silence never gets a note.
	if (difficulty === 'hell' || difficulty === 'fever') {
		const target = TARGET_INTERVAL[difficulty];
		const loudGate = difficulty === 'hell' ? 0.65 : 0.7;
		const fills: AudioCand[] = [];
		for (let i = 0; i + 1 < kept.length; i++) {
			const a = kept[i];
			const b = kept[i + 1];
			const gap = b.t - a.t;
			if (gap <= target * (difficulty === 'fever' ? 1.15 : 1.4) || gap > target * 4) continue; // sparse song: do not pad
			if (difficulty === 'fever' && i % 2 === 1) continue; // fever ~2.5-3/sec: fill alternate gaps (phrasing)
			const parts = Math.ceil(gap / target);
			for (let p = 1; p < parts; p++) {
				const t = a.t + (gap * p) / parts;
				const loud = loudnessAt(f, t);
				if (loud < loudGate) continue;
				if (kept.some((k) => k.hold && t > k.t && t < k.t + k.dur)) continue;
				fills.push({
					t: Math.round(t * 1000) / 1000,
					strength: 0.45,
					voice: p % 2 ? 'high' : 'low',
					pitch: a.pitch ?? b.pitch,
					anchor: false,
					hold: false,
					dur: 0,
					loud
				});
			}
		}
		kept.push(...fills);
		kept.sort((x, y) => x.t - y.t);
	}

	// Pitch → height (dimension 3): song-relative between the 10th and 90th percentile.
	const pitches = kept.map((c) => c.pitch).filter((p): p is number => p !== null).sort((a, b) => a - b);
	const pLo = pitches.length ? pitches[Math.floor(0.1 * (pitches.length - 1))] : 0;
	const pHi = pitches.length ? pitches[Math.floor(0.9 * (pitches.length - 1))] : 0;
	const span = pHi - pLo;
	const heightOf = (p: number) => (span > 0.5 ? Math.min(1, Math.max(0, (p - pLo) / span)) : 0.5);

	// Lanes (dimensions 3+4), with hold clearance: a lane under a hold re-lanes to the
	// nearest free lane; a non-anchor with nowhere to go is dropped, never stacked.
	const laneFreeAt = [-Infinity, -Infinity, -Infinity, -Infinity];
	const notes: ChartNote[] = [];
	let lastY = 0.5;
	let lastChordT = -Infinity;
	for (const c of kept) {
		let y: number;
		let lane: number;
		if (c.voice === 'low') {
			y = 0;
			lane = 0;
		} else if (c.pitch === null) {
			y = lastY;
			lane = 1;
		} else {
			y = heightOf(c.pitch);
			lastY = y;
			lane = y < 0.5 ? 2 : 3;
		}
		let placed = -1;
		for (const cand of [lane, lane ^ 1, (lane + 2) % 4, (lane + 3) % 4]) {
			if (c.t >= laneFreeAt[cand]) {
				placed = cand;
				break;
			}
		}
		if (placed < 0) {
			if (!c.anchor) continue;
			placed = lane;
		}
		const r3 = (v: number) => Math.round(v * 1000) / 1000;
		notes.push({
			t: c.t,
			lane: placed,
			type: c.hold ? 'hold' : 'tap',
			dur: c.hold ? r3(c.dur) : 0,
			anchor: c.anchor,
			strength: r3(c.strength),
			voice: c.voice,
			y: r3(y),
			section: sectionAt(f, c.t)
		});
		if (c.hold) laneFreeAt[placed] = c.t + c.dur + 0.25;
		// Fever/Hell doubles (chords): where the music hits hardest. Fever keeps anchors
		// only; hell (quick-261213-density) also chords the strongest non-anchor hits —
		// two-hand hits are core expert-chart vocabulary.
		if (
			!c.hold &&
			c.t - lastChordT >= 0.3 && // chords are accents, not a second stream
			((difficulty === 'fever' && c.anchor && c.strength >= 0.75 && c.loud >= 0.6) ||
				(difficulty === 'hell' && c.strength >= 0.8 && c.loud >= 0.6 && (c.anchor || c.strength >= 0.88)))
		) {
			const l2 = placed === 0 ? 1 : 0;
			if (c.t >= laneFreeAt[l2]) { notes.push({ ...notes[notes.length - 1], lane: l2 }); lastChordT = c.t; }
		}
	}
	notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
	return { notes, source: lines.length > 0 ? 'lyric-audio' : 'audio', version };
}

function gridCandidates(duration: number, difficulty: Difficulty): Candidate[] {
	// No lyrics + no analysis (Hector screenshot 2026-12-23: empty hell lanes = defect):
	// a regular ear-predictable grid at the difficulty's target rate, never 1/sec flat.
	const out: Candidate[] = [];
	if (duration <= 1) return out;
	const step = TARGET_INTERVAL[difficulty];
	for (let t = Math.min(2, duration / 4); t <= duration - 0.2; t += step) {
		out.push({ t: Math.round(t * 1000) / 1000, priority: 2, anchor: false, hold: false, dur: 0, chorus: false, firstChorus: false });
	}
	return out;
}

/**
 * Lane assignment (§4.1.6): seeded, in time order. Never 3 same-lane in a row; doubles
 * only on chorus anchors (Fever/Hell by PRNG gate, Standard on the group's first
 * anchor only, Relaxed never); a hold's lane stays clear until holdEnd + 0.25s —
 * conflicting notes are re-laned, and only a non-anchor is ever dropped.
 */
/** quick-261223-goat: phrasing lane-walk — patterns move like a melody line
 *  (mostly stepwise ±1, sometimes stay, jumps reserved for anchors/chorus),
 *  never uniform-random teleporting. Seeded, deterministic per song. */
export function walkLane(rand: () => number, prevLane: number, accent: boolean): number {
	if (prevLane < 0) return Math.floor(rand() * 4);
	const r = rand();
	let delta: number;
	if (accent) delta = r < 0.25 ? 0 : r < 0.6 ? (rand() < 0.5 ? -1 : 1) : rand() < 0.5 ? -2 : 2;
	else delta = r < 0.15 ? 0 : r < 0.8 ? (rand() < 0.5 ? -1 : 1) : rand() < 0.5 ? -2 : 2;
	let lane = prevLane + delta;
	if (lane < 0) lane = -lane;
	if (lane > 3) lane = 6 - lane;
	return Math.max(0, Math.min(3, lane));
}

function laneAssign(
	kept: Candidate[],
	difficulty: Difficulty,
	songHash: string,
	version: number
): ChartNote[] {
	const rand = mulberry32(chartSeed(songHash, difficulty, version));
	// quick-261223-goat: lane-walk draws from its OWN stream so the doubles
	// gate's rand sequence (density contract) is untouched by pattern choice.
	const walkRand = mulberry32(chartSeed(songHash, difficulty, version) ^ 0x9e3779b9);
	const laneFreeAt = [-Infinity, -Infinity, -Infinity, -Infinity];
	const out: ChartNote[] = [];
	let prevLane = -1;
	let prevPrevLane = -1;

	const pickLane = (c: Candidate, avoid: number): number | null => {
		let lane = walkLane(walkRand, prevLane, c.anchor || c.chorus);
		if (lane === prevLane && lane === prevPrevLane) lane = (lane + 1 + Math.floor(rand() * 3)) % 4;
		// Try the drawn lane, then the others in rotation, for a hold-clear slot.
		for (let k = 0; k < 4; k++) {
			const cand = (lane + k) % 4;
			if (cand === avoid) continue;
			if (c.t >= laneFreeAt[cand]) return cand;
		}
		return c.anchor ? (avoid === 0 ? 1 : 0) : null; // anchors are never dropped
	};

	for (const c of kept) {
		const lane = pickLane(c, -1);
		if (lane === null) continue;
		out.push({ t: c.t, lane, type: c.hold ? 'hold' : 'tap', dur: c.hold ? c.dur : 0, anchor: c.anchor });
		if (c.hold) laneFreeAt[lane] = c.t + c.dur + 0.25;
		prevPrevLane = prevLane;
		prevLane = lane;

		// Doubles (§4.1.6): chorus anchors only.
		const wantsDouble =
			c.anchor &&
			!c.hold &&
			((difficulty === 'standard' && c.firstChorus) ||
				((difficulty === 'fever' || difficulty === 'hell') && c.chorus && rand() < (difficulty === 'hell' ? 0.355 : 0.5)));
		if (wantsDouble) {
			const lane2 = pickLane(c, lane);
			if (lane2 !== null && lane2 !== lane) {
				out.push({ t: c.t, lane: lane2, type: 'tap', dur: 0, anchor: true });
			}
		}
	}
	out.sort((a, b) => a.t - b.t || a.lane - b.lane);
	return out;
}

// ---- GROW-OUT hit geometry (Hector 2026-11-23 22:09, standing law for Song Beat) ----
// The shared skeleton EVERY skin renders by — skins change the skin, never this
// geometry. Each note starts INSIDE its hit box and GROWS outward, crossing the box's
// border and continuing outside: the distance travelled inside before the border
// EQUALS the distance travelled outside past it (approach and overshoot are mirror
// images around the border), and THE BORDER IS THE PERFECT LINE — the moment the
// growing note aligns with the border (signed offset 0) is the PERFECT hit moment;
// the judgment windows (§5.1) are symmetric around that crossing by construction.

/** Signed time of a note relative to song time: negative before its hit moment,
 *  0 AT the hit moment, positive after. (now − note.t) */
export interface GrowOutState {
	/** Note size as a multiple of the hit-box size: 0 at the window start (a point
	 *  inside the box), 1 exactly AT the border, 2 at the mirror end of the window. */
	scale: number;
	/** Signed distance from the border, in border units (box half-size = 1):
	 *  −1 at the window start, 0 at the border, +1 at the mirror end. */
	offset: number;
	/** Unsigned distance from the border — EQUAL at equal time offsets before and
	 *  after the perfect moment (the symmetry pin, songbeat-geometry.test.ts). */
	borderDistance: number;
	/** True only at the exact hit moment — border alignment IS perfect (§5.1). */
	atBorder: boolean;
	phase: 'approach' | 'perfect' | 'overshoot';
}

/** Grow-out state for a signed dt (now − note.t, seconds) over the approach window.
 *  Pure: same inputs → same geometry on every skin, so a skin switch mid-run can
 *  never change where a note sits relative to its border. */
export function growOut(signedDt: number, approachSec: number): GrowOutState {
	const window = approachSec > 0 ? approachSec : 1.6;
	const offset = signedDt / window;
	return {
		scale: 1 + offset,
		offset,
		borderDistance: Math.abs(offset),
		atBorder: signedDt === 0,
		phase: signedDt < 0 ? 'approach' : signedDt > 0 ? 'overshoot' : 'perfect'
	};
}


// ---- quick-261210-sbtime: THE hit-box border definition (Hector 2026-11-23 02:15 #3) ----
// "Box 由內到外（內外之定義係 border）". One definition, read by every skin and pinned by
// songbeat-timing-interlude.test.ts — no skin interprets its own box edge:
//   - The BORDER is the hit box's drawn border line. For box skins (Square / Round pads, the
//     Pulse stage) that is the box's own CSS border, its width carried in --hit-border; the
//     grow-out shape rests EXACTLY on it at scale 1 (inset: calc(-1 * var(--hit-border)), so the
//     shape's outer edge coincides with the box's outer border edge). For lane skins (Highway,
//     Rain, Character-Catch) it is the judge line.
//   - INSIDE = the shape still within the border (signedDt < 0, scale < 1, before the hit);
//     ON the border = signedDt 0 = PERFECT; OUTSIDE = grown past it (signedDt > 0, late).
//   - Distance is counted from the inside OUT (growOut.offset −1 → 0 → +1), and the judgment
//     windows are symmetric around the border, so "how far inside" and "how far outside" are
//     the same measure of early and late.
export type BorderSide = 'inside' | 'border' | 'outside';

export function borderSide(signedDt: number): BorderSide {
	return signedDt < 0 ? 'inside' : signedDt > 0 ? 'outside' : 'border';
}

/** The CSS a box skin's grow-out shape uses so its scale-1 edge sits ON the border. */
export const HIT_SHAPE_INSET = 'calc(-1 * var(--hit-border))';

// ---- quick-261210-sbtime: the lyric strip across an interlude ----
// The strip above the pads shows the line being sung. During pure music (a segment of
// lyrics-editor lyricInterludes — the SAME segments NpLyrics shows) it shows NO text (not the
// finished line, not the next one early, never a word like 間奏): it shows the interlude ring,
// and the next line enters exactly at its own time.
export type StripState =
	| { kind: 'line'; idx: number; text: string }
	| { kind: 'interlude'; segment: InterludeSegment; progress: number; remaining: number }
	| { kind: 'idle' };

/** Strip state at `clock` (LYRIC clock: audio time − lyric offset). Pure. */
export function stripStateAt(lines: readonly LyricLine[], segments: readonly InterludeSegment[], clock: number): StripState {
	const il = activeInterludeAt(segments, clock);
	if (il) return { kind: 'interlude', segment: il.segment, progress: il.progress, remaining: il.remaining };
	const a = activeLineAt(lines as LyricLine[], clock);
	if (a.idx >= 0 && lines[a.idx]) return { kind: 'line', idx: a.idx, text: lines[a.idx].text };
	return { kind: 'idle' };
}

// ---- judgment (§5.1) ----

export type Judgment = 'perfect' | 'great' | 'good' | 'miss';

export const WINDOW_PERFECT = 0.07;
export const WINDOW_GREAT = 0.13;
export const WINDOW_GOOD = 0.2;
export const MISS_AFTER = 0.22;

/** Judgment for a signed delta (tap − note, seconds), or null outside the GOOD window
 *  (the tap is then a ghost, §3.2). Boundaries are inclusive per the §9 pins. */
export function judgeDelta(dt: number): Judgment | null {
	const a = Math.abs(dt);
	if (a <= WINDOW_PERFECT) return 'perfect';
	if (a <= WINDOW_GREAT) return 'great';
	if (a <= WINDOW_GOOD) return 'good';
	return null;
}

export function weightOf(j: Judgment): number {
	return j === 'perfect' ? 1 : j === 'great' ? 0.7 : j === 'good' ? 0.3 : 0; // quick-261223-goat: Cytus TP weights 100/70/30
}

/** Grade from accuracy (§5.2 + quick-261223-goat SS tier, osu-style):
 *  SS ≥99 · S ≥95 · A ≥88 · B ≥75 · C ≥60 · D below. */
export function gradeOf(accuracy: number): string {
	return accuracy >= 0.9995 ? 'SS' : accuracy >= 0.95 ? 'S' : accuracy >= 0.9 ? 'A' : accuracy >= 0.8 ? 'B' : accuracy >= 0.7 ? 'C' : 'D'; // osu!mania thresholds; FC/AP separate badges
}

// ---- HP model (§5.3, challenge toggle ON only; hell drains faster per Hector 01:26) ----

export interface HpDeltas {
	miss: number;
	perfect: number;
	great: number;
}

export function hpDeltas(difficulty: Difficulty): HpDeltas {
	return difficulty === 'hell' ? { miss: -12, perfect: 1, great: 1 } : { miss: -8, perfect: 2, great: 1 };
}

// ---- run state (derived from note states, §2.1/§6) ----

export type NoteState = 'pending' | 'holding' | 'hit' | 'missed' | 'skipped';

export interface NoteRun {
	state: NoteState;
	judgment: Judgment | null;
	weight: number;
	/** Hold released at <60% — weight 0.4, combo resets, HP treats it as a miss (§5.1/§5.3). */
	broke: boolean;
	/** Song time the hold head was pressed (tap time incl. calibration), while holding. */
	holdStart: number | null;
	/** quick-261223-goat: signed hit delta (tap − note, sec) for early/late stats. */
	hitDelta: number | null;
}

export interface Run {
	chart: Chart;
	difficulty: Difficulty;
	challenge: boolean;
	notes: NoteRun[];
	/** quick-261130-drag: per-drag corridor progress, keyed by note index — owned and
	 *  re-derived by services/songbeat-trace.ts; absent on charts without drags. */
	trace?: Record<number, import('$lib/services/songbeat-trace').TraceProgress>;
}

/** quick-261213-dynamic: splice a full chart into a run that started on head-only
 *  (partial) features. Notes before `spliceT` keep their identity AND their judged state
 *  (the player may already have played them); notes from `spliceT` on come from the full
 *  chart, pending. The visible/approach window is never rewritten under the player. */
export function spliceRunChart(run: Run, full: Chart, spliceT: number): Run {
	const kept = run.chart.notes.filter((n) => n.t < spliceT);
	const appended = full.notes.filter((n) => n.t >= spliceT);
	const chart: Chart = { ...full, notes: [...kept, ...appended] };
	const next = createRun(chart, run.difficulty, run.challenge);
	for (let i = 0; i < kept.length; i++) next.notes[i] = run.notes[i];
	return next;
}

export function createRun(chart: Chart, difficulty: Difficulty, challenge: boolean): Run {
	return {
		chart,
		difficulty,
		challenge,
		notes: chart.notes.map(() => ({ state: 'pending', judgment: null, weight: 0, broke: false, holdStart: null, hitDelta: null }))
	};
}

export interface TapOutcome {
	kind: 'hit' | 'ghost';
	index: number;
	judgment: Judgment | null;
	/** Signed delta (tap − note) for the early/late hint; 0 for ghosts. */
	dt: number;
}

/**
 * A lane press. Judges the NEAREST pending note in the lane inside the GOOD window;
 * anything else is a ghost — it consumes nothing, breaks nothing (§3.2). `songTime`
 * is the audio-clock time; `calibrationSec` shifts Δt for device touch latency (§7).
 * Hold heads enter `holding`; resolution happens in tapUp / advanceRun.
 */
export function tapDown(run: Run, lane: number, songTime: number, calibrationSec = 0): TapOutcome {
	const tapT = songTime + calibrationSec;
	let best = -1;
	let bestDt = 0;
	let bestAbs = Infinity;
	for (let i = 0; i < run.chart.notes.length; i++) {
		const note = run.chart.notes[i];
		if (note.lane !== lane || note.type === 'drag' || run.notes[i].state !== 'pending') continue;
		const dt = tapT - note.t;
		const a = Math.abs(dt);
		if (a <= WINDOW_GOOD && a < bestAbs) {
			best = i;
			bestDt = dt;
			bestAbs = a;
		}
	}
	if (best < 0) return { kind: 'ghost', index: -1, judgment: null, dt: 0 };
	return judgeNoteAt(run, best, bestDt);
}

/**
 * quick-261130-drag: judge ONE chosen pending tap/hold note at signed delta `dt` — the
 * tail of tapDown, shared so the Trace skin (which picks its note by field position,
 * not by lane) runs the identical judgment path (ONE FUNCTION ONE PATH).
 */
export function judgeNoteAt(run: Run, best: number, bestDt: number): TapOutcome {
	const note = run.chart.notes[best];
	const nr = run.notes[best];
	const judgment = judgeDelta(bestDt);
	nr.judgment = judgment;
	nr.hitDelta = bestDt; // quick-261223-goat: timing stats
	if (note.type === 'hold') {
		nr.state = 'holding';
		nr.holdStart = note.t + bestDt; // = the press time (tap − note = bestDt)
		nr.weight = weightOf(judgment ?? 'miss');
	} else {
		nr.state = 'hit';
		nr.weight = weightOf(judgment ?? 'miss');
	}
	return { kind: 'hit', index: best, judgment, dt: bestDt };
}

/**
 * A lane release: resolves a holding note in that lane (§5.1). Released inside
 * [tail − 0.20, …] → full head weight; held ≥60% → weight capped at GREAT, combo
 * kept; held <60% → break (weight 0.4, broke=true). No holding note → no-op.
 */
export function tapUp(run: Run, lane: number, songTime: number, calibrationSec = 0): TapOutcome {
	const tapT = songTime + calibrationSec;
	for (let i = 0; i < run.chart.notes.length; i++) {
		const note = run.chart.notes[i];
		if (note.lane !== lane || note.type === 'drag' || run.notes[i].state !== 'holding') continue;
		const nr = run.notes[i];
		const tail = note.t + note.dur;
		nr.state = 'hit';
		if (tapT >= tail - 0.2) {
			// full head weight — nr.weight already carries it
		} else {
			const held = Math.max(0, tapT - note.t);
			const frac = note.dur > 0 ? held / note.dur : 1;
			if (frac >= 0.6) {
				nr.weight = Math.min(nr.weight, weightOf('great'));
			} else {
				nr.weight = weightOf('good');
				nr.judgment = 'good';
				nr.broke = true;
			}
		}
		nr.holdStart = null;
		return { kind: 'hit', index: i, judgment: nr.judgment, dt: 0 };
	}
	return { kind: 'ghost', index: -1, judgment: null, dt: 0 };
}

export interface AdvanceEvent {
	index: number;
	kind: 'miss' | 'hold-complete';
}

/**
 * Advance the run to `songTime`: pending taps (and unpressed hold heads) past
 * +MISS_AFTER become misses; holds still held at tail + 0.05 complete at full head
 * weight (§5.1). Idempotent at a frozen time (pause, §6).
 */
export function advanceRun(run: Run, songTime: number): AdvanceEvent[] {
	const events: AdvanceEvent[] = [];
	for (let i = 0; i < run.chart.notes.length; i++) {
		const note = run.chart.notes[i];
		const nr = run.notes[i];
		// quick-261130-drag: drags resolve by the corridor (songbeat-trace advanceTrace),
		// never by the head-miss / hold-tail rules below.
		if (note.type === 'drag') continue;
		if (nr.state === 'pending' && songTime > note.t + MISS_AFTER) {
			nr.state = 'missed';
			nr.judgment = 'miss';
			nr.weight = 0;
			events.push({ index: i, kind: 'miss' });
		} else if (nr.state === 'holding' && songTime >= note.t + note.dur + 0.05) {
			nr.state = 'hit';
			nr.holdStart = null;
			events.push({ index: i, kind: 'hold-complete' });
		}
	}
	return events;
}

/**
 * Seek re-derivation (§6): notes after the new time return to pending (judgments
 * revoked — stats recompute from states); pending notes fully before it become
 * skipped (excluded from N, never misses). Notes already resolved before the new
 * time keep their states.
 */
export function seekRun(run: Run, songTime: number): void {
	for (let i = 0; i < run.chart.notes.length; i++) {
		const note = run.chart.notes[i];
		const nr = run.notes[i];
		if (note.t > songTime) {
			nr.state = 'pending';
			nr.judgment = null;
			nr.weight = 0;
			nr.broke = false;
			nr.holdStart = null;
		} else if (nr.state === 'pending' || nr.state === 'holding' || nr.state === 'skipped') {
			if (note.t + MISS_AFTER < songTime) {
				nr.state = 'skipped';
				nr.judgment = null;
				nr.weight = 0;
				nr.broke = false;
				nr.holdStart = null;
			} else if (nr.state === 'skipped') {
				nr.state = 'pending';
			}
		}
	}
}

// ---- visible notes for the lane-field skins (Workstream F: Highway / Rain) ----

export interface VisibleNote {
	index: number;
	lane: number;
	t: number;
	type: ChartNote['type'];
	dur: number;
	/** GROW-OUT input (Hector 2026-11-23 22:09): now − note.t — negative while the
	 *  note approaches, 0 AT the judge line (the border = PERFECT), positive past it.
	 *  Lane skins position via growOut(signedDt, approachSec) and nothing else, so
	 *  travel inside the line mirrors travel outside it exactly. */
	signedDt: number;
	/** 0 at the approach-window start → 1 at the hit moment. */
	progress: number;
	holding: boolean;
	/** 0→1 across a hold's duration while it is being held. */
	holdProgress: number;
	/** Music dimensions (audio charts only): hit strength 0..1 and timbre band. */
	strength?: number;
	voice?: Voice;
}

/**
 * Every note a lane-field skin must draw at `now`: pending notes inside
 * [−MISS_AFTER, +approachSec] of their hit moment, plus holds currently being
 * held. Resolved notes (hit / missed / skipped) are never returned — the pop and
 * flash layers carry their feedback. Pure derivation from run state (§6): a
 * seek or pause re-derives the same field, nothing is cached.
 */
export function visibleNotes(run: Run, now: number, approachSec: number): VisibleNote[] {
	const out: VisibleNote[] = [];
	const window = approachSec > 0 ? approachSec : 1.6;
	for (let i = 0; i < run.chart.notes.length; i++) {
		const n = run.chart.notes[i];
		const st = run.notes[i].state;
		if (st === 'holding') {
			const p = n.dur > 0 ? Math.min(1, Math.max(0, (now - n.t) / n.dur)) : 1;
			out.push({ index: i, lane: n.lane, t: n.t, type: n.type, dur: n.dur, signedDt: now - n.t, progress: 1, holding: true, holdProgress: p, strength: n.strength, voice: n.voice });
		} else if (st === 'pending') {
			const dt = n.t - now;
			if (dt < -MISS_AFTER || dt > window) continue;
			out.push({
				index: i,
				lane: n.lane,
				t: n.t,
				type: n.type,
				dur: n.dur,
				signedDt: now - n.t,
				progress: Math.min(1, Math.max(0, 1 - dt / window)),
				holding: false,
				holdProgress: 0,
				strength: n.strength,
				voice: n.voice
			});
		}
	}
	return out;
}

// ---- Character-Catch chart (addendum-character-catch.md, Skin D) ----
// Every sung grapheme falls; the TARGET subset is what the core judges. The char
// chart is a pure function of (lines, duration, difficulty, songHash) exactly like
// the note chart (§4.2), and the run itself is built from the DERIVED note chart
// (charChartToNoteChart) — so judgment, scoring, HP and the fail state are the
// core's shared path, never a fork (addendum §1/§7). Per-character times are
// ESTIMATES inside each line's [time, end] window (§4.1.2's allocation), honestly
// labelled 'char-est' until the B4 char-span layer lands (addendum §2).

export interface CharNote {
	/** Estimated onset (seconds, lyric-clock) — the char's centre in its line window. */
	t: number;
	/** The sung unit: one CJK character, or one word in a spaced script (sbtime ruling 2). */
	ch: string;
	lane: number;
	/** True = a catch target (judged); false = lyric-stream glyph (never judged). */
	target: boolean;
}

export interface CharChart {
	chars: CharNote[];
	/** 'char-est' while onsets are estimated; B4 spans flip this to 'char' later. */
	source: 'char-est';
	version: number;
}

/**
 * The char chart (addendum §3): every sung grapheme of every line, in time order.
 * Onsets: each sung unit's pre-computed onset (precomputeLineTimings — sbtime, was the
 * slot centre (k + 0.5)/n), identical to the note chart's syllable fills.
 * Targets: line-start characters are anchors (always targets, exempt from
 * thinning — the §4.1.1 rule); every other character is a target iff it lands at
 * least MIN_INTERVAL[difficulty] after the last kept target — so 熱血 (fever)
 * keeps every character except a too-close pair's later one, which drops to
 * stream-only (the addendum's 0.21s floor merge), and 輕鬆/標準 thin to their
 * ≈0.45s / ≈0.30s densities. Lanes: the §4.1.6 seeded assignment family (same
 * chartSeed stream, same never-3-same-lane rule) run over the character sequence.
 */
export function generateCharChart(
	lines: readonly LyricLine[],
	duration: number,
	difficulty: Difficulty,
	songHash: string,
	version = CHART_VERSION
): CharChart {
	const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
	const raw: { t: number; ch: string; anchor: boolean }[] = [];
	// sbtime: one falling glyph per sung unit (CJK character / Latin word) at its pre-computed
	// ONSET inside the line's sung window — the same timetable as the note chart.
	for (const lt of precomputeLineTimings(lines ?? [], dur)) {
		lt.units.forEach((u, k) => raw.push({ t: u.t, ch: u.text, anchor: k === 0 }));
	}
	raw.sort((a, b) => a.t - b.t);

	const minInterval = { relaxed: 0.45, standard: 0.3, fever: 0.21, hell: 0.15 }[difficulty]; // char-catch target floors (addendum), independent of chart density
	const rand = mulberry32(chartSeed(songHash, difficulty, version));
	const walkRand = mulberry32(chartSeed(songHash, difficulty, version) ^ 0x9e3779b9);
	let lastTarget = -Infinity;
	let prevLane = -1;
	let prevPrevLane = -1;
	const chars: CharNote[] = raw.map((c) => {
		const target = c.anchor || c.t - lastTarget >= minInterval;
		if (target) lastTarget = c.t;
		let lane = walkLane(walkRand, prevLane, c.anchor);
		if (lane === prevLane && lane === prevPrevLane) lane = (lane + 1 + Math.floor(rand() * 3)) % 4;
		prevPrevLane = prevLane;
		prevLane = lane;
		return { t: c.t, ch: c.ch, lane, target };
	});
	return { chars, source: 'char-est', version };
}

/**
 * The run's chart for Character-Catch: the target characters, in order, as plain
 * tap notes. Target ordinal in this array IS the character's index among targets —
 * visibleChars relies on that 1:1 mapping to read run states back onto glyphs.
 * There are no holds in a char chart (addendum §1): one character = one tap.
 */
export function charChartToNoteChart(cc: CharChart): Chart {
	return {
		notes: cc.chars.filter((c) => c.target).map((c) => ({ t: c.t, lane: c.lane, type: 'tap' as const, dur: 0, anchor: false })),
		source: 'lyric-est',
		version: cc.version
	};
}

export type VisibleCharState = 'stream' | 'pending' | 'hit' | 'missed' | 'skipped';

/** A character as the skin draws it at one instant: the glyph + its grow-out
 *  input + (for targets) the run state that drives its caught/missed styling. */
export interface VisibleChar {
	index: number;
	ch: string;
	lane: number;
	t: number;
	target: boolean;
	signedDt: number;
	state: VisibleCharState;
}

/**
 * Every character inside the render window at `now`: from approachSec before its
 * onset to 1.2×approachSec past it (missed targets visibly fall THROUGH the line
 * and out of the field, addendum §4). Stream characters are never judged — their
 * state stays 'stream' whatever the run does. Pure derivation, like visibleNotes.
 */
export function visibleChars(cc: CharChart, run: Run | null, now: number, approachSec: number): VisibleChar[] {
	const out: VisibleChar[] = [];
	const window = approachSec > 0 ? approachSec : 1.6;
	const tail = window * 1.2;
	let ord = 0;
	for (let i = 0; i < cc.chars.length; i++) {
		const c = cc.chars[i];
		let state: VisibleCharState = 'stream';
		if (c.target) {
			const nr = run?.notes[ord];
			ord++;
			state = nr ? (nr.state === 'holding' ? 'pending' : nr.state) : 'pending';
		}
		const signedDt = now - c.t;
		if (signedDt < -window || signedDt > tail) continue;
		out.push({ index: i, ch: c.ch, lane: c.lane, t: c.t, target: c.target, signedDt, state });
	}
	return out;
}

// ---- derived stats (§5.2/§5.3) ----

export interface RunStats {
	total: number;
	/** Resolved for scoring: hit + missed (skipped excluded from N, §5.2). */
	resolved: number;
	/** Settled either way (hit + missed + skipped) — the completion measure. */
	settled: number;
	counts: Record<Judgment, number>;
	combo: number;
	maxCombo: number;
	accuracy: number;
	score: number;
	grade: string;
	/** Challenge mode only: derived HP (100 start). Casual runs report 100 untouched. */
	hp: number;
	failed: boolean;
	/** True once every note is settled and at least one note exists. */
	complete: boolean;
	/** quick-261223-goat: hits pressed early (dt < -10ms) / late (dt > +10ms). */
	early: number;
	late: number;
	/** Mean signed hit delta in ms (negative = rushing); 0 with no hits. */
	meanDeltaMs: number;
	/** Every resolved note hit, no miss/break, chart complete. */
	fullCombo: boolean;
	/** Every resolved note PERFECT (Deemo All Charming / Cytus Million Master). */
	allPerfect: boolean;
}

export function runStats(run: Run): RunStats {
	const counts: Record<Judgment, number> = { perfect: 0, great: 0, good: 0, miss: 0 };
	let combo = 0;
	let maxCombo = 0;
	let weightSum = 0;
	let resolved = 0;
	let settled = 0;
	let hp = 100;
	let failed = false;
	const deltas = hpDeltas(run.difficulty);

	for (let i = 0; i < run.chart.notes.length; i++) {
		const nr = run.notes[i];
		if (nr.state === 'skipped') {
			settled++;
			continue;
		}
		if (nr.state !== 'hit' && nr.state !== 'missed') continue;
		settled++;
		resolved++;
		weightSum += nr.weight;
		// HP moves only until the round ends: once HP reaches 0 the run is over, and
		// notes resolved later (a seek artefact in derived state) cannot revive it.
		if (nr.state === 'missed') {
			counts.miss++;
			combo = 0;
			if (run.challenge && !failed) hp += deltas.miss;
		} else {
			const j = nr.judgment ?? 'good';
			counts[j]++;
			if (nr.broke) {
				combo = 0;
				if (run.challenge && !failed) hp += deltas.miss;
			} else {
				combo++;
				if (combo > maxCombo) maxCombo = combo;
				if (run.challenge && !failed) {
					if (j === 'perfect') hp += deltas.perfect;
					else if (j === 'great') hp += deltas.great;
				}
			}
		}
		if (run.challenge && !failed) {
			hp = Math.min(100, hp);
			if (hp <= 0) {
				hp = 0;
				failed = true;
			}
		}
	}

	// quick-261223-goat: early/late timing profile from recorded hit deltas.
	let early = 0;
	let late = 0;
	let deltaSum = 0;
	let deltaN = 0;
	for (const nr of run.notes) {
		if (nr.state !== 'hit' || nr.hitDelta === null) continue;
		deltaSum += nr.hitDelta;
		deltaN++;
		if (nr.hitDelta < -0.01) early++;
		else if (nr.hitDelta > 0.01) late++;
	}
	const accuracy = resolved > 0 ? weightSum / resolved : 0;
	const score = resolved > 0 ? Math.round(900_000 * (weightSum / resolved) + 100_000 * (maxCombo / resolved)) : 0;
	return {
		total: run.chart.notes.length,
		resolved,
		settled,
		counts,
		combo,
		maxCombo,
		accuracy,
		score,
		grade: gradeOf(accuracy),
		hp: run.challenge ? hp : 100,
		failed: run.challenge && failed,
		complete: run.chart.notes.length > 0 && settled >= run.chart.notes.length,
		early,
		late,
		meanDeltaMs: deltaN > 0 ? Math.round((deltaSum / deltaN) * 1000) : 0,
		fullCombo:
			run.chart.notes.length > 0 &&
			settled >= run.chart.notes.length &&
			counts.miss === 0 &&
			!run.notes.some((n) => n.broke),
		allPerfect: resolved > 0 && counts.perfect === resolved
	};
}

// ---- settings (§7) ----

export interface SongBeatSettings {
	/** Active skin (brief §2.3) — a renderer choice only; switching mid-run preserves
	 *  every note state because skins own no run state (§2.2). Default 'square'. */
	skin: SongBeatSkinId;
	difficulty: Difficulty;
	/** 挑戰模式 — the fail state lives here, default OFF (Amendment C). */
	challenge: boolean;
	approachSec: number;
	calibrationMs: number;
	mirror: boolean;
	/** 純音樂模式 (quick-261130-audiogen): chart from the music alone, lyrics ignored —
	 *  the same engine with the lyric input switched off. Default OFF (lyrics + music). */
	musicOnly: boolean;
	/** quick-261223-upnext (Hector 2026-12-23: "Allow to hide up next list so the
	 *  game field can take more space and centered"): on split layouts (mid/wide)
	 *  the Up Next column hides while the game tab is open and the playfield
	 *  expands + centres. Default OFF = today's layout exactly. */
	hideUpNext: boolean;
}

export const SONGBEAT_SETTINGS_KEY = 'openmusic:songbeat:v1';

export const APPROACH_OPTIONS: readonly number[] = [2.0, 1.6, 1.25];

export const DEFAULT_SONGBEAT_SETTINGS: SongBeatSettings = {
	skin: 'square',
	difficulty: 'standard',
	challenge: false,
	approachSec: 1.6,
	calibrationMs: 0,
	mirror: false,
	musicOnly: false,
	hideUpNext: false
};

/** Never-throw per-field parse (house pattern, mirrors parseTapAlongSettings). */
export function parseSongBeatSettings(raw: string | null): SongBeatSettings {
	const d = DEFAULT_SONGBEAT_SETTINGS;
	if (!raw) return { ...d };
	try {
		const v = JSON.parse(raw) as Partial<SongBeatSettings>;
		return {
			skin: isSongBeatSkinId(v.skin) ? v.skin : d.skin,
			difficulty: DIFFICULTIES.includes(v.difficulty as Difficulty) ? (v.difficulty as Difficulty) : d.difficulty,
			challenge: typeof v.challenge === 'boolean' ? v.challenge : d.challenge,
			approachSec:
				typeof v.approachSec === 'number' && APPROACH_OPTIONS.includes(v.approachSec) ? v.approachSec : d.approachSec,
			calibrationMs:
				typeof v.calibrationMs === 'number' && Number.isFinite(v.calibrationMs)
					? Math.min(150, Math.max(-150, Math.round(v.calibrationMs)))
					: d.calibrationMs,
			mirror: typeof v.mirror === 'boolean' ? v.mirror : d.mirror,
			musicOnly: typeof v.musicOnly === 'boolean' ? v.musicOnly : d.musicOnly,
		hideUpNext: typeof v.hideUpNext === 'boolean' ? v.hideUpNext : d.hideUpNext
		};
	} catch {
		return { ...d };
	}
}

export function serializeSongBeatSettings(s: SongBeatSettings): string {
	return JSON.stringify(s);
}

// ---- bests (§5.4: per song + difficulty + MODE — casual and challenge never merge) ----

export type BeatMode = 'casual' | 'challenge';

export function bestKey(songHash: string, difficulty: Difficulty, mode: BeatMode): string {
	return `openmusic:songbeat:best:v1:${songHash}:${difficulty}:${mode}`;
}

export interface BestRecord {
	score: number;
	grade: string;
	accuracy: number;
	maxCombo: number;
}

export function parseBest(raw: string | null): BestRecord | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as Partial<BestRecord>;
		if (typeof v.score !== 'number' || !Number.isFinite(v.score)) return null;
		return {
			score: v.score,
			grade: typeof v.grade === 'string' ? v.grade : '',
			accuracy: typeof v.accuracy === 'number' ? v.accuracy : 0,
			maxCombo: typeof v.maxCombo === 'number' ? v.maxCombo : 0
		};
	} catch {
		return null;
	}
}

/** A best is written only by a completed run with ≥90% of the chart resolved (§5.4);
 *  a failed run never writes one, at any %. */
export function bestEligible(stats: RunStats): boolean {
	return !stats.failed && stats.complete && stats.total > 0 && stats.resolved / stats.total >= 0.9;
}

// ---- chart cache (§4.2: an optimisation, never a source of truth) ----

/** sbtime: the key carries the chart version, and the lyric offset when one is set — charts
 *  are built on the AUDIO clock (lines shifted by the offset), so a new offset is a new chart. */
function offsetSeg(offsetSec: number): string {
	const cs = Math.round((Number.isFinite(offsetSec) ? offsetSec : 0) * 100);
	return cs ? `:o${cs}` : '';
}

export function chartCacheKey(songHash: string, difficulty: Difficulty, offsetSec = 0): string {
	return `openmusic:songbeat:chart:v${CHART_VERSION}:${songHash}:${difficulty}${offsetSeg(offsetSec)}`;
}

export function serializeChart(chart: Chart): string {
	return JSON.stringify(chart);
}

/** Char-chart cache key (addendum §3): the note scheme + a `:char:` segment. */
export function charChartCacheKey(songHash: string, difficulty: Difficulty, offsetSec = 0): string {
	return `openmusic:songbeat:chart:v${CHART_VERSION}:${songHash}:char:${difficulty}${offsetSeg(offsetSec)}`;
}

export function serializeCharChart(cc: CharChart): string {
	return JSON.stringify(cc);
}

export function parseCharChart(raw: string | null): CharChart | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as CharChart;
		if (!v || !Array.isArray(v.chars) || v.source !== 'char-est') return null;
		if (v.version !== CHART_VERSION) return null; // sbtime: a stale-version chart regenerates
		for (const c of v.chars) {
			if (typeof c.t !== 'number' || typeof c.ch !== 'string' || typeof c.lane !== 'number' || typeof c.target !== 'boolean') return null;
		}
		return { chars: v.chars, source: 'char-est', version: typeof v.version === 'number' ? v.version : CHART_VERSION };
	} catch {
		return null;
	}
}

export function parseChart(raw: string | null): Chart | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as Chart;
		if (!v || !Array.isArray(v.notes) || !CHART_SOURCES.includes(v.source)) return null;
		if (v.version !== CHART_VERSION) return null; // sbtime: a stale-version chart regenerates
		for (const n of v.notes) {
			if (typeof n.t !== 'number' || typeof n.lane !== 'number' || (n.type !== 'tap' && n.type !== 'hold')) return null;
		}
		return { notes: v.notes, source: v.source, version: typeof v.version === 'number' ? v.version : CHART_VERSION };
	} catch {
		return null;
	}
}
