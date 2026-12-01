// quick-261130-drag: where the Trace skin's pitch contour comes from — the song's OWN
// audio, analysed before play (precompute; never computed live inside the game loop).
// Bytes: the offline copy when downloaded (blob-store), else one same-origin/CORS fetch of
// the track's download URL (proxyUrl ?? audioUrl — the download path's own choice). Decode
// via an OfflineAudioContext at the analysis rate (the browser resamples; no playback
// element, no second <audio>, nothing touches the audio session — the 2026-11-30
// mid-play-silence lesson). Analysis runs in chunks that yield to the event loop.
//
// Never throws: any failure (HLS playlist, CORS, decode error, no WebAudio) resolves
// null and the caller falls back to the honest estimated contour, labelled in the HUD.
import { browser } from '$app/environment';
import { get as getBlob } from '$lib/services/blob-store';
import {
	PITCH_SAMPLE_RATE,
	cleanContour,
	contourFrameCount,
	rawContourFrames,
	contourCacheKey,
	serializeContour,
	parseContour,
	type PitchPoint
} from '$lib/services/songbeat-trace';

export interface PitchSourceTrack {
	uid: string;
	audioUrl: string | null;
	proxyUrl?: string | null;
}

const inflight = new Map<string, Promise<PitchPoint[] | null>>();
const CHUNK_FRAMES = 160;

function lsGet(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
function lsSet(key: string, v: string): void {
	try {
		localStorage.setItem(key, v);
	} catch {
		/* quota / private mode — the contour is just recomputed next time */
	}
}

async function audioBytes(track: PitchSourceTrack): Promise<ArrayBuffer | null> {
	try {
		const blob = await getBlob(track.uid);
		if (blob) return await blob.arrayBuffer();
	} catch {
		/* fall through to the network */
	}
	const url = track.proxyUrl ?? track.audioUrl;
	if (!url || /\.m3u8(\?|$)/i.test(url)) return null;
	try {
		const resp = await fetch(url);
		if (!resp.ok) return null;
		const buf = await resp.arrayBuffer();
		return buf.byteLength > 1024 ? buf : null;
	} catch {
		return null;
	}
}

async function decodeMono(bytes: ArrayBuffer): Promise<Float32Array | null> {
	const g = globalThis as unknown as { OfflineAudioContext?: typeof OfflineAudioContext; webkitOfflineAudioContext?: typeof OfflineAudioContext };
	const Ctor = g.OfflineAudioContext ?? g.webkitOfflineAudioContext;
	if (!Ctor) return null;
	try {
		const ctx = new Ctor(1, 1, PITCH_SAMPLE_RATE);
		const audio = await ctx.decodeAudioData(bytes);
		const n = audio.length;
		const mono = new Float32Array(n);
		for (let c = 0; c < audio.numberOfChannels; c++) {
			const ch = audio.getChannelData(c);
			for (let i = 0; i < n; i++) mono[i] += ch[i] / audio.numberOfChannels;
		}
		// Light pre-emphasis (first difference) tilts away from bass/kick energy so the
		// melody line dominates the autocorrelation.
		for (let i = n - 1; i > 0; i--) mono[i] = mono[i] - 0.9 * mono[i - 1];
		return audio.sampleRate === PITCH_SAMPLE_RATE ? mono : null;
	} catch {
		return null;
	}
}

const yieldTick = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * The contour for a song, cached per songHash (localStorage, an optimisation only).
 * Concurrent callers share one analysis. Resolves null when the audio is unavailable.
 */
export function loadPitchContour(track: PitchSourceTrack, songHash: string): Promise<PitchPoint[] | null> {
	if (!browser || !songHash) return Promise.resolve(null);
	const cached = parseContour(lsGet(contourCacheKey(songHash)));
	if (cached && cached.length) return Promise.resolve(cached);
	const live = inflight.get(songHash);
	if (live) return live;
	const job = (async () => {
		const bytes = await audioBytes(track);
		if (!bytes) return null;
		const samples = await decodeMono(bytes);
		if (!samples) return null;
		const total = contourFrameCount(samples.length, PITCH_SAMPLE_RATE);
		const raw: PitchPoint[] = [];
		for (let k = 0; k < total; k += CHUNK_FRAMES) {
			raw.push(...rawContourFrames(samples, PITCH_SAMPLE_RATE, k, Math.min(total, k + CHUNK_FRAMES)));
			await yieldTick();
		}
		const contour = cleanContour(raw);
		if (contour.some((p) => p.midi !== null)) lsSet(contourCacheKey(songHash), serializeContour(contour));
		return contour;
	})()
		.catch(() => null)
		.finally(() => inflight.delete(songHash));
	inflight.set(songHash, job);
	return job;
}
