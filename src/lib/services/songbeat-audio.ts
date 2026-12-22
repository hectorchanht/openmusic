// quick-261130-audiogen: Song Beat — the game GROWS OUT OF THE MUSIC (Hector 2026-11-23 17:03:
// 「遊戲應該感應/根據音樂聲量/高低等等維度去生出，甚至有模式係單靠音樂去生 game」).
//
// This file is the PURE analysis half of the ONE ENGINE: mono PCM in → AudioFeatures out.
// DOM-free and store-free (node-testable with synthesized fixtures, like songbeat.ts). The
// chart half lives in songbeat.ts (generateChart(…, features)) so lyric mode and music-only
// mode are the same generator with lyrics as one optional input dimension, never a second,
// weaker game. The browser half (fetch + decode) is songbeat-audio-source.ts.
//
// Dimensions extracted (todo §生成維度 1–6):
//  1. rhythm / onset    — spectral-flux onsets, adaptive threshold: no onset → no hit.
//  2. loudness envelope — smoothed RMS dB, normalised 0..1 per song: drives density + strength.
//  3. pitch contour     — harmonic-product-spectrum pitch at each onset (MIDI, null = unpitched).
//  4. timbre / band     — low-band (<250 Hz: kick/bass) vs upper-band share of the onset's flux.
//  5. section change    — novelty over 0.5 s blocks (loudness/density/band/brightness).
//  6. density & silence — onsets inside near-silent frames are rejected (rest stays rest).
//  7. melody contour    — quick-261130-drag: a DENSE pitch line (songbeat-pitch.ts, every
//     50 ms) — the Drag/Trace action's track. Same decode, same worker: one analysis.
//
// Everything is PRECOMPUTED once per song before a run starts (todo: 唔准臨場即算).

import { extractPitchContour, packContour, unpackContour, type PackedContour, type PitchPoint } from './songbeat-pitch';

export const AUDIO_ENGINE_VERSION = 1;
/** Analysis sample rate — callers decode/resample to this (22.05 kHz keeps a 5-min song ≈ 26 MB). */
export const ANALYSIS_RATE = 22050;
const N = 1024; // flux window (46 ms @ 22.05 kHz)
const HOP = 512; // 23 ms frame step
const PITCH_N = 4096; // pitch window (186 ms, 5.4 Hz bins)
const LOW_HZ = 250;

export type Voice = 'low' | 'high';

export interface Onset {
	/** Seconds (audio clock). */
	t: number;
	/** 0..1 — onset salience × loudness at that moment. */
	strength: number;
	/** Timbre/band dimension: 'low' = drums/bass, 'high' = voice/lead. */
	voice: Voice;
	/** Fractional MIDI note at the onset, or null when unpitched (drum hit, noise). */
	pitch: number | null;
}

export interface AudioFeatures {
	version: number;
	duration: number;
	/** Seconds per loudness frame. */
	frameSec: number;
	/** Smoothed loudness per frame, 0 (silence/floor) … 1 (the song's loud ceiling). */
	loudness: number[];
	onsets: Onset[];
	/** Section boundary times, always starting with 0 (verse→chorus etc.). */
	sections: number[];
	/** quick-261130-drag (dimension 7): dense melody contour, packed. Optional so a features
	 *  object from before the Drag/Trace action still parses (it simply has no track). */
	contour?: PackedContour;
}

// ---- FFT (iterative radix-2, real input via complex arrays) ----

const fftCache = new Map<number, { rev: Uint32Array; cos: Float64Array; sin: Float64Array; win: Float64Array; re: Float64Array; im: Float64Array }>();
function fftPlan(n: number) {
	let p = fftCache.get(n);
	if (p) return p;
	const bits = Math.log2(n);
	const rev = new Uint32Array(n);
	for (let i = 0; i < n; i++) {
		let r = 0;
		for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
		rev[i] = r;
	}
	const cos = new Float64Array(n / 2);
	const sin = new Float64Array(n / 2);
	for (let i = 0; i < n / 2; i++) {
		cos[i] = Math.cos((-2 * Math.PI * i) / n);
		sin[i] = Math.sin((-2 * Math.PI * i) / n);
	}
	const win = new Float64Array(n);
	for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
	p = { rev, cos, sin, win, re: new Float64Array(n), im: new Float64Array(n) };
	fftCache.set(n, p);
	return p;
}

