// Runs the engine a listener picked ($lib/config/ai-engines), edge side.
//
// KEY RULE: a listener's key arrives in the request body, lives in that request only and goes out in
// one Authorization header to that provider's fixed host. It is never stored, logged, put in a URL
// or a cache key, or sent back. The provider's own error text is passed on (conv-697) through safeWords,
// because it can quote the key.
import { ModelListError } from '@dawn-studio/ai-cache';
import {
	DEFAULT_MODELS,
	GPT_OSS_MODEL,
	refusalWords,
	thrownWords,
	usdToNeurons,
	workersAiPrice,
	type TokenPrice
} from './ai-models';
import {
	AUTO_PICK,
	cleanKey,
	cleanModel,
	engineNeedsKey,
	engineOf,
	type AiError,
	type AiFeature,
	type AiPick
} from '$lib/config/ai-engines';

export { GPT_OSS_MODEL };

/** Bring-your-own-key hosts with OpenAI-shaped endpoints. A listener picks an engine, never a URL. */
const OPENAI_SHAPED = {
	openai: {
		chat: 'https://api.openai.com/v1/chat/completions',
		transcribe: 'https://api.openai.com/v1/audio/transcriptions'
	},
	groq: {
		chat: 'https://api.groq.com/openai/v1/chat/completions',
		transcribe: 'https://api.groq.com/openai/v1/audio/transcriptions'
	}
} as const;

const CHAT_TIMEOUT_MS = 20_000;

export class EngineError extends Error {
	/** `detail`: the provider's own words, safe to show. */
	constructor(
		readonly code: AiError,
		readonly detail?: string
	) {
		super(detail ?? code);
	}
}

/** Hears why an engine gave no answer. */
export type Note = (e: AiError, detail?: string) => void;

/** Any thrown error as a code and the provider's own words. */
export function engineError(e: unknown): EngineError {
	if (e instanceof EngineError) return e;
	if (e instanceof ModelListError) return new EngineError(e.status ? statusError(e.status) : 'failed', e.message);
	return new EngineError('failed', thrownWords(e));
}

export interface AiBinding {
	run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export function aiBinding(env: unknown): AiBinding | null {
	const ai = (env as Record<string, unknown> | undefined)?.AI as AiBinding | undefined;
	return ai && typeof ai.run === 'function' ? ai : null;
}

/**
 * The pick in a request body. No engine = Auto (every client before the setting existed). An
 * engine this feature does not have, or a missing key, is an error code, never a quiet swap.
 */
export function parsePick(body: { engine?: unknown; apiKey?: unknown; model?: unknown; speechModel?: unknown }, feature: AiFeature): AiPick | AiError {
	if (body.engine === undefined || body.engine === null || body.engine === 'auto') return AUTO_PICK;
	const engine = engineOf(body.engine);
	if (!engine || !engine.features.includes(feature)) return 'failed';
	const pick: AiPick = { engine: engine.id };
	for (const k of ['model', 'speechModel'] as const) {
		if (!engine.models || !body[k]) continue;
		const model = cleanModel(body[k]);
		if (!model) return 'failed';
		pick[k] = model;
	}
	if (!engineNeedsKey(engine.id)) return pick;
	const apiKey = cleanKey(body.apiKey);
	return apiKey ? { ...pick, apiKey } : 'key';
}

/** HTTP status of a provider → what to tell the listener. */
export function statusError(status: number): AiError {
	if (status === 401 || status === 403) return 'key';
	return status === 402 || status === 429 || status === 456 ? 'limit' : 'failed';
}

async function post(url: string, apiKey: string | undefined, body: string | FormData, timeout: number): Promise<unknown> {
	const headers: Record<string, string> = { authorization: `Bearer ${apiKey ?? ''}` };
	if (typeof body === 'string') headers['content-type'] = 'application/json';
	let res: Response;
	try {
		res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeout) });
	} catch (e) {
		throw new EngineError('failed', thrownWords(e, apiKey));
	}
	if (!res.ok) throw new EngineError(statusError(res.status), await refusalWords(res, apiKey));
	return res.json().catch(() => {
		throw new EngineError('failed', 'the answer is not JSON');
	});
}

export interface ChatAsk {
	system: string;
	user: string;
	/** JSON schema of the answer; every property is required. */
	schema: Record<string, unknown>;
	maxTokens: number;
}

/** The monthly neuron budget of the feature that asks. */
export interface Bill {
	/** Count the most a call can cost before it runs. False, and nothing counted, when that passes the budget. */
	hold(neurons: number): boolean;
	/** Settle a hold: the difference with the real cost, negative when it cost less. */
	add(neurons: number): void;
}

/** A model we did not choose may think at length before it answers. */
const THINKING_ROOM = 4000;
const GPT_OSS_PRICE: TokenPrice = { in: 0.2, out: 0.3 };

