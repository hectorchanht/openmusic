// The models an engine can run today, asked from its provider (conv-697, canon Dawn-App-Playbook).
//
// The only model names in this app are the defaults below, one per engine and job. Everything else a
// listener can pick comes from `engineModels`, so a model the provider adds or retires shows here
// without a code change. A list that cannot be read is an error with the provider's own words, never
// a built-in list in its place.
import { listModels, ModelListError, providerErrorText, redactKey, type ProviderModel } from '@dawn-studio/ai-cache';
import type { AiEngineId, AiFeature } from '$lib/config/ai-engines';

export const GPT_OSS_MODEL = '@cf/openai/gpt-oss-20b';
export const M2M_MODEL = '@cf/meta/m2m100-1.2b';
export const INTENT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';

type Job = AiFeature | 'speech';
/** What each engine runs until the listener picks another model. */
export const DEFAULT_MODELS: Partial<Record<AiEngineId, Record<Job, string>>> = {
	'workers-ai': { translate: M2M_MODEL, voice: INTENT_MODEL, speech: WHISPER_MODEL },
	'gpt-oss': { translate: GPT_OSS_MODEL, voice: GPT_OSS_MODEL, speech: WHISPER_MODEL },
	openai: { translate: 'gpt-6-luna', voice: 'gpt-6-luna', speech: 'gpt-transcribe' },
	groq: { translate: 'openai/gpt-oss-120b', voice: 'openai/gpt-oss-120b', speech: 'whisper-large-v3-turbo' }
};

/**
 * A provider's error text, safe to show. Providers quote the key they refused, whole or masked
 * (OpenAI: "sk-ab****wxyz"), so any word that is masked or shares 8 characters with the key is cut.
 */
export function safeWords(text: string, apiKey?: string): string {
	const key = apiKey ?? '';
	const leaks = (word: string) => {
		if (/\*{2,}|\w(\.{3}|…)[\w-]/.test(word)) return true;
		for (let i = 0; i + 8 <= key.length; i++) if (word.includes(key.slice(i, i + 8))) return true;
		return false;
	};
	return redactKey(text, key)
		.split(/\s+/)
		.map((w) => (leaks(w) ? '[key]' : w))
		.join(' ')
		.trim()
		.slice(0, 300);
}

/** The words of a refused HTTP answer. */
export async function refusalWords(res: Response, apiKey?: string): Promise<string> {
	return safeWords(providerErrorText(redactKey(await res.text().catch(() => ''), apiKey ?? ''), res.status), apiKey);
}

/** The words of a thrown error (no answer, a timeout, a Workers AI refusal). */
export function thrownWords(e: unknown, apiKey?: string): string {
	const err = e as { name?: string; message?: string } | null;
	return err?.name === 'TimeoutError' ? 'no answer in time' : safeWords(String(err?.message ?? e), apiKey);
}

/** USD per 1M tokens. */
export interface TokenPrice {
	in: number;
	out: number;
}
interface Catalog {
	at: number;
	chat: ProviderModel[];
	speech: ProviderModel[];
	tokenPrice: Map<string, TokenPrice>;
	/** USD per audio minute. */
	minutePrice: Map<string, number>;
}
interface CatalogRow {
	name?: string;
	task?: { name?: string };
	properties?: { property_id?: string; value?: unknown }[];
}

const isSpeech = (m: ProviderModel) => /whisper|transcri/i.test(m.id) && !/realtime|-live\b/i.test(m.id);

/** One request to the provider, read twice: the chat models and the speech models. */
async function ask(provider: string, apiKey?: string): Promise<{ chat: ProviderModel[]; all: ProviderModel[]; body: Response }> {
	let answer: Promise<Response> | undefined;
	const once = async (url: string, init?: RequestInit) => (await (answer ??= fetch(url, init))).clone();
	const chat = await listModels(provider, { apiKey, fetch: once });
	const all = await listModels(provider, { apiKey, chatOnly: false, fetch: once });
	return { chat, all, body: await answer! };
}