/** Magnitude spectrum (bins 0..n/2) of a Hann-windowed frame starting at `start`. */
function magSpectrum(x: Float32Array, start: number, n: number, out: Float64Array): void {
	const { rev, cos, sin, win, re, im } = fftPlan(n);
	im.fill(0);
	for (let i = 0; i < n; i++) {
		const s = start + i;
		re[rev[i]] = s >= 0 && s < x.length ? x[s] * win[i] : 0;
	}
	for (let size = 2; size <= n; size <<= 1) {
		const half = size >> 1;
		const step = n / size;
		for (let i = 0; i < n; i += size) {
			for (let j = 0; j < half; j++) {
				const k = j * step;
				const a = i + j;
				const b = a + half;
				const tr = re[b] * cos[k] - im[b] * sin[k];
				const ti = re[b] * sin[k] + im[b] * cos[k];
				re[b] = re[a] - tr;
				im[b] = im[a] - ti;
				re[a] += tr;
				im[a] += ti;
			}
		}
	}
	for (let k = 0; k <= n / 2; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
}

function percentile(values: ArrayLike<number>, p: number): number {
	const a = Array.from(values).sort((x, y) => x - y);
	if (!a.length) return 0;
	return a[Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1))))];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Pitch (fractional MIDI) of the window starting at `start`, or null when the window is
 *  not tonal enough. Harmonic product spectrum with a floor (so a pure sine still wins at
 *  its fundamental and a harmonic tone never drops an octave), parabolic refinement, and
 *  a tonal-share gate (most energy below 100 Hz — a kick — is unpitched). */
export function pitchAt(x: Float32Array, start: number, sampleRate: number): number | null {
	const mag = new Float64Array(PITCH_N / 2 + 1);
	magSpectrum(x, start, PITCH_N, mag);
	const binHz = sampleRate / PITCH_N;
	const kMin = Math.ceil(100 / binHz);
	const kMax = Math.min(Math.floor(1400 / binHz), Math.floor((PITCH_N / 2) / 3) - 1);
	let total = 0;
	let band = 0;
	let maxMag = 0;
	for (let k = 1; k < mag.length; k++) {
		const e = mag[k] * mag[k];
		total += e;
		if (k >= kMin && k * binHz <= 4000) band += e;
		if (mag[k] > maxMag) maxMag = mag[k];
	}
	if (total <= 1e-12 || band / total < 0.35) return null;
	const eps = 0.1 * maxMag;
	let best = -1;
	let bestV = 0;
	const hps = new Float64Array(kMax + 2);
	for (let k = kMin; k <= kMax; k++) {
		const v = mag[k] * (eps + mag[2 * k]) * (eps + mag[3 * k]);
		hps[k] = v;
		if (v > bestV) {
			bestV = v;
			best = k;
		}
	}
	if (best < 0 || mag[best] < 0.2 * maxMag) return null;
	// Parabolic interpolation on the magnitude peak around `best`.
	const a = mag[best - 1] ?? 0;
	const b = mag[best];
	const c = mag[best + 1] ?? 0;
	const denom = a - 2 * b + c;
	const shift = denom !== 0 ? clamp01((0.5 * (a - c)) / denom + 0.5) - 0.5 : 0;
	const f = (best + shift) * binHz;
	return 69 + 12 * Math.log2(f / 440);
}

/**
 * Analyse mono PCM into the game's music dimensions. Pure and deterministic: the same
 * samples always give the same features (so a chart generated from them is reproducible).
 */
