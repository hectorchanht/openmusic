// quick-261130-audiogen: synthesized audio fixtures for the Song Beat audio engine pins.
// Deterministic PCM (seeded noise) — no binary test assets, every fixture is code.
import { ANALYSIS_RATE } from './songbeat-audio';

const SR = ANALYSIS_RATE;

function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** A harmonic tone (f0 + 2nd + 3rd) with a sharp attack and exponential decay. */
export function addTone(x: Float32Array, t: number, midi: number, amp: number, dur = 0.4): void {
	const f = 440 * 2 ** ((midi - 69) / 12);
	const s0 = Math.round(t * SR);
	const n = Math.round(dur * SR);
	for (let i = 0; i < n && s0 + i < x.length; i++) {
		const tt = i / SR;
		const env = Math.min(1, i / 40) * Math.exp(-tt * 4) * Math.min(1, (n - i) / (0.08 * SR)); // soft release — no cutoff click
		const ph = 2 * Math.PI * f * tt;
		x[s0 + i] += amp * env * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.33 * Math.sin(3 * ph)) * 0.55;
	}
}

/** A kick: a 55 Hz → 45 Hz thump, fast decay (low band). */
export function addKick(x: Float32Array, t: number, amp: number): void {
	const s0 = Math.round(t * SR);
	const n = Math.round(0.18 * SR);
	for (let i = 0; i < n && s0 + i < x.length; i++) {
		const tt = i / SR;
		x[s0 + i] += amp * Math.exp(-tt * 22) * Math.sin(2 * Math.PI * (55 - 40 * tt) * tt);
	}
}

/** A hi-hat-ish noise burst (high band, unpitched). */
export function addHat(x: Float32Array, t: number, amp: number, r: () => number): void {
	const s0 = Math.round(t * SR);
	const n = Math.round(0.05 * SR);
	let prev = 0;
	for (let i = 0; i < n && s0 + i < x.length; i++) {
		const w = r() * 2 - 1;
		const hp = w - prev; // crude high-pass
		prev = w;
		x[s0 + i] += amp * Math.exp((-i / SR) * 70) * hp * 0.5;
	}
}

export function silence(sec: number): Float32Array {
	return new Float32Array(Math.round(sec * SR));
}

/** Fixture A — quiet verse 0–20 s (soft, sparse: a tone every 1 s) then a LOUD chorus
 *  20–40 s (kick + hat on every 0.25 s, melody every 0.5 s), 2 s tail. */
export function verseChorusFixture(): { x: Float32Array; chorusAt: number; end: number } {
	const x = silence(42);
	const r = rng(7);
	const scale = [60, 62, 64, 65, 67, 65, 64, 62];
	for (let k = 0; k < 20; k++) addTone(x, 0.5 + k, scale[k % 8], 0.05);
	for (let k = 0; k < 80; k++) {
		const t = 20 + k * 0.25;
		if (k % 2 === 0) addKick(x, t, 0.8);
		else addHat(x, t, 0.6, r);
		if (k % 2 === 0) addTone(x, t + 0.125, scale[(k / 2) % 8] + 12, 0.45, 0.3);
	}
	return { x, chorusAt: 20, end: 40 };
}

/** Fixture B — an instrumental (no vocals, no lyrics): 60 s of groove — kick on the
 *  beat, hats offbeat, a bass-register melody, an 8 s breakdown (soft pad only) at 28–36 s. */
export function instrumentalFixture(): Float32Array {
	const x = silence(60);
	const r = rng(11);
	const riff = [57, 60, 64, 67, 64, 60, 62, 65];
	for (let k = 0; k < 116; k++) {
		const t = 1 + k * 0.5;
		if (t >= 28 && t < 36) {
			if (k % 4 === 0) addTone(x, t, riff[k % 8], 0.08, 1.6);
			continue;
		}
		addKick(x, t, 0.7);
		addHat(x, t + 0.25, 0.35, r);
		addTone(x, t + 0.25, riff[k % 8] + 12, 0.35, 0.25);
	}
	return x;
}

/** Fixture C — an ascending melody: C4 → C6 in whole tones, one note every 0.4 s. */
export function ascendingFixture(): { x: Float32Array; midis: number[]; times: number[] } {
	const midis: number[] = [];
	const times: number[] = [];
	for (let m = 60, t = 0.5; m <= 84; m += 2, t += 0.4) {
		midis.push(m);
		times.push(t);
	}
	const x = silence(times.at(-1)! + 1.5);
	midis.forEach((m, i) => addTone(x, times[i], m, 0.5, 0.38));
	return { x, midis, times };
}
