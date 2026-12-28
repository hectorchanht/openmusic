// conv-697 PROVIDER-MODELS-GATE (edge): the model list is the provider's own, its real error reaches the
// answer without the key, and a model we did not choose runs inside the monthly budget.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as listPOST } from './+server';
import { POST as translatePOST } from '../translate/+server';
import { POST as intentPOST } from '../voice/intent/+server';
import { POST as transcribePOST } from '../voice/transcribe/+server';
import { __resetCatalog, INTENT_MODEL, safeWords } from '$lib/proxy/ai-models';
import { __resetVoiceBudget, __voiceNeuronsUsed, VOICE_MONTHLY_BUDGET_NEURONS } from '$lib/proxy/voice-ai';

const KEY = 'sk-listener-secret-123';
const fetchMock = vi.fn();
const run = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const price = (...p: [number, string][]) => ({ property_id: 'price', value: p.map(([price, unit]) => ({ price, unit })) });
const tokens = (i: number, o: number) => price([i, 'per M input tokens'], [o, 'per M output tokens']);
const model = (name: string, props: object[] = [], task = 'Text Generation') => ({ name, task: { name: task }, properties: props });
const ASR = 'Automatic Speech Recognition';
const CATALOG = [
	model('@cf/v/cheap', [tokens(0.1, 0.3)]),
	model('@cf/v/dear', [tokens(2, 11)]),
	model('@cf/v/unpriced'),
	model('@cf/v/unit-slip', [tokens(0.000011, 0.00011)]),
	model('@cf/openai/gpt-oss-20b', [tokens(0.2, 0.3)]),
	model('@cf/openai/gpt-oss-9', [tokens(0.2, 0.3)]),
	model('@cf/openai/whisper-large-v3-turbo', [price([0.0005, 'per audio minute'])], ASR),
	model('@cf/deepgram/nova-3', [price([0.0052, 'per audio minute'], [0.0092, 'per audio minute (websocket)'])], ASR),
	model('@cf/deepgram/flux', [price([0.0077, 'per audio minute (websocket)'])], ASR),
	model('@cf/v/pic', [], 'Text-to-Image')
];
let listed: unknown;

async function post(handler: unknown, path: string, body: object) {
	const url = `https://openmusic.lol${path}`;
	const request = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const res = await (handler as (e: unknown) => Promise<Response>)({ request, url: new URL(url), platform: { env: { AI: { run } } } });
	const text = await res.text();
	expect(text).not.toContain(KEY);
	return JSON.parse(text);
}
const list = (engine: string, feature = 'translate', apiKey?: string) => post(listPOST, '/api/ai-models', { engine, feature, apiKey });
const ask = (body: object) => post(intentPOST, '/api/voice/intent', { text: 'who wrote Yesterday?', lang: 'en', ...body });
const answer = (usage?: object) => ({ choices: [{ message: { content: '<think>{hm}</think>{"kind":"answer","query":"","answer":"ok"}' } }], usage });

