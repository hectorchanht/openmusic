import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import NpLyrics from './NpLyrics.svelte';
import { player } from '$lib/stores/player.svelte';
import { setLyricOffset } from '$lib/stores/lyric-offset.svelte';
import type { Track } from '$lib/sources/types';

// quick-261222-lyrpreview (Hector 2026-12-22 08:16) — the mounted pane, not
// just the maths: while the line before a long blank is being sung, the
// spinning preview ring is already in the slot after it; at the blank it
// becomes the determinate ring; at the next line it is gone. A short gap
// shows no preview at all. Playback state is only read (clock), never driven.

const UID = 'kuwo:preview-test';
// Explicit ends: line A sung 10–14, blank 14–22 (8s), line B at 22–26,
// short breath 26–27.5, line C at 27.5.
const LRC = [
	'[00:10.00][00:14.00]line A',
	'[00:22.00][00:26.00]line B',
	'[00:27.50][00:31.00]line C'
].join('\n');

describe('lyrics interlude preview (mounted pane)', () => {
	let host: HTMLElement;
	let app: ReturnType<typeof mount> | null = null;

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		setLyricOffset(UID, 0); // clock == lyric time, no preset shift
		player.current = {
			uid: UID,
			source: 'kuwo',
			songid: 'preview-test',
			title: 'Preview Song',
			artist: 'Tester',
			album: '',
			cover: null,
			lrc: LRC
		} as unknown as Track;
		player.duration = 40;
		player.playing = false;
		player.loading = false;
		player.lyricsFetching = false;
		host = document.createElement('div');
		host.className = 'panel';
		host.style.cssText = 'height:900px;overflow:auto';
		document.body.appendChild(host);
	});

	afterEach(() => {
		if (app) unmount(app);
		app = null;
		host.remove();
		vi.unstubAllGlobals();
	});

	function showAt(time: number) {
		player.currentTime = time;
		if (!app) {
			app = mount(NpLyrics, { target: host, props: { sheetState: 'half' } });
		}
		flushSync();
		return {
			preview: host.querySelector('[data-interlude-preview]'),
			ring: host.querySelector('[data-interlude-ring]'),
			activeText: host.querySelector('.lyrics p.active')?.textContent ?? ''
		};
	}

	it('preview spins during line A, fills through the blank, exits at line B', () => {
		let s = showAt(12); // line A being sung, blank still ahead
		expect(s.activeText).toContain('line A');
		expect(s.preview).not.toBeNull();
		expect(s.ring).toBe(s.preview);

		s = showAt(18); // inside the blank: determinate ring, no longer preview
		expect(s.preview).toBeNull();
		expect(s.ring).not.toBeNull();

		s = showAt(22.5); // line B entered on time: ring gone
		expect(s.activeText).toContain('line B');
		expect(s.ring).toBeNull();
	});

	it('a short breath after line B shows no preview', () => {
		const s = showAt(24); // line B sung, 1.5s gap ahead
		expect(s.activeText).toContain('line B');
		expect(s.preview).toBeNull();
		expect(s.ring).toBeNull();
	});
});
