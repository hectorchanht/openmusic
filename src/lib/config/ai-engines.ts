// The AI engines a listener can pick (conv-685: a default is fine, a forced provider is not).
// PURE and shared by the client and the edge, so both sides agree on ids, features and keys.
// One setting (settings.aiEngine) serves lyrics/name translation and the voice button.
//
// `auto` is the default and keeps the behaviour from before the setting existed: the translate
// cascade (Azure, DeepL, Workers AI, Google) and the Workers AI voice models. A NAMED engine never
// falls back to another provider: when it fails, the listener is told and nothing else answers.

export type AiFeature = 'translate' | 'voice';
export type AiEngineId = 'auto' | 'workers-ai' | 'gpt-oss' | 'google' | 'deepl' | 'openai' | 'groq';
/** Why a named engine gave no answer. `key`: refused or missing key. `limit`: quota or budget. */
export type AiError = 'key' | 'limit' | 'failed';

export interface AiEngine {
	id: AiEngineId;
	/** Product name, the same in every UI language ('' for auto: the UI says it via t()). */
	label: string;
	features: readonly AiFeature[];
	/** Set = the listener brings their own key; this is where they get one. */
	keyUrl?: string;
	/** Its provider offers more than one model: the picker asks for the list ($lib/proxy/ai-models). */
	models?: true;
}

export const AI_ENGINES: readonly AiEngine[] = [
	{ id: 'auto', label: '', features: ['translate', 'voice'] },
	{ id: 'workers-ai', label: 'Cloudflare', features: ['translate', 'voice'], models: true },
	{ id: 'gpt-oss', label: 'GPT-OSS', features: ['translate', 'voice'], models: true },
	{ id: 'google', label: 'Google Translate', features: ['translate'] },
	{ id: 'deepl', label: 'DeepL', features: ['translate'], keyUrl: 'https://www.deepl.com/your-account/keys' },
	{ id: 'openai', label: 'OpenAI', features: ['translate', 'voice'], keyUrl: 'https://platform.openai.com/api-keys', models: true },
	{ id: 'groq', label: 'Groq', features: ['translate', 'voice'], keyUrl: 'https://console.groq.com/keys', models: true }
];

export const DEFAULT_AI_ENGINE: AiEngineId = 'auto';

export function engineOf(id: unknown): AiEngine | undefined {
	return AI_ENGINES.find((e) => e.id === id);
}

export function engineNeedsKey(id: AiEngineId): boolean {
	return !!engineOf(id)?.keyUrl;
}

/** A plausible key: printable ASCII only, so it can always travel in a header. */
export function cleanKey(raw: unknown): string {
	const k = typeof raw === 'string' ? raw.trim() : '';
	return /^[\x21-\x7e]{8,400}$/.test(k) ? k : '';
}

/** A model id as providers write them; '' for anything else. */
export function cleanModel(raw: unknown): string {
	return typeof raw === 'string' && /^[\w@~][\w@~./:+-]{0,199}$/.test(raw) ? raw : '';
}

/** What one request carries. The key goes in the JSON body only, never in a URL or header of ours. */
export interface AiPick {
	engine: AiEngineId;
	apiKey?: string;
	/** A model from the provider's live list; absent = the engine's default. */
	model?: string;
	/** The same for speech to text. */
	speechModel?: string;
	/** Client side: told after each answer why the engine failed (with the provider's own words), or null when it worked. */
	onError?: (e: AiError | null, detail?: string) => void;
}

export const AUTO_PICK: AiPick = { engine: 'auto' };

/** The request-body part of a pick. Auto sends nothing, so its requests stay as they were. */
export function pickBody(ai: AiPick | undefined): Omit<AiPick, 'engine' | 'onError'> & { engine?: AiEngineId } {
	if (!ai || ai.engine === 'auto') return {};
	const { engine, apiKey, model, speechModel } = ai;
	return { engine, ...(apiKey && { apiKey }), ...(model && { model }), ...(speechModel && { speechModel }) };
}

/** Who wrote an answer: the engine, plus the model when it is not the default. No '@': cache slots split on it. */
export function pickTag(ai: AiPick | undefined): string {
	if (!ai) return 'auto';
	return ai.model ? `${ai.engine}~${ai.model.replaceAll('@', '')}` : ai.engine;
}

/** Cache-key segment of a tag: '' for auto (its existing entries stay valid), '<tag>:' otherwise. */
export function engineKeyPart(tag: string | undefined): string {
	return !tag || tag === 'auto' ? '' : `${tag}:`;
}

/** The sentence that goes with each error code. */
export const AI_ERROR_KEY = { key: 'ai.errKey', limit: 'ai.errLimit', failed: 'ai.errFailed' } as const;
