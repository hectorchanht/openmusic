// Runs the engine a listener picked ($lib/config/ai-engines), edge side.
//
// KEY RULE: a listener's key arrives in the request body, lives in that request only and goes out in
// one Authorization header to that provider's fixed host. It is never stored, logged, put in a URL
// or a cache key, or sent back. Provider error text is not passed on: it can quote part of a key.
import {
	AUTO_PICK,
	cleanKey,
	engineNeedsKey,
	engineOf,
	type AiError,
	type AiFeature,
	type AiPick
} from '$lib/config/ai-engines';

export const GPT_OSS_MODEL = '@cf/openai/gpt-oss-20b';

/** Bring-your-own-key hosts with OpenAI-shaped endpoints. A listener picks an engine, never a URL. */
const OPENAI_SHAPED = {
	openai: {
		chat: 'https://api.openai.com/v1/chat/completions',
		transcribe: 'https://api.openai.com/v1/audio/transcriptions',
		chatModel: 'gpt-6-luna',
		speechModel: 'gpt-transcribe',
		// gpt-transcribe takes a list of likely languages, the Whisper models take one.
		languageField: 'languages[]'
	},
	groq: {
		chat: 'https://api.groq.com/openai/v1/chat/completions',
		transcribe: 'https://api.groq.com/openai/v1/audio/transcriptions',
		chatModel: 'openai/gpt-oss-120b',
		speechModel: 'whisper-large-v3-turbo',
		languageField: 'language'
	}
} as const;

const CHAT_TIMEOUT_MS = 20_000;

export class EngineError extends Error {
	constructor(readonly code: AiError) {
		super(code);
	}
}

export const errorCode = (e: unknown): AiError => (e instanceof EngineError ? e.code : 'failed');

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
export function parsePick(body: { engine?: unknown; apiKey?: unknown }, feature: AiFeature): AiPick | AiError {
	if (body.engine === undefined || body.engine === null || body.engine === 'auto') return AUTO_PICK;
	const engine = engineOf(body.engine);
	if (!engine || !engine.features.includes(feature)) return 'failed';
	if (!engineNeedsKey(engine.id)) return { engine: engine.id };
	const apiKey = cleanKey(body.apiKey);
	return apiKey ? { engine: engine.id, apiKey } : 'key';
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
	} catch {
		throw new EngineError('failed');
	}
	if (!res.ok) throw new EngineError(statusError(res.status));
	return res.json().catch(() => {
		throw new EngineError('failed');
	});
}

export interface ChatAsk {
	system: string;
	user: string;
	/** JSON schema of the answer; every property is required. */
	schema: Record<string, unknown>;
	maxTokens: number;
}

export interface ChatAnswer {
	json: unknown;
	/** Workers AI neurons spent, for the caller's budget guard (0 on the listener's own key). */
	neurons: number;
}

/** One JSON answer from a chat engine: gpt-oss on Workers AI, or OpenAI / Groq on the listener's key. */
export async function chatJson(env: unknown, pick: AiPick, ask: ChatAsk): Promise<ChatAnswer> {
	const messages = [
		{ role: 'system', content: ask.system },
		{ role: 'user', content: ask.user }
	];
	if (pick.engine === 'gpt-oss') {
		const ai = aiBinding(env);
		if (!ai) throw new EngineError('failed');
		const out = await ai.run(GPT_OSS_MODEL, { messages, max_tokens: ask.maxTokens, reasoning_effort: 'low' });
		return { json: parseJson(contentOf(out)), neurons: gptOssNeurons(out) };
	}
	if (pick.engine !== 'openai' && pick.engine !== 'groq') throw new EngineError('failed');
	const host = OPENAI_SHAPED[pick.engine];
	const out = await post(
		host.chat,
		pick.apiKey,
		JSON.stringify({
			model: host.chatModel,
			messages,
			max_completion_tokens: ask.maxTokens,
			reasoning_effort: 'low',
			response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: ask.schema } }
		}),
		CHAT_TIMEOUT_MS
	);
	return { json: parseJson(contentOf(out)), neurons: 0 };
}

/** Speech to text on the listener's own key. */
export async function transcribe(pick: AiPick, audio: Uint8Array, mime: string, language: string): Promise<string> {
	if (pick.engine !== 'openai' && pick.engine !== 'groq') throw new EngineError('failed');
	const host = OPENAI_SHAPED[pick.engine];
	const form = new FormData();
	const ext = /mp4|m4a/.test(mime) ? 'mp4' : /ogg/.test(mime) ? 'ogg' : /wav/.test(mime) ? 'wav' : 'webm';
	form.append('file', new Blob([audio as BlobPart], { type: mime }), `speech.${ext}`);
	form.append('model', host.speechModel);
	form.append(host.languageField, language);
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
	try {
		return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
	} catch {
		throw new EngineError('failed');
	}
}

// Workers AI price of gpt-oss-20b: 18,182 neurons per 1M input tokens, 27,273 per 1M output.
function gptOssNeurons(raw: unknown): number {
	const u = (raw as { usage?: { neurons?: number; prompt_tokens?: number; completion_tokens?: number } } | null)?.usage;
	if (typeof u?.neurons === 'number') return u.neurons;
	return u ? ((u.prompt_tokens ?? 0) * 18_182 + (u.completion_tokens ?? 0) * 27_273) / 1e6 : 40;
}
