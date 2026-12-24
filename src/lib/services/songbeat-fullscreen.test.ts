import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { SongBeatFullscreen, type FullscreenDoc, type FullscreenState } from './songbeat-fullscreen';

// quick-261223-fullscreen (Hector 2026-12-23: "show game field in full
// screen so the game is real real game" — osu experience in a web music
// player): immersive CSS layer always works; native Fullscreen API where
// supported; fallback never errors; browser Esc never desyncs; same .game
// root (no remount) so score/combo/chart survive enter/exit.

const game = readFileSync('src/lib/components/NpGame.svelte', 'utf8');

function fakeDoc() {
	const listeners = new Map<string, Set<() => void>>();
	const doc: FullscreenDoc & { fire: (t: string) => void } = {
		fullscreenElement: null,
		exitFullscreen: vi.fn(async () => {
			doc.fullscreenElement = null;
		}),
		addEventListener: (t, fn) => {
			if (!listeners.has(t)) listeners.set(t, new Set());
			listeners.get(t)!.add(fn);
		},
		removeEventListener: (t, fn) => listeners.get(t)?.delete(fn),
		fire: (t) => listeners.get(t)?.forEach((fn) => fn())
	};
	return doc;
}

describe('SONGBEAT-FULLSCREEN-GATE (quick-261223-fullscreen)', () => {
	it('enter: immersive first, native when supported; exit restores', async () => {
		const doc = fakeDoc();
		const el = {
			requestFullscreen: vi.fn(async () => {
				doc.fullscreenElement = el;
			})
		};
		const seen: FullscreenState[] = [];
		const fs = new SongBeatFullscreen({ doc, el: () => el, onChange: (s) => seen.push(s) });
		await fs.enter();
		expect(fs.state).toEqual({ immersive: true, native: true });
		expect(seen[0]).toEqual({ immersive: true, native: false }); // immersive before native settles
		await fs.exit();
		expect(fs.state).toEqual({ immersive: false, native: false });
		expect(doc.exitFullscreen).toHaveBeenCalled();
	});

	it('fallback: requestFullscreen missing (iPhone Safari) — immersive still on, no error', async () => {
		const doc = fakeDoc();
		const fs = new SongBeatFullscreen({ doc, el: () => ({}), onChange: () => {} });
		await fs.enter();
		expect(fs.state).toEqual({ immersive: true, native: false });
		await fs.toggle();
		expect(fs.state.immersive).toBe(false);
	});

	it('fallback: requestFullscreen rejects — immersive stays, toggle still exits', async () => {
		const doc = fakeDoc();
		const el = { requestFullscreen: vi.fn(async () => { throw new Error('refused'); }) };
		const fs = new SongBeatFullscreen({ doc, el: () => el, onChange: () => {} });
		await fs.enter();
		expect(fs.state).toEqual({ immersive: true, native: false });
		await fs.exit();
		expect(fs.state.immersive).toBe(false);
		expect(doc.exitFullscreen).not.toHaveBeenCalled(); // never entered native
	});

	it('browser Esc (native exit) syncs immersive off — no desync', async () => {
		const doc = fakeDoc();
		const el = {
			requestFullscreen: vi.fn(async () => {
				doc.fullscreenElement = el;
			})
		};
		const fs = new SongBeatFullscreen({ doc, el: () => el, onChange: () => {} });
		await fs.enter();
		doc.fullscreenElement = null; // browser left fullscreen on its own
		doc.fire('fullscreenchange');
		expect(fs.state).toEqual({ immersive: false, native: false });
	});

	it('Esc key exits immersive-only mode; ignored otherwise', async () => {
		const doc = fakeDoc();
		const fs = new SongBeatFullscreen({ doc, el: () => ({}), onChange: () => {} });
		expect(fs.handleKey('Escape')).toBe(false);
		await fs.enter();
		expect(fs.handleKey('a')).toBe(false);
		expect(fs.handleKey('Escape')).toBe(true);
		expect(fs.state.immersive).toBe(false);
	});

	it('dispose removes listener and leaves native fullscreen', async () => {
		const doc = fakeDoc();
		const el = {
			requestFullscreen: vi.fn(async () => {
				doc.fullscreenElement = el;
			})
		};
		const fs = new SongBeatFullscreen({ doc, el: () => el, onChange: () => {} });
		await fs.enter();
		fs.dispose();
		expect(doc.exitFullscreen).toHaveBeenCalled();
		doc.fullscreenElement = el;
		doc.fire('fullscreenchange');
		expect(fs.state.immersive).toBe(false);
	});

	it('NpGame: HUD toggle 44px, state one-to-one, same root expands (no remount)', () => {
		expect(game).toContain('class="fullscreen-toggle"');
		expect(game).toContain('aria-pressed={immersive}');
		expect(game).toContain("immersive ? 'songbeat.exitFullscreen' : 'songbeat.fullscreen'");
		expect(game).toContain('<Minimize');
		expect(game).toContain('<Maximize');
		expect(game).toMatch(/\.fullscreen-toggle \{ width: 44px; height: 44px;/);
		// Same .game root gains the immersive class — component never remounts,
		// so run/score/combo state is structurally preserved across toggle.
		expect(game).toContain('<div class="game" class:immersive bind:this={gameEl}');
		expect(game).toMatch(/\.game\.immersive, \.game:fullscreen \{ position: fixed; inset: 0; z-index: 80;/);
		expect(game).toContain('env(safe-area-inset-top)');
		// Momentary only: no persistence of immersive, no auto-enter.
		expect(game).not.toMatch(/hideUpNext.*immersive|immersive.*localStorage/);
		expect(game).toContain('fullscreen.dispose()');
	});
});
