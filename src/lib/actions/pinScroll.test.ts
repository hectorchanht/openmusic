import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { pinScroll, findScroller } from './pinScroll';

// quick-261130-sbpin — Song Beat scroll LOCK, the DOM half (Hector 2026-11-23: "set a lock on music
// game that to pin to top and no scroll"). No jsdom in this project, so a minimal fake DOM: enough
// of parentElement / style / getBoundingClientRect / listeners for the action. FAILS if a locked
// game can still scroll, is not brought to the top of its scroller, or leaks the pin after release.

type Listener = (e: { cancelable: boolean; preventDefault(): void }) => void;

function el(overflowY: string, top: number, parent: FakeEl | null = null) {
	return new FakeEl(overflowY, top, parent);
}
class FakeEl {
	style: Record<string, string> = { overflowY: '', overscrollBehavior: '' };
	scrollTop = 0;
	scrollHeight = 400;
	clientHeight = 400;
	listeners = new Map<string, Listener>();
	constructor(public cssOverflowY: string, public top: number, public parentElement: FakeEl | null) {}
	getBoundingClientRect() {
		return { top: this.top - (this.parentElement?.scrollTop ?? 0) };
	}
	addEventListener(type: string, fn: Listener, opts?: { passive?: boolean }) {
		if (opts?.passive !== false) throw new Error('the touch guard must be non-passive');
		this.listeners.set(type, fn);
	}
	removeEventListener(type: string) {
		this.listeners.delete(type);
	}
}

const realGCS = globalThis.getComputedStyle;
beforeEach(() => {
	(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = (n: FakeEl) => ({
		overflowY: n.style.overflowY || n.cssOverflowY
	});
});
afterEach(() => {
	(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = realGCS;
});

function touchmove(node: FakeEl) {
	let prevented = false;
	node.listeners.get('touchmove')?.({ cancelable: true, preventDefault: () => (prevented = true) });
	return prevented;
}

describe('pinScroll — locked = pinned to top, no scroll', () => {
	it('finds the panel scroller even when the game currently fits (content can grow mid-round)', () => {
		const page = el('visible', 0);
		const panel = el('auto', 100, page); // scrollHeight == clientHeight: nothing to scroll YET
		const game = el('visible', 100, panel);
		expect(findScroller(game as unknown as HTMLElement)).toBe(panel);
	});

	it('locked: scroller overflow hidden + overscroll none, touch drags on the game are blocked', () => {
		const panel = el('auto', 100);
		const game = el('visible', 100, panel);
		pinScroll(game as unknown as HTMLElement, true);
		expect(panel.style.overflowY).toBe('hidden');
		expect(panel.style.overscrollBehavior).toBe('none');
		expect(touchmove(game)).toBe(true);
	});

	it('locked: the game surface is brought to the TOP of its scroller (pin to top)', () => {
		const panel = el('auto', 100);
		panel.scrollTop = 0;
		const game = el('visible', 340, panel); // 240px down the panel (e.g. user scrolled the card)
		pinScroll(game as unknown as HTMLElement, true);
		expect(panel.scrollTop).toBe(240);
		expect(game.getBoundingClientRect().top).toBe(panel.getBoundingClientRect().top);
	});

	it('unlock restores the scroller verbatim and drops the touch guard', () => {
		const panel = el('auto', 100);
		panel.style.overflowY = 'scroll';
		const game = el('visible', 100, panel);
		const a = pinScroll(game as unknown as HTMLElement, true);
		a.update(false);
		expect(panel.style.overflowY).toBe('scroll');
		expect(panel.style.overscrollBehavior).toBe('');
		expect(touchmove(game)).toBe(false);
		a.update(true);
		expect(panel.style.overflowY).toBe('hidden');
		a.destroy();
		expect(panel.style.overflowY).toBe('scroll');
	});

	it('starts unlocked → touches the scroller not at all', () => {
		const panel = el('auto', 100);
		const game = el('visible', 300, panel);
		pinScroll(game as unknown as HTMLElement, false);
		expect(panel.style.overflowY).toBe('');
		expect(panel.scrollTop).toBe(0);
		expect(touchmove(game)).toBe(false);
	});
});
