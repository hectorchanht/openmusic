// source-rank — which source to ask first, from what each one actually did on this device (conv-753,
// Hector 2026-11-03: rank by real resolve speed and quality, never a fixed named-source order).
//
// Every real adapter call made by catalog.ts reports here. Per source we keep three running averages
// (EWMA, as TCP smooths its round-trip time): search ms, resolve ms, and how good the answer was.
// The rank is the expected time to a good answer: (search + resolve) / quality. A source with no
// samples sits on its PLAYBACK_ORDER seat's prior, so a fresh install walks the order we had before,
// and equals keep that order.
//
// The last-resort floor (user uploads, indie catalogs, ringtone pipes) never outranks a full catalog:
// they are fast because they serve something else, and fast but wrong is worthless (conv-669).
//
// Not the traffic ledger (services/traffic): that one meters capacity and trips breakers.
import { PLAYBACK_ORDER } from './source-order';
import type { SourceId } from './types';

const KEY = 'openmusic:source-rank:v1';
const ALPHA = 0.3;
/** Below this nothing left the device (a memo, a closed health gate): not a measurement. */
const MIN_REAL_MS = 20;
/** A frozen background tab reports minutes. */
const MAX_MS = 15_000;
/** A source judged bad yesterday gets a fresh start. */
const TTL_MS = 24 * 60 * 60_000;
/** List ranking holds still this long, so rows do not swap source while the user looks at them. */
const LIST_HOLD_MS = 5 * 60_000;
const MIN_QUALITY = 0.1;

const LAST_RESORT: ReadonlySet<SourceId> = new Set<SourceId>([
	'fivesing', 'jamendo', 'audius', 'suyin', 'bandcamp', 'archive', 'ccmixter', 'bilibili', 'ytmusic'
]);

interface Stat {
	search: number;
	resolve: number;
	quality: number;
	at: number;
}
export interface Sample {
	search?: number;
	resolve?: number;
	/** 0 = no audio came back, 1 = a full lossless song. */
	quality?: number;
	/** The call was cut off: its time is only a lower bound, so it can slow a source down, never speed it up. */
	cut?: boolean;
}

let stats: Map<SourceId, Stat> | null = null;
let held: { order: SourceId[]; at: number } | null = null;

/** Seats are 120 ms apart: small enough that one clearly faster source moves up within a few calls. */
const prior = (id: SourceId): Stat => ({
	search: 800 + 120 * PLAYBACK_ORDER.indexOf(id),
	resolve: 800,
	quality: 0.8,
	at: 0
});

function load(): Map<SourceId, Stat> {
	if (stats) return stats;
	stats = new Map();
	try {
		const raw = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}') as Record<string, Stat>;
		for (const id of PLAYBACK_ORDER) {
			const s = raw[id];
			if (s && [s.search, s.resolve, s.quality, s.at].every(Number.isFinite)) stats.set(id, s);
		}
	} catch {
		// no storage (edge, private mode) or a damaged record: start from the priors
	}
	return stats;
}

function statOf(id: SourceId): Stat {
	const s = load().get(id);
	return s && Date.now() - s.at < TTL_MS ? s : prior(id);
}

/** Record one real call. Never throws. */
export function recordSource(id: SourceId, sample: Sample): void {
	const s = { ...statOf(id) };
	const mix = (old: number, x: number) => old + ALPHA * (x - old);
	let used = false;
	for (const k of ['search', 'resolve'] as const) {
		const ms = sample[k];
		if (ms === undefined || ms < MIN_REAL_MS || (sample.cut && ms <= s[k])) continue;
		s[k] = mix(s[k], Math.min(ms, MAX_MS));
		used = true;
	}
	if (sample.quality !== undefined) {
		s.quality = mix(s.quality, sample.quality);
		used = true;
	}
	if (!used) return;
	s.at = Date.now();
	load().set(id, s);
	try {
		globalThis.localStorage?.setItem(KEY, JSON.stringify(Object.fromEntries(load())));
	} catch {
		// quota or private mode: the ranking still holds for this session
	}
}

const cost = (id: SourceId): number => {
	const s = statOf(id);
	return (s.search + s.resolve) / Math.max(MIN_QUALITY, s.quality);
};

/**
 * Run one adapter call and record how it went. `judge` grades an answer (omit it for a search: no
 * rows means the song is absent, not that the source is bad). An instant answer never reached the
 * source (a memo, a closed health gate), so it says nothing. Rethrows what `run` throws.
 */
export async function measured<T>(
	id: SourceId,
	kind: 'search' | 'resolve',
	signal: AbortSignal,
	run: () => Promise<T>,
	judge?: (v: T) => number
): Promise<T> {
	const t0 = Date.now();
	try {
		const v = await run();
		const ms = Date.now() - t0;
		if (ms >= MIN_REAL_MS) recordSource(id, signal.aborted ? { [kind]: ms, cut: true } : { [kind]: ms, quality: judge?.(v) });
		return v;
	} catch (e) {
		// Offline is nobody's fault, and a cut-off call proves only that it was slow.
		const ms = Date.now() - t0;
		if (signal.aborted) recordSource(id, { [kind]: ms, cut: true });
		else if (ms >= MIN_REAL_MS && globalThis.navigator?.onLine !== false) recordSource(id, { quality: 0 });
		throw e;
	}
}

/** `ids` best first: full catalogs before the last-resort floor, each by expected time to a good answer. */
export function rankSources(ids: readonly SourceId[]): SourceId[] {
	return ids
		.map((id) => ({ id, floor: LAST_RESORT.has(id) ? 1 : 0, cost: cost(id), seat: PLAYBACK_ORDER.indexOf(id) }))
		.sort((a, b) => a.floor - b.floor || a.cost - b.cost || a.seat - b.seat)
		.map((x) => x.id);
}

/** The measured counterpart of playbackRank for sorting a list on screen. Higher = better. */
export function listRank(id: SourceId): number {
	if (!held || Date.now() - held.at > LIST_HOLD_MS) held = { order: rankSources(PLAYBACK_ORDER), at: Date.now() };
	const i = held.order.indexOf(id);
	return i < 0 ? -1 : held.order.length - i;
}

/** TEST-ONLY. */
export function __resetSourceRank(): void {
	stats = null;
	held = null;
	try {
		globalThis.localStorage?.removeItem(KEY);
	} catch {
		// nothing stored
	}
}
