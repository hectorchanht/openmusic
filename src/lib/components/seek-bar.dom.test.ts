// SEEKBAR-GATE (Hector 2026-11-19): every progress bar shows the buffered part in grey and seeks
// anywhere, buffered or not. Mounted for real; only the audio element is absent.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import SeekBar from './SeekBar.svelte';
import { player } from '$lib/stores/player.svelte';

const sources = import.meta.glob(['./NowPlaying.svelte', './Nowbar.svelte', './CarMode.svelte', '/src/routes/tv/+page.svelte'], {
	query: '?raw',
	import: 'default',
	eager: true
}) as Record<string, string>;

let host: HTMLElement;
let app: ReturnType<typeof mount>;
function show(variant: 'full' | 'mini' | 'still') {
	app = mount(SeekBar, { target: host, props: { variant } });
	flushSync();
	const bar = host.querySelector<HTMLElement>('.scrubber')!;
	bar.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
	return bar;
}
const press = (bar: HTMLElement, type: string, clientX: number) => {
	bar.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { clientX, clientY: 0, pointerId: 1 }));
	flushSync();
};

beforeEach(() => {
	host = document.body.appendChild(document.createElement('div'));
	player.duration = 200;
	player.currentTime = 50;
	player.buffered = [[0, 80], [150, 170]];
	vi.spyOn(player, 'seekFraction').mockImplementation(() => {});
});
afterEach(async () => {
	await unmount(app);
	host.remove();
	player.duration = 0;
	player.currentTime = 0;
	player.buffered = [];
	vi.restoreAllMocks();
});

describe('SEEKBAR-GATE', () => {
	it.each(['full', 'mini', 'still'] as const)('%s draws each buffered part where it is', (variant) => {
		const bar = show(variant);
		const parts = [...bar.querySelectorAll<HTMLElement>('.seek-buf')].map((b) => [b.style.left, b.style.width].map(parseFloat));
		expect(parts[0]).toEqual([0, 40]);
		expect(parts[1][0]).toBeCloseTo(75);
		expect(parts[1][1]).toBeCloseTo(10);
		expect(bar.style.getPropertyValue('--scrub-frac')).toBe('0.25');
	});

	it.each(['full', 'mini'] as const)('%s seeks past what is buffered', (variant) => {
		const bar = show(variant);
		press(bar, 'pointerdown', 190);
		press(bar, 'pointerup', 190);
		expect(player.seekFraction).toHaveBeenCalledExactlyOnceWith(0.95);
	});

	it('mini: the bar follows the finger with the time, and the audio moves once', () => {
		const bar = show('mini');
		press(bar, 'pointerdown', 50);
		press(bar, 'pointermove', 100);
		expect(bar.querySelector('.seek-time')?.textContent).toBe('1:40 / 3:20');
		expect(player.seekFraction).not.toHaveBeenCalled();
		press(bar, 'pointerup', 100);
		expect(bar.querySelector('.seek-time')).toBeNull();
		expect(player.seekFraction).toHaveBeenCalledExactlyOnceWith(0.5);
	});

	it('still: nothing to press or focus', () => {
		const bar = show('still');
		expect(bar.getAttribute('role')).toBeNull();
		press(bar, 'pointerdown', 100);
		press(bar, 'pointerup', 100);
		expect(player.seekFraction).not.toHaveBeenCalled();
	});

	it('unknown length: an empty bar, not a guess', () => {
		player.duration = 0;
		expect(show('full').querySelector('.seek-buf')).toBeNull();
	});

	it('every surface with a song progress bar uses it', () => {
		show('still');
		expect(Object.keys(sources)).toHaveLength(4);
		for (const [file, src] of Object.entries(sources)) {
			expect(src, file).toContain('<SeekBar');
			expect(src, file).not.toMatch(/currentTime \/ player\.duration/);
		}
	});
});
