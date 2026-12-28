// AI voice button — edge-side Workers AI helpers (quick-261122-voice).
//
// Two calls, both on the existing `AI` binding (wrangler.jsonc, quick-261020-wai) — no new
// keys, no third-party egress:
//  - INTENT: @cf/meta/llama-3.3-70b-instruct-fp8-fast in JSON mode (json_schema) turns one
//    transcribed sentence into a VoiceIntent. ~700 tokens/call ≈ $0.0004. Falls back to
//    gpt-oss (the same provider), then to the pure rule parser — never throws. A listener can
//    pick any model of the live list instead; that one has no fallback.
//  - TRANSCRIBE: @cf/openai/whisper-large-v3-turbo ($0.0005/audio-minute) for devices with
//    no Web Speech API (the Capacitor Android WebView). Whisper large-v3 knows Cantonese
//    (`yue`), which is the whole point of the feature.
//
// COST CAP (todo: "AI backend + cost cap"): a per-isolate monthly neuron budget, the same
// best-effort posture as /api/translate's $5 guard, SEPARATE from it so a voice burst can
// never starve lyric translation (and vice versa). Over the cap → intent degrades to the rule
// parser, transcribe returns '' (the client says "didn't catch that"). Repeat intents are KV-
// cached (standing KV-cache rule) so a household asking "播帝女花" daily pays once.
import {
	INTENT_JSON_SCHEMA,
	intentSystemPrompt,
	normalizeIntent,
	whisperLanguage,
	type VoiceIntent,
	type VoiceLang
} from '$lib/services/voice-intent';

import { AUTO_PICK, engineNeedsKey, type AiPick } from '$lib/config/ai-engines';
import { EngineError, aiBinding, chatJson, engineError, transcribe, type AiBinding, type Bill, type Note } from './ai-engine';
import { INTENT_MODEL, WHISPER_MODEL, usdToNeurons, workersAiPrice } from './ai-models';

export { aiBinding, INTENT_MODEL, WHISPER_MODEL };

/** ≈ $2/month at $0.011/1K neurons beyond the free 10K/day — Hector's cost cap for voice. */
export const VOICE_MONTHLY_BUDGET_NEURONS = 180_000;

let neuronsUsed = 0;
let budgetMonth = '';

export function voiceBudgetOk(now = new Date()): boolean {
	const month = now.toISOString().slice(0, 7);
	if (month !== budgetMonth) {
		budgetMonth = month;
		neuronsUsed = 0;
	}
	return neuronsUsed < VOICE_MONTHLY_BUDGET_NEURONS;
}

function charge(out: unknown, fallbackNeurons: number): void {
	const n = (out as { usage?: { neurons?: number } } | null)?.usage?.neurons;
	neuronsUsed += typeof n === 'number' && Number.isFinite(n) ? n : fallbackNeurons;
}

const bill: Bill = {
	hold(n) {
		if (!voiceBudgetOk() || neuronsUsed + n > VOICE_MONTHLY_BUDGET_NEURONS) return false;
		neuronsUsed += n;
		return true;
	},
	add: (n) => void (neuronsUsed += n)
};

/** Test seam. */
export function __resetVoiceBudget(used = 0): void {
	neuronsUsed = used;
	budgetMonth = new Date().toISOString().slice(0, 7);
}

/** Test seam. */
export const __voiceNeuronsUsed = (): number => neuronsUsed;

/** Pull the model's JSON out of either shape Workers AI returns (object or string). */
export function extractJson(out: unknown): unknown {
	const r = (out as { response?: unknown } | null)?.response;
	if (r && typeof r === 'object') return r;
	if (typeof r !== 'string') return null;
	const m = r.match(/\{[\s\S]*\}/);
	if (!m) return null;
	try {
		return JSON.parse(m[0]);
	} catch {
		return null;
	}
}

/**
 * Ask the LLM for an intent. Returns null on ANY failure (no binding, budget, transport,
 * JSON-mode miss, invalid shape → `unknown` is treated as a miss so the caller's rule
 * fallback gets a chance).
 */
