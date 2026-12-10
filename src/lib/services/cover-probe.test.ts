// cover-probe — the ONE shared Image() cover probe: contract pins + wiring pins.
//
// Contract pins: characterisation from Coverage Inventory gap G5 (2026-11-30, park/coverage-g4-g6).
// Wiring pins (quick-261201-probewire): every cover probe in the app goes through probeCoverImage.
// lazyCover.probeImage and player.probeCover were private, no-timeout twins of this probe — a URL
// that stalled without erroring held them forever. They are deleted; the pins below fail if a
// private twin comes back or a caller stops importing the shared probe.
//
// Node has no Image, so a controllable stub is installed on globalThis per test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { COVER_STALL_MS, probeCoverImage } from './cover-probe';

type Behaviour = 'load' | 'error' | 'hang' | 'throw';
let behaviour: Behaviour = 'load';
const made: StubImage[] = [];

class StubImage {
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	decoding = '';
	referrerPolicy = '';
	private _src = '';
	constructor() {
		if (behaviour === 'throw') throw new Error('Image unavailable');
		made.push(this);
	}
	get src() {
		return this._src;
	}
	set src(v: string) {
		this._src = v;
		if (behaviour === 'load') queueMicrotask(() => this.onload?.());
		else if (behaviour === 'error') queueMicrotask(() => this.onerror?.());
	}
}

const g = globalThis as { Image?: unknown };
const origImage = g.Image;

beforeEach(() => {
	behaviour = 'load';
	made.length = 0;
	g.Image = StubImage;
});

afterEach(() => {
	vi.useRealTimers();
	g.Image = origImage;
});

describe('COVER_STALL_MS', () => {
	it('is the shared 8s dead-cover budget (coverStall + probe agree)', () => {
		expect(COVER_STALL_MS).toBe(8000);
	});
});

describe('probeCoverImage', () => {
	it('SSR / node with no Image → resolves false, never throws', async () => {
		delete g.Image;
		await expect(probeCoverImage('https://x/a.jpg')).resolves.toBe(false);
	});

	it('a URL that loads → true', async () => {
		await expect(probeCoverImage('https://x/a.jpg')).resolves.toBe(true);
	});

	it('a URL that errors → false', async () => {
		behaviour = 'error';
		await expect(probeCoverImage('https://x/a.jpg')).resolves.toBe(false);
	});

	it('sets the URL, async decoding and no-referrer (CN CDNs hotlink-block on Referer)', async () => {
		await probeCoverImage('https://x/a.jpg');
		expect(made).toHaveLength(1);
		expect(made[0].src).toBe('https://x/a.jpg');
		expect(made[0].decoding).toBe('async');
		expect(made[0].referrerPolicy).toBe('no-referrer');
	});

	it('a URL that never settles → false after the DEFAULT COVER_STALL_MS, not before', async () => {
		vi.useFakeTimers();
		behaviour = 'hang';
		let settled: boolean | undefined;
		void probeCoverImage('https://x/stall.jpg').then((v) => (settled = v));
		await vi.advanceTimersByTimeAsync(COVER_STALL_MS - 1);
		expect(settled).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(settled).toBe(false);
	});

	it('honours a custom timeoutMs', async () => {
		vi.useFakeTimers();
		behaviour = 'hang';
		let settled: boolean | undefined;
		void probeCoverImage('https://x/stall.jpg', 100).then((v) => (settled = v));
		await vi.advanceTimersByTimeAsync(100);
		expect(settled).toBe(false);
	});

	it('first outcome wins: a load after the timeout cannot flip false → true', async () => {
		vi.useFakeTimers();
		behaviour = 'hang';
		const p = probeCoverImage('https://x/late.jpg', 50);
		await vi.advanceTimersByTimeAsync(50);
		made[0].onload?.();
		await expect(p).resolves.toBe(false);
	});

	it('a load clears the timer — no stray timeout left pending', async () => {
		vi.useFakeTimers();
		await expect(probeCoverImage('https://x/a.jpg')).resolves.toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('an Image constructor that throws → false, never rejects', async () => {
		behaviour = 'throw';
		await expect(probeCoverImage('https://x/a.jpg')).resolves.toBe(false);
	});
});

describe('wiring — one shared probe, no private twins (quick-261201-probewire)', () => {
	const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
	const callers = {
		lazyCover: src('../actions/lazyCover.ts'),
		player: src('../stores/player.svelte.ts'),
		coverHeal: src('./cover-heal.ts')
	};

	it.each(Object.entries(callers))('%s imports probeCoverImage from services/cover-probe', (_, s) => {
		expect(s).toMatch(/import \{[^}]*\bprobeCoverImage\b[^}]*\} from '\$lib\/services\/cover-probe'/);
		expect(s).toMatch(/\bprobeCoverImage\(/);
	});

	it('lazyCover has no private probeImage twin', () => {
		expect(callers.lazyCover).not.toMatch(/function probeImage\b/);
		expect(callers.lazyCover).not.toMatch(/=\s*new Image\(/);
	});

	it('player has no private probeCover twin, and the heal probes through the shared probe', () => {
		expect(callers.player).not.toMatch(/\bprobeCover\s*\(/);
		expect(callers.player).toMatch(/const alive = await probeCoverImage\(url\)/);
	});
});