export function analyzeSamples(x: Float32Array, sampleRate: number): AudioFeatures {
	const duration = x.length / sampleRate;
	const frameSec = HOP / sampleRate;
	const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
	const bins = N / 2 + 1;
	const binHz = sampleRate / N;
	const lowK = Math.max(1, Math.floor(LOW_HZ / binHz));
	const midK = Math.floor(2000 / binHz);

	const db = new Float64Array(frames);
	const pow = new Float64Array(frames);
	const flux = new Float64Array(frames);
	// Band split (dimension 4) uses LINEAR magnitude flux: the log flux below weights every
	// bin equally, so ~500 upper bins would drown the ~11 bins under 250 Hz.
	const linFlux = new Float64Array(frames);
	const linLow = new Float64Array(frames);
	let prevMag = new Float64Array(bins);
	const lowFlux = new Float64Array(frames);
	const bright = new Float64Array(frames);
	const mag = new Float64Array(bins);
	let prev = new Float64Array(bins);
	let cur = new Float64Array(bins);
	for (let i = 0; i < frames; i++) {
		const s0 = i * HOP;
		let sq = 0;
		for (let j = 0; j < N; j++) sq += x[s0 + j] * x[s0 + j];
		pow[i] = sq / N;
		db[i] = 10 * Math.log10(pow[i] + 1e-12);
		magSpectrum(x, s0, N, mag);
		let f = 0;
		let lf = 0;
		let linF = 0;
		let linL = 0;
		let hi = 0;
		let all = 0;
		for (let k = 1; k < bins; k++) {
			cur[k] = Math.log1p(1000 * mag[k]);
			const d = cur[k] - prev[k];
			if (d > 0) {
				f += d;
				if (k < lowK) lf += d;
			}
			const dl = mag[k] - prevMag[k];
			if (dl > 0) {
				linF += dl;
				if (k < lowK) linL += dl;
			}
			prevMag[k] = mag[k];
			all += mag[k];
			if (k >= midK) hi += mag[k];
		}
		flux[i] = i === 0 ? 0 : f;
		lowFlux[i] = i === 0 ? 0 : lf;
		bright[i] = all > 0 ? hi / all : 0;
		linFlux[i] = i === 0 ? 0 : linF;
		linLow[i] = i === 0 ? 0 : linL;
		const t = prev;
		prev = cur;
		cur = t;
	}

	// Loudness envelope (dimension 2): 0.4 s moving average of POWER (averaging dB would let
	// the silent gaps between notes drag a passage to the floor), in dB, normalised between
	// the song's loud ceiling (p95) and a floor 36 dB below it.
	const smoothW = Math.max(1, Math.round(0.2 / frameSec));
	const smooth = new Float64Array(frames);
	{
		let acc = 0;
		let cnt = 0;
		let lo = 0;
		let hi = -1;
		for (let i = 0; i < frames; i++) {
			while (hi < Math.min(frames - 1, i + smoothW)) {
				hi++;
				acc += pow[hi];
				cnt++;
			}
			while (lo < i - smoothW) {
				acc -= pow[lo];
				lo++;
				cnt--;
			}
			smooth[i] = 10 * Math.log10(Math.max(0, acc) / Math.max(1, cnt) + 1e-12);
		}
	}
	const top = percentile(smooth, 0.95);
	const floor = top - 36;
	const loudness: number[] = new Array(frames);
	for (let i = 0; i < frames; i++) loudness[i] = Math.round(clamp01((smooth[i] - floor) / (top - floor)) * 1000) / 1000;
	// Silence gate (dimension 6): ≥45 dB under the ceiling, or digital silence.
	const silent = (i: number) => db[i] < top - 45 || db[i] < -80;

	// Onsets (dimension 1): normalised flux, adaptive local-mean threshold, local max.
	const p95 = percentile(flux, 0.95) || 1;
	const odf = Array.from(flux, (v) => v / p95);
	const W = Math.max(3, Math.round(0.25 / frameSec));
	const onsets: Onset[] = [];
	const onsetFrames: number[] = [];
	let lastT = -Infinity;
	for (let i = 1; i < frames - 1; i++) {
		const v = odf[i];
		if (v < 0.12 || silent(i) || loudness[Math.min(frames - 1, i + 2)] < 0.1) continue;
		let isMax = true;
		for (let k = Math.max(0, i - 3); k <= Math.min(frames - 1, i + 3); k++) {
			if (k !== i && odf[k] > v) {
				isMax = false;
				break;
			}
		}
		if (!isMax) continue;
		let acc = 0;
		let cnt = 0;
		for (let k = Math.max(0, i - W); k <= Math.min(frames - 1, i + W); k++) {
			acc += odf[k];
			cnt++;
		}
		if (v < acc / cnt + 0.08) continue;
		// Flux peaks when the attack reaches the window's centre; pinned by the
		// onset-timing test (|error| ≤ 25 ms on the fixtures).
		const t = (i * HOP + N / 2) / sampleRate;
		if (t - lastT < 0.06) continue;
		lastT = t;
		const lf = linLow[i] + linLow[i + 1];
		const fl = linFlux[i] + linFlux[i + 1];
		const voice: Voice = fl > 0 && lf / fl > 0.45 ? 'low' : 'high';
		const pitch = voice === 'high' ? pitchAt(x, Math.round((t + 0.02) * sampleRate), sampleRate) : null;
		const ln = loudness[Math.min(frames - 1, i + 2)];
		onsets.push({
			t: Math.round(t * 1000) / 1000,
			strength: Math.round(clamp01(0.55 * Math.min(1, v) + 0.45 * ln) * 1000) / 1000,
			voice,
			pitch: pitch === null ? null : Math.round(pitch * 100) / 100
		});
		onsetFrames.push(i);
	}

	return {
		version: AUDIO_ENGINE_VERSION,
		duration,
		frameSec,
		loudness,
		onsets,
		sections: findSections(loudness, bright, onsets, linLow, linFlux, frameSec, duration),
		contour: packContour(extractPitchContour(x, sampleRate))
	};
}

