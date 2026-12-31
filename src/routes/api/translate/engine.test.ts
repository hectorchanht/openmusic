// conv-685 AI-ENGINE-GATE: the engine the listener picked is the one that is called, a failed pick
// is reported and never swapped for another provider, and a key reaches its provider only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as translatePOST } from './+server';
import { POST as intentPOST } from '../voice/intent/+server';
import { POST as transcribePOST } from '../voice/transcribe/+server';
import { resetRates } from '$lib/proxy/rate-limit';
import { GPT_OSS_MODEL } from '$lib/proxy/ai-engine';
import { INTENT_MODEL, WHISPER_MODEL, __resetVoiceBudget, VOICE_MONTHLY_BUDGET_NEURONS } from '$lib/proxy/voice-ai';

const KEY = 'sk-listener-secret-123';
const fetchMock = vi.fn();
const run = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const chat = (answer: unknown) => ({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } });

function kvMock() {
	const store = new Map<string, string>();
	return { store, get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) };
}
let kv = kvMock();

async function post(handler: unknown, path: string, body: unknown) {
	const url = `https://openmusic.lol${path}`;
	const request = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const event = { request, url: new URL(url), platform: { env: { AI: { run }, TRANSLATE_CACHE: kv } } };
	const res = await (handler as (e: unknown) => Promise<Response>)(event);
	const text = await res.text();
	return { text, headers: res.headers, data: JSON.parse(text) };
}
const translate = (body: object) => post(translatePOST, '/api/translate', { lines: ['Hello moon', 'Good night'], to: 'fr', ...body });
const hosts = () => fetchMock.mock.calls.map((c) => new URL(String(c[0])).host);