export async function aiIntent(
	env: unknown,
	text: string,
	lang: VoiceLang,
	pick: AiPick = AUTO_PICK,
	note?: Note
): Promise<VoiceIntent | null> {
	const ownKey = engineNeedsKey(pick.engine);
	if (!ownKey && !voiceBudgetOk()) {
		note?.('limit');
		return null;
	}
	const chat = async (who: AiPick) => {
		try {
			return normalizeIntent(
				await chatJson(
					env,
					who,
					{
						system: intentSystemPrompt(lang),
						user: text,
						schema: { ...INTENT_JSON_SCHEMA, additionalProperties: false },
						maxTokens: 1500
					},
					bill
				)
			);
		} catch (e) {
			const { code, detail } = engineError(e);
			note?.(code, detail);
			return null;
		}
	};
	if (ownKey || pick.engine === 'gpt-oss' || pick.model) return chat(pick);
	const ai = aiBinding(env);
	if (!ai) {
		note?.('failed', 'Workers AI is not connected');
		return null;
	}
	const messages = [
		{ role: 'system', content: intentSystemPrompt(lang) },
		{ role: 'user', content: text }
	];
	try {
		const out = await ai.run(INTENT_MODEL, {
			messages,
			max_tokens: 256,
			temperature: 0,
			response_format: { type: 'json_schema', json_schema: INTENT_JSON_SCHEMA }
		});
		charge(out, 60);
		// A genuine "unknown" is an answer, not a fault — no fallback-model retry for it; the
		// route decides whether the rule parser outranks it.
		return normalizeIntent(extractJson(out));
	} catch {
		return chat({ engine: 'gpt-oss' });
	}
}

/** Base64 without Buffer (works in workerd and node). */
export function toBase64(bytes: Uint8Array): string {
	let s = '';
	const CHUNK = 0x8000;
	for (let i = 0; i < bytes.length; i += CHUNK) {
		s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
	}
	return btoa(s);
}

/**
 * Speech to text. '' on any failure. OpenAI and Groq hear with their own speech model on the
 * listener's key; the Cloudflare engines (gpt-oss is text only) hear with Whisper on Workers AI, or
 * with the speech model picked from its live list.
 */
export async function aiTranscribe(
	env: unknown,
	audio: Uint8Array,
	lang: VoiceLang,
	pick: AiPick = AUTO_PICK,
	mime = 'audio/webm',
	note?: Note
): Promise<string> {
	if (audio.length === 0) return '';
	try {
		if (engineNeedsKey(pick.engine)) return await transcribe(pick, audio, mime, whisperLanguage(lang));
		const ai = aiBinding(env);
		if (!ai || !voiceBudgetOk()) {
			if (ai) note?.('limit');
			else note?.('failed', 'Workers AI is not connected');
			return '';
		}
		if (pick.speechModel) return heardText(await hearPicked(ai, pick.speechModel, audio, mime, lang));
		const out = await ai.run(WHISPER_MODEL, speechInput(WHISPER_MODEL, audio, mime, lang));
		charge(out, 20);
		return heardText(out);
	} catch (e) {
		const { code, detail } = engineError(e);
		note?.(code, detail);
		return '';
	}
}

/**
 * A picked speech model is billed by the minute and the length of a clip is unknown until it is heard.
 * Hold the price of near-silent audio (100 bytes a second) while it runs, then count the length the
 * model reports, and never less than speech at 750 bytes a second.
 */
async function hearPicked(ai: AiBinding, model: string, audio: Uint8Array, mime: string, lang: VoiceLang): Promise<unknown> {
	const perSecond = usdToNeurons(await workersAiPrice(model, 'speech')) / 60;
	const hold = (audio.length / 100) * perSecond;
	if (!bill.hold(hold)) throw new EngineError('limit');
	let out: unknown;
	try {
		out = await ai.run(model, speechInput(model, audio, mime, lang));
	} catch (e) {
		bill.add(-hold);
		throw e;
	}
	const o = out as {
		usage?: { neurons?: number };
		transcription_info?: { duration?: number };
		metadata?: { duration?: number };
	} | null;
	const seconds = Math.max(audio.length / 750, Number(o?.transcription_info?.duration) || 0, Number(o?.metadata?.duration) || 0);
	bill.add((o?.usage?.neurons ?? seconds * perSecond) - hold);
	return out;
}

/** Each speech family on Workers AI takes the clip in its own shape. */
function speechInput(model: string, audio: Uint8Array, mime: string, lang: VoiceLang): Record<string, unknown> {
	if (/deepgram/.test(model)) {
		const language = lang === 'yue' ? 'zh-HK' : whisperLanguage(lang);
		return { audio: { body: new Blob([audio as BlobPart]).stream(), contentType: mime }, language };
	}
	if (/whisper-large/.test(model))
		return { audio: toBase64(audio), task: 'transcribe', language: whisperLanguage(lang), vad_filter: true };
	return { audio: [...audio] };
}

function heardText(out: unknown): string {
	const o = out as {
		text?: unknown;
		results?: { channels?: { alternatives?: { transcript?: unknown }[] }[] };
	} | null;
	const text = o?.text ?? o?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
	return typeof text === 'string' ? text.trim() : '';
}