/** Section boundaries (dimension 5): checkerboard-style novelty between the 4 s before and
 *  after each 0.5 s block over [loudness, onset density, low-band share, brightness]. */
function findSections(
	loudness: number[],
	bright: Float64Array,
	onsets: Onset[],
	lowFlux: Float64Array,
	flux: Float64Array,
	frameSec: number,
	duration: number
): number[] {
	const BLOCK = 0.5;
	const nb = Math.floor(duration / BLOCK);
	if (nb < 16) return [0];
	const feats: number[][] = [];
	const perBlock = Math.max(1, Math.round(BLOCK / frameSec));
	const density = new Array(nb).fill(0);
	for (const o of onsets) {
		const b = Math.floor(o.t / BLOCK);
		if (b < nb) density[b]++;
	}
	for (let b = 0; b < nb; b++) {
		let l = 0;
		let br = 0;
		let lf = 0;
		let f = 0;
		let c = 0;
		for (let i = b * perBlock; i < Math.min(loudness.length, (b + 1) * perBlock); i++) {
			l += loudness[i];
			br += bright[i];
			lf += lowFlux[i];
			f += flux[i];
			c++;
		}
		c = Math.max(1, c);
		feats.push([l / c, Math.min(1, density[b] / 4), f > 0 ? lf / f : 0, Math.min(1, (br / c) * 3)]);
	}
	const K = 8;
	const nov = new Array(nb).fill(0);
	for (let b = K; b <= nb - K; b++) {
		let d = 0;
		for (let j = 0; j < 4; j++) {
			let before = 0;
			let after = 0;
			for (let k = 1; k <= K; k++) {
				before += feats[b - k][j];
				after += feats[b + k - 1][j];
			}
			d += ((after - before) / K) ** 2;
		}
		nov[b] = Math.sqrt(d);
	}
	const out = [0];
	for (let b = K; b <= nb - K; b++) {
		if (nov[b] < 0.22) continue;
		let isMax = true;
		for (let k = Math.max(0, b - K); k <= Math.min(nb - 1, b + K); k++) if (k !== b && nov[k] > nov[b]) isMax = false;
		if (!isMax) continue;
		const t = b * BLOCK;
		if (t - out[out.length - 1] >= 6) out.push(t);
	}
	return out;
}

/** Loudness (0..1) at song time t. */
export function loudnessAt(f: AudioFeatures, t: number): number {
	if (!f.loudness.length) return 0;
	const i = Math.min(f.loudness.length - 1, Math.max(0, Math.round(t / f.frameSec)));
	return f.loudness[i];
}

/** Section index containing t. */
export function sectionAt(f: AudioFeatures, t: number): number {
	let s = 0;
	for (let i = 0; i < f.sections.length; i++) if (t >= f.sections[i]) s = i;
	return s;
}

/** Never-throw parse for the features cache (module/IDB); null on any shape mismatch. */
export function parseFeatures(v: unknown): AudioFeatures | null {
	const f = v as AudioFeatures;
	if (!f || typeof f !== 'object' || f.version !== AUDIO_ENGINE_VERSION) return null;
	if (!Array.isArray(f.loudness) || !Array.isArray(f.onsets) || !Array.isArray(f.sections)) return null;
	if (typeof f.duration !== 'number' || typeof f.frameSec !== 'number' || f.frameSec <= 0) return null;
	return f;
}

/** quick-261130-drag: the melody contour carried by the features (null = none / malformed). */
export function contourOf(f: AudioFeatures | null): PitchPoint[] | null {
	return f?.contour ? unpackContour(f.contour) : null;
}
