import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import NpUpNext from './NpUpNext.svelte';
import TrackMenu from './TrackMenu.svelte';
import { player } from '$lib/stores/player.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { toast } from '$lib/stores/toast.svelte';
import type { Track } from '$lib/sources/types';

// Canon conv-677: no action behind a gesture only. Swipe-left was the ONLY way to take a song out
// of Up Next, and the row menu opened by long-press / right-click alone.
const track = (i: number) =>
	({ uid: `kuwo:${900000 + i}`, source: 'kuwo', songid: String(900000 + i), title: `Song ${i}`, artist: `Artist ${i}`, album: 'A', cover: null, quality: 'lossless' }) as unknown as Track;

describe('AFFORDANCE T37 — the Up Next row menu is a visible button', () => {
	const rows = [0, 1, 2].map(track);
	let host: HTMLElement;
	let apps: ReturnType<typeof mount>[] = [];
	const onMenu = vi.fn();

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		onMenu.mockReset();
		player.queue = [...rows];
		player.current = rows[0];
		settings.showRowMenu = true;
		host = document.createElement('div');
		document.body.appendChild(host);
	});
	afterEach(() => {
		apps.forEach((a) => unmount(a));
		apps = [];
		host.remove();
	});
	const openPane = () => {
		apps.push(mount(NpUpNext, { target: host, props: { rows, startIndex: 0, resolvedCovers: {}, open: true, onMenu, onVersions: () => {} } }));
		flushSync();
		return [...host.querySelectorAll<HTMLButtonElement>('.row-menu')];
	};

	it('every row has one; it hands the menu a remove action, except for the playing song', () => {
		const dots = openPane();
		expect(dots).toHaveLength(rows.length);
		dots.forEach((d) => d.click());
		expect(onMenu.mock.calls.map(([t]) => t.uid)).toEqual(rows.map((r) => r.uid));
		expect(onMenu.mock.calls.map(([, remove]) => typeof remove)).toEqual(['undefined', 'function', 'function']);
	});

	it('the remove button in the menu takes the song out of the queue, offers Undo and closes', () => {
		openPane()[1].click();
		const onclose = vi.fn();
		const show = vi.spyOn(toast, 'show');
		apps.push(mount(TrackMenu, { target: host, props: { track: rows[1], open: true, onclose, onremove: onMenu.mock.calls[0][1] } }));
		flushSync();
		const btn = document.querySelector<HTMLButtonElement>('.queue-act button');
		expect(btn?.textContent).toContain('Remove from queue');
		btn!.click();
		expect(player.queue.map((t) => t.uid)).toEqual([rows[0].uid, rows[2].uid]);
		expect(show.mock.calls[0][1]?.action?.label).toBe('Undo');
		expect(onclose).toHaveBeenCalled();
	});

	it('a menu opened elsewhere has no remove button', () => {
		apps.push(mount(TrackMenu, { target: host, props: { track: rows[1], open: true, onclose: () => {} } }));
		flushSync();
		expect(document.querySelector('.acts')).not.toBeNull();
		expect(document.querySelector('.queue-act')).toBeNull();
	});

	it('follows Settings → Appearance → row menu button, like every song row', () => {
		settings.showRowMenu = false;
		expect(openPane()).toHaveLength(0);
	});
});