beforeEach(() => {
	__resetCatalog();
	__resetVoiceBudget();
	listed = { models: CATALOG };
	run.mockReset().mockResolvedValue(answer({ prompt_tokens: 100, completion_tokens: 100 }));
	fetchMock.mockReset().mockImplementation(async () => json(listed));
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('PROVIDER-MODELS-GATE list', () => {
	it('a model the provider adds appears, a removed one is gone, with no code change', async () => {
		listed = { data: [{ id: 'a-1' }, { id: 'b-1' }, { id: 'whisper-9' }] };
		expect((await list('groq', 'voice', KEY)).models).toEqual(['a-1', 'b-1']);
		listed = { data: [{ id: 'b-1' }, { id: 'c-new' }, { id: 'whisper-10' }] };
		const next = await list('groq', 'voice', KEY);
		expect(next.models).toEqual(['b-1', 'c-new']);
		expect(next.speech).toEqual(['whisper-10']);
		expect(fetchMock).toHaveBeenCalledTimes(2); // one request answers both lists
		expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.groq.com/openai/v1/models');
	});

	it('Workers AI: chat models, and the speech models one recorded clip can use', async () => {
		const got = await list('workers-ai', 'voice');
		expect(got.models).toEqual(CATALOG.slice(0, 6).map((m) => m.name));
		expect(got.speech).toEqual(['@cf/openai/whisper-large-v3-turbo', '@cf/deepgram/nova-3']);
		expect((await list('gpt-oss')).models).toEqual(['@cf/openai/gpt-oss-20b', '@cf/openai/gpt-oss-9']);
	});

	it("keeps today's default model per engine and feature", async () => {
		listed = { data: [{ id: 'x' }] };
		expect(await list('openai', 'voice', KEY)).toMatchObject({ default: 'gpt-6-luna', speechDefault: 'gpt-transcribe' });
		listed = { models: CATALOG };
		expect((await list('workers-ai')).default).toBe('@cf/meta/m2m100-1.2b');
		expect((await list('workers-ai', 'voice')).default).toBe(INTENT_MODEL);
	});

	it("a refused key gives the provider's own words, never the key", async () => {
		fetchMock.mockImplementation(async () => json({ error: { message: `Incorrect API key provided: ${KEY}. See the docs.` } }, 401));
		expect(await list('openai', 'translate', KEY)).toMatchObject({ models: [], error: 'key', detail: 'Incorrect API key provided: [key]. See the docs. (HTTP 401)' });
	});

	it('a list that cannot be read is an error, not a built-in list', async () => {
		fetchMock.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
		expect(await list('workers-ai')).toMatchObject({ models: [], error: 'failed', detail: 'getaddrinfo ENOTFOUND' });
	});

	it('safeWords cuts a masked key and a part of a key', () => {
		expect(safeWords('Incorrect API key provided: sk-li****-123. Try again', KEY)).toBe('Incorrect API key provided: [key] Try again');
		expect(safeWords('key sk-listener-sec... was refused', KEY)).toBe('key [key] was refused');
		expect(safeWords('key sk-l...-123 was refused', KEY)).toBe('key [key] was refused');
	});
});

describe('PROVIDER-MODELS-GATE picked model', () => {
	it('the picked model is the one that runs, for voice and for lyrics', async () => {
		expect(await ask({ engine: 'workers-ai', model: '@cf/v/cheap' })).toEqual({ intent: { kind: 'answer', query: '', answer: 'ok' }, via: 'ai' });
		run.mockResolvedValue({ response: '{"lines":[{"n":1,"text":"Salut"}]}' });
		const { translated } = await post(translatePOST, '/api/translate', { lines: ['Hi'], to: 'fr', engine: 'workers-ai', model: '@cf/v/cheap' });
		expect(translated).toEqual(['Salut']);
		expect(run.mock.calls.map((c) => c[0])).toEqual(['@cf/v/cheap', '@cf/v/cheap']);
		fetchMock.mockImplementation(async () => json(answer()));
		await ask({ engine: 'groq', apiKey: KEY, model: 'v/new' });
		expect(JSON.parse(fetchMock.mock.lastCall![1].body).model).toBe('v/new');
	});

	it('a model outside the live catalog never runs on our bill', async () => {
		const out = await ask({ engine: 'workers-ai', model: '@cf/v/pic' });
		expect(out).toMatchObject({ error: 'failed', detail: "@cf/v/pic is not in Cloudflare's model list today" });
		expect((await ask({ engine: 'gpt-oss', model: '@cf/v/dear' })).error).toBe('failed');
		expect(run).not.toHaveBeenCalled();
	});

	it("a refusal of Workers AI reaches the listener in its own words", async () => {
		run.mockRejectedValue(new Error('5018: This account is not allowed to access this model.'));
		expect(await ask({ engine: 'workers-ai', model: '@cf/v/cheap' })).toMatchObject({ error: 'failed', detail: '5018: This account is not allowed to access this model.' });
		expect(run).toHaveBeenCalledTimes(1); // nobody answers in its place
	});

	// 100 in + 100 out at the highest prices (2 and 11 USD per 1M) = 118 neurons.
	it.each([
		['@cf/v/dear', 118],
		['@cf/v/unpriced', 118],
		['@cf/v/unit-slip', 118],
		['@cf/v/cheap', 4]
	])('%s is counted at %s neurons', async (name, neurons) => {
		expect((await ask({ engine: 'workers-ai', model: name })).via).toBe('ai');
		expect(Math.round(__voiceNeuronsUsed())).toBe(neurons);
	});

	it('a call that could pass the budget does not run, alone or side by side', async () => {
		__resetVoiceBudget(VOICE_MONTHLY_BUDGET_NEURONS - 100);
		expect((await ask({ engine: 'workers-ai', model: '@cf/v/dear' })).error).toBe('limit');
		expect(run).not.toHaveBeenCalled();
		__resetVoiceBudget(VOICE_MONTHLY_BUDGET_NEURONS - 9000); // room for one, not for two
		run.mockImplementation(() => new Promise((r) => setTimeout(r, 50, answer())));
		await Promise.all([1, 2, 3, 4].map(() => ask({ engine: 'workers-ai', model: '@cf/v/dear' })));
		expect(run).toHaveBeenCalledTimes(1);
	});

	it('an unreadable answer is counted, a failed call is not', async () => {
		run.mockResolvedValue({ response: 'no json here', usage: { prompt_tokens: 100, completion_tokens: 100 } });
		expect(await ask({ engine: 'workers-ai', model: '@cf/v/dear' })).toMatchObject({ error: 'failed', detail: 'the answer is not JSON' });
		expect(Math.round(__voiceNeuronsUsed())).toBe(118);
		__resetVoiceBudget();
		run.mockRejectedValue(new Error('3040: Capacity temporarily exceeded'));
		await ask({ engine: 'workers-ai', model: '@cf/v/dear' });
		expect(Math.round(__voiceNeuronsUsed())).toBe(0);
	});

	it('a catalog that gives no price at all runs nothing', async () => {
		listed = { models: [model('@cf/v/cheap', [price([1, 'per 1M input'], [2, 'per 1M output'])])] };
		expect((await ask({ engine: 'workers-ai', model: '@cf/v/cheap' })).detail).toContain('no price to count');
		expect(run).not.toHaveBeenCalled();
	});

	describe('picked speech model', () => {
		const hear = (speechModel = '@cf/deepgram/nova-3') =>
			post(transcribePOST, '/api/voice/transcribe?lang=en', { audio: btoa('a'.repeat(45_000)), mime: 'audio/webm', engine: 'workers-ai', speechModel });
		const heard = (extra = {}) => ({ results: { channels: [{ alternatives: [{ transcript: ' hello ' }] }] }, ...extra });

		it('hears the clip and is counted by its minute price', async () => {
			run.mockResolvedValue(heard());
			expect(await hear()).toEqual({ text: 'hello' });
			expect(run.mock.calls[0][0]).toBe('@cf/deepgram/nova-3');
			expect(Math.round(__voiceNeuronsUsed())).toBe(473); // one minute
			__resetVoiceBudget();
			run.mockResolvedValue(heard({ metadata: { duration: 300 } })); // near-silent audio is longer than its size says
			await hear();
			expect(Math.round(__voiceNeuronsUsed())).toBe(2364);
			expect((await hear('@cf/deepgram/flux')).error).toBe('failed');
		});

		it('clips side by side cannot pass the budget together', async () => {
			run.mockResolvedValue(heard());
			__resetVoiceBudget(VOICE_MONTHLY_BUDGET_NEURONS - 4000); // the most one clip can cost = 3545
			const all = await Promise.all([1, 2, 3, 4].map(() => hear()));
			expect(run).toHaveBeenCalledTimes(1);
			expect(all.filter((r) => r.error === 'limit')).toHaveLength(3);
		});
	});
});
