import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import NpLyrics from './NpLyrics.svelte';
import Nowbar from './Nowbar.svelte';
import { player } from '$lib/stores/player.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { warmScript } from '$lib/services/zh-convert';
import { setLyricOffset } from '$lib/stores/lyric-offset.svelte';
import { TRANSLATION_DEFAULTS } from '$lib/config/defaults';
import type { Track } from '$lib/sources/types';

// openmusic-japanese-lines-hidden-behind-zh-2026-12-31 — Netease ships `愛してる (我爱你)`. With
// every setting at its default (lyrics translation off) the pane and the Nowbar held only the
// Chinese: translateMode defaults to 'replace' and hid the original, while the picker that
// controls it is not on screen. Mounted surfaces, real settings store.

const UID = 'netease:embedded-pair';
// Line 1: inline clause. Line 2: the translation on its own row at the same stamp.
const LRC = ['[00:10.00]愛してる (我爱你)', '[00:20.00]さよならだけ', '[00:20.00]只有再见'].join('\n');
const KEYS = ['lyricsLang', 'translateMode', 'lyricsHideParenLines', 'lyricsHideParenTranslation'] as const;

describe('embedded translation pairs (mounted)', () => {
	let host: HTMLElement;
	let apps: ReturnType<typeof mount>[] = [];
	const set = (v: Partial<Record<(typeof KEYS)[number], unknown>>) => Object.assign(settings, v);
	const nowbarWas = settings.nowbarLyrics;
	const scriptWas = settings.zhScript;

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		for (const k of KEYS) set({ [k]: TRANSLATION_DEFAULTS[k] });
		settings.nowbarLyrics = true;
		setLyricOffset(UID, 0);
		player.current = {
			uid: UID, source: 'netease', songid: 'embedded-pair', title: 'Pair', artist: 'Tester', album: '', cover: null, lrc: LRC
		} as unknown as Track;
		player.duration = 40;
		player.currentTime = 12;
		player.playing = false;
		player.loading = false;
		player.lyricsFetching = false;
		host = document.createElement('div');
		host.className = 'panel';
		document.body.appendChild(host);
	});

	afterEach(() => {
		for (const a of apps) unmount(a);
		apps = [];
		host.remove();
		for (const k of KEYS) set({ [k]: TRANSLATION_DEFAULTS[k] });
		settings.nowbarLyrics = nowbarWas;
		settings.zhScript = scriptWas;
		vi.unstubAllGlobals();
	});

	/** Rendered rows, readings (<rt>) left out, Han compared script-blind for the two words used. */
	function pane(): string[] {
		apps.push(mount(NpLyrics, { target: host, props: { sheetState: 'half' } }));
		flushSync();
		return [...host.querySelectorAll('.lyrics p[data-i]')].map((p) => {
			const c = p.cloneNode(true) as HTMLElement;
			c.querySelectorAll('rt').forEach((r) => r.remove());
			return (c.textContent ?? '').trim().replace('爱', '愛').replace('见', '見');
		});
	}
	function bar(): string {
		apps.push(mount(Nowbar, { target: host, props: { variant: 'docked' } }));
		flushSync();
		return host.querySelector('.np-lyricrow')?.textContent ?? '';
	}

	it('defaults: each Japanese line shows, its translation right under it', () => {
		expect(pane()).toEqual(['愛してる', '我愛你', 'さよならだけ', '只有再見']);
	});

	it('defaults: the Nowbar shows the sung line, not its translation', () => {
		expect(bar()).toContain('愛してる');
	});

	it('translation on + Replace: the original gives way to its translation', () => {
		set({ lyricsLang: 'zh-Hant', translateMode: 'replace' });
		expect(pane()).toHaveLength(2);
		expect(bar()).not.toContain('愛してる');
	});

	it('the clause follows the Chinese script lock on the pane and the Nowbar', async () => {
		await warmScript('zh-Hant');
		settings.zhScript = 'zh-Hant';
		pane();
		const raw = host.textContent ?? '';
		expect(raw).toContain('我愛你');
		expect(raw).not.toContain('我爱你');
		// Replace puts the clause itself on the Nowbar.
		set({ lyricsLang: 'zh-Hant', translateMode: 'replace' });
		const line = bar();
		expect(line).toContain('我愛你');
		expect(line).not.toContain('我爱你');
	});

	it('the credit label of a Japanese writer follows the script lock on the pane', async () => {
		await warmScript('zh-Hant');
		settings.zhScript = 'zh-Hant';
		player.current = { ...player.current, lrc: `[00:00.00]作词 : Billy Choi/茉ひる\n${LRC}` } as unknown as Track;
		expect(pane()[0]).toBe('作詞 : Billy Choi/茉ひる');
	});

	it('translation on + Show below: both lines', () => {
		set({ lyricsLang: 'zh-Hant', translateMode: 'below' });
		expect(pane()).toHaveLength(4);
	});

	it('Replace with embedded lines hidden never leaves the moment blank', () => {
		set({ lyricsLang: 'zh-Hant', translateMode: 'replace', lyricsHideParenLines: true });
		expect(pane()).toHaveLength(2);
		expect(bar()).toContain('愛してる');
	});
});
