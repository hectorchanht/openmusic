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
// Requests for the model list are kept apart: these tests count the answers a listener gets.
let offer: object | Promise<Response>;
const calls = (path: string) => apiFetch.mock.calls.filter((c) => c[0] === path).map((c) => JSON.parse(c[1].body));
const sent = (n: number) => calls('/api/translate')[n];
const serve = (answer: (body: { lines: string[]; engine?: string }) => object) =>
	apiFetch.mockImplementation(async (u: string, init: { body: string }) => {
		if (u === '/api/ai-models') return offer instanceof Promise ? offer : new Response(JSON.stringify(offer));
		return new Response(JSON.stringify(answer(JSON.parse(init.body))));
	});
const settle = async () => {
	await new Promise((ok) => setTimeout(ok));
	flushSync();
};
const send = (lines: string[]) => translateLinesEx(lines, 'fr', { ai: aiEngine.pick('translate') });

beforeEach(() => {
	localStorage.clear();
	for (const id of ['groq', 'openai', 'deepl'] as const) aiEngine.removeKey(id);
	aiEngine.choose('auto');
	settings.aiModels = {};
	changed.mockReset();
	apiFetch.mockReset();
	offer = { models: ['v/one', 'v/std'], speech: [], default: 'v/std' };
	serve((b) => ({ translated: b.lines.map((l) => `${l} ${b.engine ?? 'auto'}`), flags: b.lines.map(() => true) }));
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

	it('a late failure of an earlier speech model or key is not shown for the present one', () => {
		aiEngine.choose('groq');
		aiEngine.setKey('groq', KEY);
		const old = aiEngine.pick('voice');
		aiEngine.chooseModel('groq', 'speech', 'whisper-b');
		old.onError?.('failed', 'late words');
		expect(aiEngine.errors.voice).toBeNull();
		const oldKey = aiEngine.pick('voice');
		aiEngine.setKey('groq', `${KEY}-new`);
		oldKey.onError?.('key', 'late words');
		expect(aiEngine.errors.voice).toBeNull();
		aiEngine.pick('voice').onError?.('key', 'present words');
		expect(aiEngine.details.voice).toBe('present words');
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
		serve(() => ({ translated: ['No'], flags: [false], error: 'key', detail: 'Invalid API Key (HTTP 401)' }));
		await send(['No']);
		flushSync();
		expect(calls('/api/translate')).toHaveLength(1);
		const alert = document.querySelector('[role=alert]')?.textContent;
		expect(alert).toContain('Groq refused the API key');
		expect(alert).toContain('Invalid API Key (HTTP 401)');
	});
});

describe('PROVIDER-MODELS-GATE picker', () => {
	const select = (job = 'chat') => document.querySelector(`select[id$="-${job}"]`) as unknown as HTMLSelectElement | null;
	const options = (job?: string) => [...(select(job)?.options ?? [])].map((o) => o.value);
	const choose = (value: string, job?: string) => {
		select(job)!.value = value;
		select(job)!.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
	};

	it('shows a skeleton, then exactly what the provider offers, with the default first', async () => {
		let answer!: (r: Response) => void;
		offer = new Promise<Response>((ok) => (answer = ok));
		aiEngine.choose('gpt-oss');
		show('translate');
		expect(document.querySelector('[role=status] .sk')).not.toBeNull();
		expect(select()).toBeNull();
		answer(new Response(JSON.stringify({ models: ['v/new-today', 'v/std'], speech: [], default: 'v/std' })));
		await settle();
		expect(document.querySelector('.sk')).toBeNull();
		expect(options()).toEqual(['', 'v/new-today']);
		expect(select()!.options[0].text).toBe('Default: v/std');
		expect(calls('/api/ai-models')).toEqual([{ feature: 'translate', engine: 'gpt-oss' }]);
	});

	it('the picked model is what the next request carries, with its own cache; default sends none', async () => {
		aiEngine.choose('gpt-oss');
		show('translate');
		await settle();
		await send(['Model']);
		expect(sent(0)).toEqual({ lines: ['Model'], to: 'fr', engine: 'gpt-oss' });
		choose('v/one');
		expect(changed).toHaveBeenCalledTimes(1);
		await send(['Model']);
		expect(sent(1)).toEqual({ lines: ['Model'], to: 'fr', engine: 'gpt-oss', model: 'v/one' });
		choose('');
		await send(['Model']);
		expect(calls('/api/translate')).toHaveLength(2); // the default's own cached answer
	});

	it('a picked model the provider dropped is named, not swapped', async () => {
		aiEngine.choose('gpt-oss');
		aiEngine.chooseModel('gpt-oss', 'chat', 'v/gone');
		show('translate');
		await settle();
		expect(select()!.value).toBe('v/gone');
		expect(document.querySelector('[role=alert]')?.textContent).toContain('GPT-OSS no longer offers v/gone');
	});

	it("a list that failed shows the provider's own words and a retry", async () => {
		aiEngine.choose('groq');
		aiEngine.setKey('groq', KEY);
		offer = { models: [], speech: [], error: 'key', detail: 'Invalid API Key (HTTP 401)' };
		show('translate');
		await settle();
		expect(document.querySelector('[role=alert]')?.textContent).toContain('Invalid API Key (HTTP 401)');
		expect(select()).toBeNull();
		offer = { models: ['v/one'], speech: [], default: 'v/std' };
		tap('Retry');
		await settle();
		expect(options()).toEqual(['', 'v/one']);
	});

	it('voice also offers the speech models; lyrics requests never carry one', async () => {
		offer = { models: ['v/one'], speech: ['v/ear', 'v/std-ear'], default: 'v/std', speechDefault: 'v/std-ear' };
		aiEngine.choose('gpt-oss');
		show('voice');
		await settle();
		choose('v/ear', 'speech');
		expect(aiEngine.pick('voice').speechModel).toBe('v/ear');
		expect(changed).not.toHaveBeenCalled();
		await send(['Ear']);
		expect(sent(0)).toEqual({ lines: ['Ear'], to: 'fr', engine: 'gpt-oss' });
	});
});