// Every provider answers with its own mark, so an answer proves who wrote it.
beforeEach(() => {
	kv = kvMock();
	__resetVoiceBudget();
	run.mockReset().mockImplementation(async (model: string, input: { text?: string; messages?: { content: string }[] }) => {
		if (model === WHISPER_MODEL) return { text: 'whisper' };
		if (model === INTENT_MODEL) return { response: { kind: 'answer', query: '', answer: 'llama' } };
		if (model !== GPT_OSS_MODEL) return { translated_text: (input.text ?? '').split('\n').map((l) => `${l} m2m`).join('\n') };
		const user = input.messages?.[1].content ?? '';
		if (!user.startsWith('{')) return chat({ kind: 'answer', query: '', answer: 'gpt-oss' });
		return chat({ lines: JSON.parse(user).lines.map((l: { n: number; text: string }) => ({ n: l.n, text: `${l.text} oss` })) });
	});
	fetchMock.mockReset().mockImplementation(async (input: string, init?: { body?: string | FormData }) => {
		const url = new URL(String(input));
		if (url.pathname.endsWith('/transcriptions')) return json({ text: url.host });
		if (url.host.includes('deepl')) return json({ translations: [{ text: JSON.parse(init!.body as string).text[0].replace(/(moon|night)/g, '$1 deepl') }] });
		if (url.host === 'translate.googleapis.com') {
			const lines = url.searchParams.get('q')!.split('\n');
			return json([lines.map((l, i) => [`${i ? '\n' : ''}${/^‹|^$/.test(l) ? l : `${l} google`}`, l])]);
		}
		const user = JSON.parse(init!.body as string).messages[1].content as string;
		if (!user.startsWith('{')) return json(chat({ kind: 'answer', query: '', answer: url.host }));
		return json(chat({ lines: JSON.parse(user).lines.map((l: { n: number; text: string }) => ({ n: l.n, text: `${l.text} ${url.host}` })) }));
	});
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('AI-ENGINE-GATE lyrics translation', () => {
	it.each([
		['workers-ai', undefined, [], 'm2m'],
		['gpt-oss', undefined, [], 'oss'],
		['google', undefined, ['translate.googleapis.com'], 'google'],
		['deepl', `${KEY}:fx`, ['api-free.deepl.com'], 'deepl'],
		['deepl', KEY, ['api.deepl.com'], 'deepl'],
		['openai', KEY, ['api.openai.com'], 'api.openai.com'],
		['groq', KEY, ['api.groq.com'], 'api.groq.com']
	])('%s answers when it is picked (key %s)', async (engine, apiKey, wantHosts, mark) => {
		const { data } = await translate({ engine, apiKey });
		expect(data.translated).toEqual([`Hello moon ${mark}`, `Good night ${mark}`]);
		expect(data.flags).toEqual([true, true]);
		expect(data.error).toBeUndefined();
		expect([...new Set(hosts())]).toEqual(wantHosts);
		expect(run.mock.calls.length > 0).toBe(wantHosts.length === 0);
	});

	it('no engine = Auto: gpt-oss answers the whole batch in one call', async () => {
		expect((await translate({})).data.translated).toEqual(['Hello moon oss', 'Good night oss']);
		expect(run.mock.calls.map((c) => c[0])).toEqual([GPT_OSS_MODEL]);
	});

	it('Auto: a line gpt-oss left out is filled by the cascade, shown but never stored', async () => {
		const answer = run.getMockImplementation()!;
		run.mockImplementation(async (model: string, input: { text?: string }) =>
			model === GPT_OSS_MODEL ? chat({ lines: [{ n: 1, text: 'Bonjour lune' }] }) : answer(model, input)
		);
		const { data } = await translate({});
		expect(data).toEqual({ translated: ['Bonjour lune', 'Good night m2m'], flags: [true, true] });
		expect([...kv.store.values()]).toEqual(['Bonjour lune']);
		run.mockImplementation(answer);
		expect((await translate({})).data.translated).toEqual(['Bonjour lune', 'Good night oss']);
	});

	it('Auto: gpt-oss down = the cascade answers, and the good answer is asked for again later', async () => {
		const answer = run.getMockImplementation()!;
		run.mockImplementation(async (model: string, input: { text?: string }) => {
			if (model === GPT_OSS_MODEL) throw new Error('down');
			return answer(model, input);
		});
		expect((await translate({})).data.translated).toEqual(['Hello moon m2m', 'Good night m2m']);
		expect(kv.store.size).toBe(0);
	});

	it('Auto: a line that needs no translation is an answer, asked for once', async () => {
		run.mockImplementation(async () => chat({ lines: [{ n: 1, text: 'la la la' }] }));
		expect((await translate({ lines: ['la la la'] })).data).toEqual({ translated: ['la la la'], flags: [true] });
		run.mockClear();
		await translate({ lines: ['la la la', ''] });
		expect(run).not.toHaveBeenCalled();
	});

	it.each([
		[401, 'key'],
		[429, 'limit'],
		[500, 'failed']
	])('a picked engine that answers %i reports "%s" and nobody else is asked', async (status, code) => {
		fetchMock.mockImplementation(async () => json({ error: `bad key ${KEY}` }, status));
		for (const engine of ['openai', 'groq', 'deepl']) {
			fetchMock.mockClear();
			const { data, text, headers } = await translate({ engine, apiKey: KEY });
			expect(data).toEqual({ translated: ['Hello moon', 'Good night'], flags: [false, false], error: code, detail: `bad key [key] (HTTP ${status})` });
			expect(text).not.toContain(KEY);
			expect(headers.get('cache-control')).toBe('no-store');
			expect(new Set(hosts()).size).toBe(1);
		}
		expect(run).not.toHaveBeenCalled();
	});

	it('a picked Google that is refused once is asked again, not replaced', async () => {
		fetchMock.mockImplementationOnce(async () => json({}, 429));
		const { data } = await translate({ engine: 'google' });
		expect(data.translated[0]).toBe('Hello moon google');
		expect(new Set(hosts())).toEqual(new Set(['translate.googleapis.com']));
		fetchMock.mockImplementation(async () => json({}, 429));
		expect((await translate({ lines: ['Still here'], engine: 'google' })).data.error).toBe('failed');
		// A refused batch is not re-sent line by line: 4 tries for 12 lines, not 4 + 48.
		fetchMock.mockClear();
		await translate({ lines: Array.from({ length: 12 }, (_, i) => `Line ${i}`), engine: 'google' });
		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(run).not.toHaveBeenCalled();
	});

	it('a missing key or an unknown engine calls nobody', async () => {
		expect((await translate({ engine: 'openai' })).data.error).toBe('key');
		expect((await translate({ engine: 'https://evil.example' })).data.error).toBe('failed');
		expect(fetchMock).not.toHaveBeenCalled();
		expect(run).not.toHaveBeenCalled();
	});

	it('engines never share a cache entry, and a repeat is served from its own', async () => {
		expect((await translate({ engine: 'google' })).data.translated[0]).toContain('google');
		expect((await translate({ engine: 'gpt-oss' })).data.translated[0]).toContain('oss');
		expect((await translate({ engine: 'workers-ai' })).data.translated[0]).toContain('m2m');
		const calls = fetchMock.mock.calls.length + run.mock.calls.length;
		expect((await translate({ engine: 'google' })).data.translated[0]).toContain('google');
		expect((await translate({ engine: 'gpt-oss' })).data.translated[0]).toContain('oss');
		expect(fetchMock.mock.calls.length + run.mock.calls.length).toBe(calls);
	});

	it('an answer on the listener’s key is not stored on the server; the key goes in one header', async () => {
		const log = ['log', 'warn', 'error', 'info'].map((m) => vi.spyOn(console, m as 'log').mockImplementation(() => {}));
		await translate({ engine: 'openai', apiKey: KEY });
		await post(intentPOST, '/api/voice/intent', { text: 'who sang this', lang: 'en', engine: 'openai', apiKey: KEY });
		expect(kv.store.size).toBe(0);
		for (const [url, init] of fetchMock.mock.calls) {
			expect(String(url)).not.toContain(KEY);
			expect(init.body).not.toContain(KEY);
			expect(init.headers.authorization).toBe(`Bearer ${KEY}`);
		}
		for (const spy of log) {
			expect(JSON.stringify(spy.mock.calls)).not.toContain(KEY);
			spy.mockRestore();
		}
	});

	it('a line the chat engine left out stays original and is flagged', async () => {
		run.mockImplementation(async () => chat({ lines: [{ n: 2, text: 'Bonne nuit' }] }));
		const { data } = await translate({ engine: 'gpt-oss' });
		expect(data).toEqual({ translated: ['Hello moon', 'Bonne nuit'], flags: [false, true], error: 'failed', detail: 'the answer left out some lines' });
	});
});

describe('/api/translate is not an open relay', () => {
	const from = (headers: Record<string, string>, body: object) => {
		const url = 'https://openmusic.lol/api/translate';
		const request = new Request(url, { method: 'POST', body: JSON.stringify({ lines: ['x'], to: 'fr', ...body }) });
		for (const [k, v] of Object.entries(headers)) request.headers.set(k, v);
		return (translatePOST as unknown as (e: unknown) => Promise<Response>)({ request, url: new URL(url), platform: { env: { AI: { run }, TRANSLATE_CACHE: kv } } });
	};
	const batch = (tag: string) => Array.from({ length: 150 }, (_, i) => `${tag} ${i}`);
	beforeEach(resetRates);

	it('a page of another site is refused before anything is spent; a server and our own page are not', async () => {
		expect((await from({ origin: 'https://evil.example' }, {})).status).toBe(403);
		expect(run).not.toHaveBeenCalled();
		expect((await from({}, {})).status).toBe(200);
		expect((await from({ origin: 'https://openmusic.lol' }, {})).status).toBe(200);
	});

	it('one client gets 1500 new lines in ten minutes, then a marked 429; cached lines and other clients go on', async () => {
		const ip = { 'cf-connecting-ip': '203.0.113.9' };
		for (let i = 0; i < 10; i++) expect((await from(ip, { lines: batch(`b${i}`) })).status).toBe(200);
		run.mockClear();
		const refused = await from(ip, { lines: ['one more'] });
		expect([refused.status, refused.headers.get('x-openmusic-throttled')]).toEqual([429, '1']);
		expect(run).not.toHaveBeenCalled();
		expect((await from(ip, { lines: batch('b3') })).status).toBe(200);
		expect((await from({ 'cf-connecting-ip': '203.0.113.11' }, { lines: ['x'.repeat(400_000)] })).status).toBe(429);
		expect((await from({ 'cf-connecting-ip': '203.0.113.10' }, { lines: ['one more'] })).status).toBe(200);
	});
});

describe('AI-ENGINE-GATE voice button', () => {
	const ask = (body: object) => post(intentPOST, '/api/voice/intent', { text: 'who wrote Yesterday?', lang: 'en', ...body });

	it.each([
		['auto', undefined, 'llama'],
		['workers-ai', undefined, 'llama'],
		['gpt-oss', undefined, 'gpt-oss'],
		['openai', KEY, 'api.openai.com'],
		['groq', KEY, 'api.groq.com']
	])('%s answers when it is picked', async (engine, apiKey, answer) => {
		const { data } = await ask({ engine, apiKey });
		expect(data).toEqual({ intent: { kind: 'answer', query: '', answer }, via: 'ai' });
	});

	it('a failed pick is reported; the rules answer, no other AI does', async () => {
		fetchMock.mockImplementation(async () => json({ error: { message: 'Invalid API Key' } }, 401));
		const { data } = await ask({ text: 'play Yesterday', engine: 'groq', apiKey: KEY });
		expect(data).toMatchObject({ intent: { kind: 'play_song' }, via: 'rules', error: 'key', detail: 'Invalid API Key (HTTP 401)' });
		expect(run).not.toHaveBeenCalled();
	});

	it('engines never share an intent cache entry', async () => {
		await ask({});
		expect((await ask({ engine: 'gpt-oss' })).data.intent.answer).toBe('gpt-oss');
		expect((await ask({ engine: 'gpt-oss' })).data.via).toBe('cache');
	});

	it('the monthly budget guards both built-in engines, not the listener’s own key', async () => {
		__resetVoiceBudget(VOICE_MONTHLY_BUDGET_NEURONS);
		expect((await ask({ engine: 'gpt-oss' })).data.error).toBe('limit');
		expect(run).not.toHaveBeenCalled();
		expect((await ask({ engine: 'groq', apiKey: KEY })).data.via).toBe('ai');
	});

	it.each([
		['gpt-oss', undefined, 'whisper'],
		['openai', KEY, 'api.openai.com'],
		['groq', KEY, 'api.groq.com']
	])('speech with %s is heard by its own model', async (engine, apiKey, text) => {
		const { data } = await post(transcribePOST, '/api/voice/transcribe?lang=yue', { audio: btoa('abc'), mime: 'audio/webm', engine, apiKey });
		expect(data).toEqual({ text });
		if (!apiKey) return;
		const form = fetchMock.mock.calls[0][1].body as FormData;
		expect((form.get('file') as File).size).toBe(3);
		expect(form.get(engine === 'openai' ? 'languages[]' : 'language')).toBe('yue');
	});
});