const CATALOG_TTL_MS = 5 * 60_000;
// A price under this is a unit slip in the catalog (one row lists 0.000011 per 1M tokens), not a bargain.
const MIN_TOKEN_PRICE = 0.01;
let catalog: Catalog | null = null;

/** Test seam. */
export function __resetCatalog(): void {
	catalog = null;
}

async function readCatalog(): Promise<Catalog> {
	const { chat, all, body } = await ask('workers-ai');
	const rows = new Map(((await body.json()) as { models: CatalogRow[] }).models.map((r) => [r.name, r]));
	const prices = (id: string) => {
		const v = rows.get(id)?.properties?.find((p) => p.property_id === 'price')?.value;
		return (Array.isArray(v) ? v : []) as { unit?: string; price?: number }[];
	};
	const priceOf = (id: string, unit: RegExp) => {
		const found = prices(id).filter((p) => unit.test(String(p.unit)) && Number(p.price) > 0);
		return found.length ? Math.max(...found.map((p) => Number(p.price))) : undefined;
	};
	const highest = (unit: RegExp) => Math.max(...[...rows.keys()].map((id) => priceOf(id ?? '', unit) ?? 0));
	const IN = /^per M input/;
	const OUT = /^per M output/;
	const MINUTE = /^per audio minute$/;
	const tokens = (id: string, unit: RegExp) => {
		const p = priceOf(id, unit);
		return p !== undefined && p >= MIN_TOKEN_PRICE ? p : highest(unit);
	};
	// A model priced only per websocket minute cannot answer one recorded clip.
	const speech = all.filter(
		(m) =>
			/speech recognition/i.test(rows.get(m.id)?.task?.name ?? '') &&
			(!prices(m.id).length || priceOf(m.id, MINUTE) !== undefined)
	);
	return {
		at: Date.now(),
		chat,
		speech,
		tokenPrice: new Map(chat.map((m) => [m.id, { in: tokens(m.id, IN), out: tokens(m.id, OUT) }])),
		minutePrice: new Map(speech.map((m) => [m.id, priceOf(m.id, MINUTE) ?? highest(/^per audio minute/)]))
	};
}

/**
 * The models of an engine now, for its picker. Always asks the provider.
 * @throws ModelListError with the provider's own words
 */
export async function engineModels(engine: AiEngineId, apiKey?: string): Promise<{ chat: ProviderModel[]; speech: ProviderModel[] }> {
	try {
		if (engine === 'openai' || engine === 'groq') {
			const { chat, all } = await ask(engine, apiKey);
			return { chat, speech: all.filter(isSpeech) };
		}
		catalog = await readCatalog();
		const chat = engine === 'gpt-oss' ? catalog.chat.filter((m) => /gpt-oss/.test(m.id)) : catalog.chat;
		return { chat, speech: catalog.speech };
	} catch (e) {
		const known = e instanceof ModelListError ? e : null;
		throw new ModelListError(engine, thrownWords(e, apiKey), known?.status);
	}
}

/**
 * What a picked Workers AI model costs. It runs on our bill, so a model that is not in the live
 * catalog does not run, and one without a price counts at the highest price of the catalog.
 */
export async function workersAiPrice(model: string, kind: 'chat'): Promise<TokenPrice>;
export async function workersAiPrice(model: string, kind: 'speech'): Promise<number>;
export async function workersAiPrice(model: string, kind: 'chat' | 'speech'): Promise<TokenPrice | number> {
	if (!catalog || Date.now() - catalog.at > CATALOG_TTL_MS) catalog = await readCatalog();
	const price = (kind === 'chat' ? catalog.tokenPrice : catalog.minutePrice).get(model);
	if (price === undefined) throw new ModelListError('workers-ai', `${model} is not in Cloudflare's model list today`);
	// The catalog changed its price units: without any price to count at, the model does not run.
	if (typeof price === 'number' ? !price : !price.in || !price.out) throw new ModelListError('workers-ai', `Cloudflare lists no price to count ${model} at`);
	return price;
}

/** Workers AI bills $0.011 per 1,000 neurons. */
export const usdToNeurons = (usd: number): number => (usd / 0.011) * 1000;
