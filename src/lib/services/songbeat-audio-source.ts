// quick-261130-audiogen: the BROWSER half of Song Beat's music analysis — bytes in, features
// out. Fetches the same audio the user hears (the element's blob: when offline, else the
// network URL, proxy fallback second — the download path's CORS posture), decodes it at
// ANALYSIS_RATE mono through an OfflineAudioContext (decode only: playback stays on the
// native <audio> element, untouched), and runs the pure analyser in a module Worker.
//
// PRECOMPUTE (todo: 唔准臨場即算): the game asks for features when the track loads and
// starts the run only once they are ready (or have honestly failed → the lyric/grid chart,
// labelled in the HUD). Results are cached per track uid for the session.
import { analyzeSamples, ANALYSIS_RATE, type AudioFeatures } from './songbeat-audio';

/** Longest song we analyse (memory guard: 15 min mono @ 22.05 kHz ≈ 80 MB of floats). */
export const MAX_ANALYSIS_SEC = 15 * 60;
/** Whole pipeline budget; past it the game starts on the lyric/grid chart instead. */
export const ANALYSIS_TIMEOUT_MS = 30_000;

/**
 * Candidate URLs for the bytes, best first — pure, so the ordering is pinned by tests:
 * the element's current blob: (local bytes, no network), then the network URL actually
 * attached, then the track's proxy fallback, then its audioUrl. Playlists (HLS) are
 * skipped: they are text, not decodable audio. Duplicates and empties dropped.
 */
export function analysisUrls(currentSrc: string | null, track: { audioUrl?: string | null; proxyUrl?: string | null } | null): string[] {
	const out: string[] = [];
	const push = (u: string | null | undefined) => {
		if (!u || out.includes(u)) return;
		if (/\.m3u8(\?|$)/i.test(u)) return;
		if (!/^(blob:|https?:|\/)/i.test(u)) return;
		out.push(u);
	};
	if (currentSrc?.startsWith('blob:')) push(currentSrc);
	push(currentSrc);
	push(track?.proxyUrl);
	push(track?.audioUrl);
	return out;
}

/** Equal-power mono downmix of decoded channels. */
export function downmix(channels: Float32Array[]): Float32Array {
	if (channels.length === 1) return channels[0];
	const n = Math.min(...channels.map((c) => c.length));
	const out = new Float32Array(n);
	const g = 1 / channels.length;
	for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] * g;
	return out;
}

async function fetchBytes(urls: string[], signal: AbortSignal): Promise<ArrayBuffer | null> {
	for (const u of urls) {
		try {
			// no-cache: audio bytes on a signed url
			const r = await fetch(u, { signal });
			if (!r.ok) continue;
			const b = await r.arrayBuffer();
			if (b.byteLength > 1024) return b;
		} catch {
			if (signal.aborted) return null;
		}
	}
	return null;
}

async function decode(bytes: ArrayBuffer): Promise<Float32Array | null> {
	const OAC: typeof OfflineAudioContext | undefined =
		typeof OfflineAudioContext !== 'undefined'
			? OfflineAudioContext
			: (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
	if (!OAC) return null;
	// decodeAudioData resamples to the context's rate — the analysis rate, directly.
	const ctx = new OAC(1, 1, ANALYSIS_RATE);
	const buf = await new Promise<AudioBuffer>((resolve, reject) => {
		const p = ctx.decodeAudioData(bytes, resolve, reject);
		if (p && typeof p.then === 'function') p.then(resolve, reject);
	});
	if (buf.duration > MAX_ANALYSIS_SEC) return null;
	const ch: Float32Array[] = [];
	for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
	return downmix(ch);
}

let workerSeq = 0;
function analyzeInWorker(samples: Float32Array): Promise<AudioFeatures> {
	let w: Worker;
	try {
		w = new Worker(new URL('./songbeat-audio.worker.ts', import.meta.url), { type: 'module' });
	} catch {
		return Promise.resolve(analyzeSamples(samples, ANALYSIS_RATE)); // no Worker: main thread
	}
	const id = ++workerSeq;
	return new Promise<AudioFeatures>((resolve, reject) => {
		w.onmessage = (e: MessageEvent<{ id: number; features?: AudioFeatures; error?: string }>) => {
			if (e.data.id !== id) return;
			w.terminate();
			if (e.data.features) resolve(e.data.features);
			else reject(new Error(e.data.error ?? 'analysis failed'));
		};
		w.onerror = () => {
			w.terminate();
			// A Worker that cannot load its module still leaves the main thread able to do it.
			try {
				resolve(analyzeSamples(samples, ANALYSIS_RATE));
			} catch (err) {
				reject(err);
			}
		};
		w.postMessage({ id, samples, rate: ANALYSIS_RATE });
	});
}

const cache = new Map<string, Promise<AudioFeatures | null>>();
const CACHE_MAX = 4;

/** quick-261213-dynamic (Hector 2026-12-13: "can it be faster to be playable, dynamic
 *  loading not preloading?"): the head of the song is analysed first and handed over as
 *  partial features, so the game is playable on a real audio chart while the rest of the
 *  song finishes analysing behind it. The full features then splice in (NpGame). */
export const PARTIAL_HEAD_SEC = 45;

/** Session-cached features for a track. Never throws: null = analysis unavailable.
 *  `onPartial` receives head-only features (onsets within PARTIAL_HEAD_SEC, full duration)
 *  as soon as they exist; the promise still resolves with the complete features. */
export function loadFeatures(
	key: string,
	urls: string[],
	onPartial?: (f: AudioFeatures) => void
): Promise<AudioFeatures | null> {
	const hit = cache.get(key);
	if (hit) return hit;
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), ANALYSIS_TIMEOUT_MS);
	const job = (async () => {
		try {
			if (!urls.length) return null;
			const bytes = await fetchBytes(urls, ctl.signal);
			if (!bytes || ctl.signal.aborted) return null;
			const samples = await decode(bytes);
			if (!samples || ctl.signal.aborted) return null;
			// Dynamic loading: head first (playable), full song behind it. A song that fits
			// in the head window skips the partial — the full pass IS the head pass.
			if (onPartial && samples.length > PARTIAL_HEAD_SEC * ANALYSIS_RATE * 1.2) {
				try {
					const head = await analyzeInWorker(samples.slice(0, PARTIAL_HEAD_SEC * ANALYSIS_RATE));
					if (!ctl.signal.aborted && head.onsets.length > 0) {
						onPartial({ ...head, duration: samples.length / ANALYSIS_RATE });
					}
				} catch {
					/* partial is an optimisation; the full pass below is the truth */
				}
			}
			const f = await Promise.race([
				analyzeInWorker(samples),
				new Promise<null>((r) => ctl.signal.addEventListener('abort', () => r(null)))
			]);
			return f && f.onsets.length > 0 ? f : null;
		} catch {
			return null;
		} finally {
			clearTimeout(timer);
		}
	})();
	cache.set(key, job);
	// A failure is not cached forever: a later visit (new URL, back online) may succeed.
	void job.then((f) => {
		if (!f) cache.delete(key);
	});
	while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
	return job;
}
