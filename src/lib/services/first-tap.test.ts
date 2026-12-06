import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { releaseLeaving, restoreEntering, installOutroRelease } from './outro-release';
import { openIntent, settleDeferredOpen } from './open-intent';

// openmusic-pilot-fixes-2026-11-30 #5 (pilot run 4, malik, Pixel 7): "taps ignored right after a
// screen change (open player; Settings after Back) — second tap works". Two swallowers, both pinned.

type Fake = {
	attrs: Record<string, string>;
	style: { pointerEvents: string };
	dataset: Record<string, string | undefined>;
	className: string;
	parentElement: { children: Fake[] } | null;
	setAttribute(n: string, v: string): void;
	removeAttribute(n: string): void;
};
function el(className = ''): Fake {
	const e: Fake = {
		attrs: {},
		style: { pointerEvents: '' },
		dataset: {},
		className,
		parentElement: null,
		setAttribute(n, v) { this.attrs[n] = v; },
		removeAttribute(n) { delete this.attrs[n]; }
	};
	return e;
}

describe('a node in its outro stops catching taps', () => {
	it('the leaving sheet and its scrim go inert + pointer-events:none; other siblings are untouched', () => {
		const scrim = el('scrim svelte-x1'), sheet = el('menu svelte-x1'), tabbar = el('tabbar');
		const parent = { children: [scrim, sheet, tabbar] };
		for (const k of parent.children) k.parentElement = parent;
		releaseLeaving(sheet);
		expect(sheet.attrs.inert).toBe('');
		expect(sheet.style.pointerEvents).toBe('none');
		expect(scrim.style.pointerEvents).toBe('none');
		expect(tabbar.style.pointerEvents).toBe('');
		expect(tabbar.attrs.inert).toBeUndefined();
	});
	it('a reversed outro (introstart on the same node) hands the taps back', () => {
		const np = el('np');
		releaseLeaving(np);
		restoreEntering(np);
		expect(np.attrs.inert).toBeUndefined();
		expect(np.style.pointerEvents).toBe('');
	});
	it('restoreEntering never touches a node it did not release', () => {
		const n = el('x');
		n.style.pointerEvents = 'auto';
		restoreEntering(n);
		expect(n.style.pointerEvents).toBe('auto');
	});
	it('installs CAPTURE listeners for outrostart/introstart (Svelte dispatches them non-bubbling)', () => {
		const seen: [string, boolean][] = [];
		const off = installOutroRelease({
			addEventListener: (t, _f, c) => seen.push([t, c]),
			removeEventListener: (t, _f, c) => seen.push(['-' + t, c])
		});
		expect(seen).toEqual([['outrostart', true], ['introstart', true]]);
		off();
		expect(seen.slice(2)).toEqual([['-outrostart', true], ['-introstart', true]]);
	});
	it('the root layout installs it on mount', () => {
		const root = readFileSync('src/routes/+layout.svelte', 'utf-8');
		expect(root).toMatch(/onMount\(\(\) => installOutroRelease\(\)\)/);
	});
});

describe('the mini-player open tap while the first track resolves is kept, not dropped', () => {
	it('openIntent: current → open; resolving → defer; nothing → none', () => {
		expect(openIntent(true, false)).toBe('open');
		expect(openIntent(false, true)).toBe('defer');
		expect(openIntent(false, false)).toBe('none');
	});
	it('a deferred open fires when the track lands and is dropped if the resolve fails', () => {
		expect(settleDeferredOpen(false, true)).toBe('wait');
		expect(settleDeferredOpen(true, false)).toBe('open');
		expect(settleDeferredOpen(false, false)).toBe('drop');
	});
	it('Nowbar no longer disables the open button while resolving, and routes taps through openIntent', () => {
		const nb = readFileSync('src/lib/components/Nowbar.svelte', 'utf-8');
		expect(nb).not.toMatch(/disabled=\{resolving\}/);
		expect(nb).toMatch(/openIntent\(!!player\.current, !!player\.pendingTrack\)/);
		expect(nb).toMatch(/settleDeferredOpen\(/);
	});
});
