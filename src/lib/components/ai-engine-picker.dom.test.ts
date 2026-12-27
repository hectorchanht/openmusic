// @vitest-environment happy-dom
// conv-685 AI-ENGINE-GATE (client): tapping an engine in the picker is what the next request carries.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 't' }));
// happy-dom has no localStorage on an opaque origin; the stores read it while they are imported.
vi.hoisted(() => {
	const mem = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		get length() { return mem.size; },
		key: (i: number) => [...mem.keys()][i] ?? null,
		getItem: (k: string) => mem.get(k) ?? null,
		setItem: (k: string, v: string) => void mem.set(k, String(v)),
		removeItem: (k: string) => void mem.delete(k),
		clear: () => mem.clear()
	});
});
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/services/api-base', async (orig) => ({ ...(await orig<object>()), apiFetch }));

import AiEnginePicker from './AiEnginePicker.svelte';
import { aiEngine } from '$lib/stores/ai-engine.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { translateLinesEx } from '$lib/services/translate';
import { clipRequest } from '$lib/services/voice-capture';
import { BACKUP_EXACT_KEYS } from '$lib/backup/backup-logic';

const KEY = 'gsk-listener-key-1';
let app: ReturnType<typeof mount> | null = null;
const changed = vi.fn();
function show(feature: 'translate' | 'voice') {
	app = mount(AiEnginePicker, { target: document.body, props: { feature, onchange: changed } });
	flushSync();
}
const tap = (label: string) => {
	const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.trim() === label);
	if (!b) throw new Error(`no button ${label}`);
	b.click();
	flushSync();
};
const sent = (n: number) => JSON.parse(apiFetch.mock.calls[n][1].body);
const send = (lines: string[]) => translateLinesEx(lines, 'fr', { ai: aiEngine.pick('translate') });

beforeEach(() => {
	localStorage.clear();
	for (const id of ['groq', 'openai', 'deepl'] as const) aiEngine.removeKey(id);
	aiEngine.choose('auto');
	changed.mockReset();
	apiFetch.mockReset().mockImplementation(async (_u: string, init: { body: string }) => {
		const b = JSON.parse(init.body);
		return new Response(JSON.stringify({ translated: b.lines.map((l: string) => `${l} ${b.engine ?? 'auto'}`), flags: b.lines.map(() => true) }));
	});
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
});

describe('AI-ENGINE-GATE picker', () => {
	it('Auto sends the request it always sent; a tapped engine is carried, with its own cache', async () => {
		show('translate');
		expect((await send(['Hi'])).out).toEqual(['Hi auto']);
		expect(sent(0)).toEqual({ lines: ['Hi'], to: 'fr' });
		tap('Google Translate');
		expect(changed).toHaveBeenCalledTimes(1);
		expect((await send(['Hi'])).out).toEqual(['Hi google']);
		expect(sent(1)).toEqual({ lines: ['Hi'], to: 'fr', engine: 'google' });
		tap('Auto');
		expect((await send(['Hi'])).out).toEqual(['Hi auto']);
		expect(apiFetch).toHaveBeenCalledTimes(2);
	});

	it('a keyed engine asks for the key; Auto answers until it is saved', async () => {
		show('translate');
		tap('Groq');
		expect(aiEngine.active('translate')).toBe('auto');
		const input = document.querySelector('input')!;
		expect(input.type).toBe('password');
		input.value = KEY;
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		flushSync();
		await send(['Yo']);
		expect(sent(0)).toEqual({ lines: ['Yo'], to: 'fr', engine: 'groq', apiKey: KEY });
		expect(document.querySelector('input')).toBeNull();
		tap('Remove Groq key');
		expect(aiEngine.active('translate')).toBe('auto');
		expect(localStorage.getItem('openmusic:ai-keys:v1')).toBe('{}');
	});

	it('the key is in no synced or backed-up entry and in no cache key', async () => {
		aiEngine.choose('groq');
		expect(aiEngine.setKey('groq', KEY)).toBe(true);
		await send(['Key test']);
		for (let i = 0; i < localStorage.length; i++) {
			const k = localStorage.key(i)!;
			expect(k).not.toContain(KEY);
			if (k !== 'openmusic:ai-keys:v1') expect(localStorage.getItem(k), k).not.toContain(KEY);
		}
		expect(BACKUP_EXACT_KEYS).not.toContain('openmusic:ai-keys:v1');
	});

	it('voice: a translate-only pick leaves the voice button on Auto and says so', () => {
		aiEngine.choose('google');
		show('voice');
		expect(aiEngine.pick('voice').engine).toBe('auto');
		expect(document.body.textContent).toContain('Google Translate only translates');
		tap('GPT-OSS');
		expect(aiEngine.pick('voice').engine).toBe('gpt-oss');
		expect(settings.aiEngine).toBe('gpt-oss');
	});

	it('a recorded clip carries the engine and key in the body, raw audio for Auto', async () => {
		const blob = new Blob(['abc'], { type: 'audio/webm;codecs=opus' });
		expect((await clipRequest(blob, { engine: 'auto' })).body).toBe(blob);
		const init = await clipRequest(blob, { engine: 'groq', apiKey: KEY });
		expect(JSON.stringify(init.headers)).not.toContain(KEY);
		expect(JSON.parse(init.body as string)).toEqual({ audio: btoa('abc'), mime: 'audio/webm', engine: 'groq', apiKey: KEY });
	});

	it('a refused key is not retried and its reason is on screen', async () => {
		aiEngine.choose('groq');
		aiEngine.setKey('groq', KEY);
		show('translate');
		apiFetch.mockImplementation(async () => new Response(JSON.stringify({ translated: ['No'], flags: [false], error: 'key' })));
		await send(['No']);
		flushSync();
		expect(apiFetch).toHaveBeenCalledTimes(1);
		expect(document.querySelector('[role=alert]')?.textContent).toContain('Groq refused the API key');
	});
});
