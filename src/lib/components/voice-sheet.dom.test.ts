// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Track } from '$lib/sources/types';

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/services/voice-capture', () => ({
	captureMode: () => 'speech',
	startCapture: () => ({ stop() {}, abort() {} }),
	stopSpeaking() {},
	speak() {}
}));
const m = vi.hoisted(() => ({ searchAll: vi.fn() }));
vi.mock('$lib/services/catalog', async (orig) => ({ ...(await orig<typeof import('$lib/services/catalog')>()), searchAll: m.searchAll }));

import VoiceSheet from './VoiceSheet.svelte';
import { voice } from '$lib/stores/voice.svelte';
import { player } from '$lib/stores/player.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { ensureFoldReady } from '$lib/services/zh-convert';
import { toast } from '$lib/stores/toast.svelte';

const hello = { uid: 'qq-1', source: 'qq', songid: '1', title: 'Hello', artist: 'Adele', album: '', cover: null } as unknown as Track;
const labels = () => [...document.querySelectorAll('.sheet button')].map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());
const button = (name: string) => document.querySelector<HTMLButtonElement>(`.sheet button[aria-label="${name}"]`)!;
const field = () => document.querySelector<HTMLInputElement>('.sheet form input');

describe('VOICE-DIRECT-GATE the sheet', () => {
	let app: ReturnType<typeof mount>;
	const play = vi.spyOn(player, 'play');

	beforeAll(() => ensureFoldReady());
	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ intent: { kind: 'play_song', query: 'hello', answer: '' } }))));
		play.mockReset().mockResolvedValue(undefined as never);
		vi.spyOn(player, 'firstReady').mockImplementation(async (l) => l[0]);
		m.searchAll.mockResolvedValue({ interleaved: [hello] });
		settings.appLang = 'en';
		settings.voiceLang = 'en';
		settings.reduceMotion = true;
		app = mount(VoiceSheet, { target: document.body });
		voice.start();
		flushSync();
	});
	afterEach(() => {
		voice.close();
		unmount(app);
		document.body.innerHTML = '';
	});

	it('opens on the microphone with examples and no text field', () => {
		expect(field()).toBeNull();
		expect([...document.querySelectorAll('.examples li')].map((li) => li.textContent)).toHaveLength(3);
	});

	it('the big button opens a focused text field within the tap, and leads back', () => {
		button('Type instead').click();
		expect(document.activeElement).toBe(field());
		button('Speak instead').click();
		flushSync();
		expect([voice.phase, field()]).toEqual(['listening', null]);
	});

	it('typed text plays on submit: no confirm step; the toast names the song and offers Undo', async () => {
		button('Type instead').click();
		const input = field()!;
		input.value = 'play hello';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		document.querySelector('.sheet form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1), 4_000);
		flushSync();
		expect(play.mock.calls[0][0]).toMatchObject({ uid: 'qq-1' });
		expect(voice.open).toBe(false);
		expect([toast.msg, toast.action?.label]).toEqual(['Playing “Hello” — Adele', 'Undo']);
	});

	it('no phase offers OK or No', () => {
		const all = [];
		for (const phase of ['listening', 'typing', 'thinking', 'error'] as const) {
			voice.phase = phase;
			flushSync();
			all.push(...labels());
		}
		voice.proposal = { kind: 'choose', why: 'several', label: 'Adele', tracks: [hello] };
		voice.phase = 'choose';
		flushSync();
		all.push(...labels());
		voice.proposal = { kind: 'none', reason: 'not-understood', query: '' };
		voice.phase = 'card';
		flushSync();
		all.push(...labels());
		expect(all.filter((l) => /^(ok|no|yes|confirm)\b/i.test(l ?? ''))).toEqual([]);
	});
});
