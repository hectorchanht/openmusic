import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import NpLyrics from './NpLyrics.svelte';
import GlossarySheet from './GlossarySheet.svelte';
import { player } from '$lib/stores/player.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { glossary } from '$lib/stores/glossary.svelte';
import { setLyricOffset } from '$lib/stores/lyric-offset.svelte';
import { GLOSSARY_LEARN_KEY } from '$lib/services/glossary-learn';
import { getDict } from '$lib/i18n';
import type { Track } from '$lib/sources/types';

// openmusic-academy-tap-to-define — Hector's acceptance on the mounted pane: labels off by default,
// on → tap Chorus → card with the shared text → "Hear it" seeks to the chorus → word is recorded.
const UID = 'kuwo:sections-test';
const LRC = '[00:01.00][Verse 1]\n[00:01.50]walking down the road\n[00:05.00]thinking of a song\n[00:20.00][Chorus]\n[00:20.50]everybody sing\n[00:24.00]sing along';

describe('GLOSSARY-GATE: section label → definition → listen', () => {
	let host: HTMLElement;
	let apps: ReturnType<typeof mount>[] = [];
	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		// happy-dom rejects a cancelled animation as an unhandled error; the slide is not under test.
		vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation);
		const mem = new Map<string, string>();
		vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, String(v)), removeItem: (k: string) => void mem.delete(k) });
		setLyricOffset(UID, 0);
		player.current = { uid: UID, source: 'kuwo', songid: 'x', title: 'T', artist: 'A', album: '', cover: null, lrc: LRC } as unknown as Track;
		player.duration = 40;
		player.currentTime = 2;
		player.loading = false;
		player.lyricsFetching = false;
		settings.lyricsSectionLabels = false;
		host = document.createElement('div');
		document.body.appendChild(host);
		apps = [mount(NpLyrics, { target: host, props: { sheetState: 'half' } }), mount(GlossarySheet, { target: host })];
		flushSync();
	});
	afterEach(() => {
		glossary.close();
		flushSync();
		for (const a of apps) void unmount(a);
		host.remove();
		settings.lyricsSectionLabels = false;
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('shows no label while the setting is off', () => {
		expect(host.querySelectorAll('.lyrics p').length).toBeGreaterThan(0);
		expect(host.querySelectorAll('.lyrics [data-term]')).toHaveLength(0);
	});

	it('on: tapping Chorus opens the card, the button jumps to the chorus, the word is kept', async () => {
		settings.lyricsSectionLabels = true;
		flushSync();
		const labels = [...host.querySelectorAll<HTMLButtonElement>('.lyrics [data-term]')];
		expect(labels.map((b) => b.dataset.term)).toEqual(expect.arrayContaining(['verse', 'chorus']));
		const seek = vi.spyOn(player, 'seekFraction').mockImplementation(() => {});
		labels.find((b) => b.dataset.term === 'chorus')!.click();
		flushSync();
		expect(seek).not.toHaveBeenCalled(); // the label is not the lyric line
		const card = host.querySelector('[data-point-sheet="glossary"]')!;
		expect(card.textContent).toContain(getDict('en')['glossary.chorus.def']);
		card.querySelector<HTMLButtonElement>('.hear')!.click();
		await Promise.resolve();
		expect(seek).toHaveBeenCalledWith(20 / 40);
		expect(JSON.parse(localStorage.getItem(GLOSSARY_LEARN_KEY)!).words.chorus.box).toBe(0);
	});
});
