import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import TrackMenu from './TrackMenu.svelte';
import { library } from '$lib/stores/library.svelte';
import { settings } from '$lib/stores/settings.svelte';
import type { Track } from '$lib/sources/types';

const track = { uid: 'kuwo:1', source: 'kuwo', songid: '1', title: 'Song', artist: 'Artist', album: 'A', cover: null, quality: 'lossless' } as unknown as Track;
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;

describe('FRICTION-GATE new playlist is named in the picker, not in a browser prompt', () => {
	let app: ReturnType<typeof mount>;
	const prompt = vi.fn(() => 'from prompt');

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		vi.stubGlobal('prompt', prompt);
		library.playlists = [];
		settings.reduceMotion = true; // no transitions: happy-dom rejects a cancelled animation
		app = mount(TrackMenu, { target: document.body, props: { track, open: true, onclose: () => {} } });
		flushSync();
		button('Add to playlist').click();
		flushSync();
		button('New playlist…').click();
		flushSync();
	});
	afterEach(() => {
		unmount(app);
		document.body.innerHTML = ''; // the fetch stub stays: the menu may still ask for a cover
	});

	it('typing a name and submitting creates the playlist with the song in it', () => {
		const input = document.querySelector<HTMLInputElement>('.inline-text input')!;
		expect(document.activeElement).toBe(input);
		input.value = '  Road trip ';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		document.querySelector('form.inline-text')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		flushSync();
		expect(library.playlists.map((p) => [p.name, p.tracks.map((t) => t.uid)])).toEqual([['Road trip', ['kuwo:1']]]);
		expect(prompt).not.toHaveBeenCalled();
	});

	it('an empty name creates nothing; cancel returns to the list', () => {
		document.querySelector('form.inline-text')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		flushSync();
		expect(library.playlists).toEqual([]);
		document.querySelector<HTMLButtonElement>('.inline-text button[aria-label="Cancel"]')!.click();
		flushSync();
		expect(document.querySelector('.inline-text')).toBeNull();
		expect(button('New playlist…')).not.toBeNull();
	});
});