/**
 * One JSON answer from a chat model: Workers AI on our `bill`, or OpenAI / Groq on the listener's key.
 * The default models get the settings we tuned for them. Any other model gets the plain request every
 * chat model takes, with the schema in the prompt.
 */
export async function chatJson(env: unknown, pick: AiPick, ask: ChatAsk, bill: Bill): Promise<unknown> {
	const own = pick.engine === 'openai' || pick.engine === 'groq';
	const model = pick.model ?? (own ? DEFAULT_MODELS[pick.engine]!.voice : GPT_OSS_MODEL);
	const tuned = !pick.model;
	const system = tuned ? ask.system : `${ask.system}\n\nReturn only JSON that fits this schema:\n${JSON.stringify(ask.schema)}`;
	const messages = [
		{ role: 'system', content: system },
		{ role: 'user', content: ask.user }
	];
	const maxTokens = ask.maxTokens + (tuned ? 0 : THINKING_ROOM);
	const effort = tuned || /gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {};
	if (own) {
		const strict = { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: ask.schema } } };
		const body = { model, messages, max_completion_tokens: maxTokens, ...effort, ...(tuned && strict) };
		return parseJson(contentOf(await post(OPENAI_SHAPED[pick.engine as 'openai' | 'groq'].chat, pick.apiKey, JSON.stringify(body), CHAT_TIMEOUT_MS)));
	}
	if (pick.engine !== 'gpt-oss' && pick.engine !== 'workers-ai') throw new EngineError('failed');
	const ai = aiBinding(env);
	if (!ai) throw new EngineError('failed', 'Workers AI is not connected');
	if (pick.engine === 'gpt-oss' && !/gpt-oss/.test(model)) throw new EngineError('failed', `${model} is not a GPT-OSS model`);
	const price = tuned ? GPT_OSS_PRICE : await workersAiPrice(model, 'chat');
	const neurons = (tokensIn: number, tokensOut: number) => usdToNeurons((tokensIn * price.in + tokensOut * price.out) / 1e6);
	// Hold the most this call can cost while it runs, so calls side by side cannot pass the budget together,
	// and settle before the answer is read: an unreadable answer was paid for too.
	// A token is at least one byte, so the byte count is the most the question can be.
	const asked = new TextEncoder().encode(system + ask.user).length;
	const hold = neurons(asked, maxTokens);
	if (!bill.hold(hold)) throw new EngineError('limit');
	let out: unknown;
	try {
		out = await ai.run(model, { messages, max_tokens: maxTokens, ...effort });
	} catch (e) {
		bill.add(-hold);
		throw e;
	}
	const u = (out as { usage?: { neurons?: number; prompt_tokens?: number; completion_tokens?: number } } | null)?.usage;
	const spent =
		typeof u?.neurons === 'number'
			? u.neurons
			: typeof u?.completion_tokens === 'number'
				? neurons(u.prompt_tokens ?? asked, u.completion_tokens)
				: hold;
	bill.add(spent - hold);
	return parseJson(contentOf(out));
}

/** Speech to text on the listener's own key. */
export async function transcribe(pick: AiPick, audio: Uint8Array, mime: string, language: string): Promise<string> {
	if (pick.engine !== 'openai' && pick.engine !== 'groq') throw new EngineError('failed');
	const host = OPENAI_SHAPED[pick.engine];
	const form = new FormData();
	const ext = /mp4|m4a/.test(mime) ? 'mp4' : /ogg/.test(mime) ? 'ogg' : /wav/.test(mime) ? 'wav' : 'webm';
	form.append('file', new Blob([audio as BlobPart], { type: mime }), `speech.${ext}`);
	const model = pick.speechModel ?? DEFAULT_MODELS[pick.engine]!.speech;
	form.append('model', model);
	// gpt-transcribe takes a list of likely languages, the other models take one.
	form.append(/^gpt-transcribe/.test(model) ? 'languages[]' : 'language', language);
	const out = await post(host.transcribe, pick.apiKey, form, CHAT_TIMEOUT_MS);
	const text = (out as { text?: unknown } | null)?.text;
	return typeof text === 'string' ? text.trim() : '';
}

// Final answer text only; a reasoning field is private notes, not the answer.
function contentOf(raw: unknown): string {
	const o = raw as { response?: unknown; choices?: { message?: { content?: unknown } }[] } | null;
	const c = o?.choices?.[0]?.message?.content ?? o?.response;
	return typeof c === 'string' ? c : c && typeof c === 'object' ? JSON.stringify(c) : '';
}

function parseJson(text: string): unknown {
	// Some models write their thinking into the answer, closed by this tag.
	const answer = text.slice(text.lastIndexOf('</think>') + 1);
	try {
		return JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1));
	} catch {
		throw new EngineError('failed', text.trim() ? 'the answer is not JSON' : 'the answer is empty');
	}
}
