import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount, unmount, flushSync, type Component } from 'svelte';
import Nowbar from './Nowbar.svelte';
import CarMode from './CarMode.svelte';
import RowBadges from './RowBadges.svelte';
import DownloadControl from './DownloadControl.svelte';
import NpUpNext from './NpUpNext.svelte';
import SongRow from './SongRow.svelte';
import CompactRow from './CompactRow.svelte';
import { player } from '$lib/stores/player.svelte';
import { library } from '$lib/stores/library.svelte';
import { downloads } from '$lib/stores/downloads.svelte';
import type { Track } from '$lib/sources/types';

// ICON STATUS MAPPING: a state the eye reads from a glyph must also be in the control's name or ARIA
// state. The name is the action (WAI-ARIA button pattern), so play/pause carries no aria-pressed; and a
// mark that is not a control needs role="img", because a plain <span> may not have an aria-label.
const track = (i: number) =>
	({ uid: `kuwo:${910000 + i}`, source: 'kuwo', songid: String(910000 + i), title: `Song ${i}`, artist: `Artist ${i}`, album: 'A', cover: null, quality: 'lossless' }) as unknown as Track;
const rows = [0, 1, 2].map(track);

describe('ICON-STATE-GATE: a state shown by an icon is also in its name', () => {
	let host: HTMLElement;
	let apps: ReturnType<typeof mount>[] = [];
	const show = <P extends Record<string, unknown>>(c: Component<P>, props: P) => {
		apps.push(mount(c as Component<Record<string, unknown>>, { target: host, props }));
		flushSync();
	};
	const $ = (sel: string) => host.querySelector(sel);

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		player.queue = [...rows];
		player.current = rows[1];
		player.playing = false;
		player.loading = false;
		host = document.body.appendChild(document.createElement('div'));
	});
	afterEach(() => {
		apps.forEach((a) => void unmount(a));
		apps = [];
		host.remove();
		player.playing = false;
		player.loading = false;
		vi.restoreAllMocks();
	});

	it.each([
		['mini player', Nowbar, 'button.np-btn'],
		['car mode', CarMode, 'button.cm-play']
	] as const)('%s: the button says Play when paused, Pause when playing, and is busy while loading', (_n, c, sel) => {
		show(c as Component<Record<string, unknown>>, {});
		const read = () => [$(sel)?.getAttribute('aria-label'), $(sel)?.getAttribute('aria-busy')];
		expect(read()).toEqual(['Play', 'false']);
		player.playing = true;
		flushSync();
		expect(read()).toEqual(['Pause', 'false']);
		player.loading = true;
		flushSync();
		expect(read()[1]).toBe('true');
	});

	it.each(['NowPlaying.svelte', 'Nowbar.svelte', 'CarMode.svelte', 'VideoStage.svelte', '../../routes/tv/+page.svelte'])('%s: every button that toggles playback takes its name from player.playing', (file) => {
		const src = readFileSync(resolve(__dirname, file), 'utf8');
		const tags = src.split('<button').slice(1).map((b) => b.slice(0, 500)).filter((b) => b.includes('player.toggle()'));
		expect(tags.length).toBeGreaterThan(0);
		for (const tag of tags) expect(tag).toMatch(/aria-label=\{t\(player\.playing \? ['"]nowplaying\.pause['"] : ['"]nowplaying\.play['"]\)\}/);
	});

	it.each([
		['downloaded', 'Downloaded'],
		['unavailable', 'File missing']
	] as const)('row marks: liked and %s are named images', (state, name) => {
		vi.spyOn(library, 'isLiked').mockReturnValue(true);
		vi.spyOn(downloads, 'stateFor').mockReturnValue(state);
		show(RowBadges as unknown as Component<Record<string, unknown>>, { uid: rows[0].uid, track: rows[0] });
		expect([...host.querySelectorAll('.rb')].map((e) => [e.getAttribute('role'), e.getAttribute('aria-label')])).toEqual([['img', 'Liked'], ['img', name]]);
	});

	it.each([
		['busy', /download/i],
		['unavailable', /^File missing$/]
	] as const)('download control: %s is a named image', (state, name) => {
		vi.spyOn(downloads, 'stateFor').mockReturnValue(state);
		show(DownloadControl as unknown as Component<Record<string, unknown>>, { track: rows[0] });
		expect($('.dc')?.getAttribute('role')).toBe('img');
		expect($('.dc')?.getAttribute('aria-label')).toMatch(name);
	});

	it('lists: only the playing song is aria-current', () => {
		show(NpUpNext as unknown as Component<Record<string, unknown>>, { rows, startIndex: 0, resolvedCovers: {}, open: true, onMenu: () => {}, onVersions: () => {} });
		const current = [...host.querySelectorAll('.q-row')].filter((e) => e.getAttribute('aria-current') === 'true');
		expect(host.querySelectorAll('.q-row').length).toBeGreaterThan(1);
		expect(current.map((e) => e.querySelector('.r-title')?.textContent)).toEqual(['Song 1']);
		for (const i of [0, 1]) show(CompactRow as unknown as Component<Record<string, unknown>>, { track: rows[i], title: rows[i].title, seed: rows[i].uid });
		expect([...host.querySelectorAll('.crow')].map((e) => e.getAttribute('aria-current'))).toEqual([null, 'true']);
		for (const i of [0, 1]) show(SongRow as unknown as Component<Record<string, unknown>>, { track: rows[i], onplay: () => {}, onrequestmenu: () => {} });
		expect([...host.querySelectorAll('.srow .hit')].map((e) => e.getAttribute('aria-current'))).toEqual([null, 'true']);
	});
});
