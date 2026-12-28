// The AI engine pick on the client: which engine answers now, the listener's own keys, and why the
// last answer failed. The PICK is an ordinary preference (settings.aiEngine: persisted, synced). The
// KEYS live in their own localStorage entry on this device: it is outside the backup key set, so a
// key never enters a backup file, account sync or the action log.
import { browser } from '$app/environment';
import { settings } from '$lib/stores/settings.svelte';
import { apiFetch } from '$lib/services/api-base';
import {
	cleanKey,
	engineNeedsKey,
	engineOf,
	pickBody,
	pickTag,
	type AiEngineId,
	type AiError,
	type AiFeature,
	type AiPick
} from '$lib/config/ai-engines';

const KEYS_KEY = 'openmusic:ai-keys:v1';

function loadKeys(): Record<string, string> {
	if (!browser) return {};
	try {
		const raw = JSON.parse(localStorage.getItem(KEYS_KEY) ?? '{}') as Record<string, unknown>;
		return Object.fromEntries(Object.entries(raw).filter(([id, k]) => engineOf(id) && cleanKey(k))) as Record<string, string>;
	} catch {
		return {};
	}
}

/** What an engine offers now, or why its provider gave no list (`detail` = its own words). */
export interface ModelList {
	models: string[];
	speech: string[];
	default?: string;
	speechDefault?: string;
	error?: AiError;
	detail?: string;
}
type ModelJob = 'chat' | 'speech';
const modelSlot = (id: AiEngineId, job: ModelJob) => (job === 'speech' ? `${id}:speech` : id);

class AiEngineStore {
	private keys = $state<Record<string, string>>(loadKeys());
	/** Why the last answer of each feature failed (named engines only; null = it worked). */
	errors = $state<Record<AiFeature, AiError | null>>({ translate: null, voice: null });
	/** The provider's own words for that error ('' = it said nothing). */
	details = $state<Record<AiFeature, string>>({ translate: '', voice: '' });

	private clearErrors(): void {
		this.errors = { translate: null, voice: null };
		this.details = { translate: '', voice: '' };
	}

	hasKey(id: AiEngineId): boolean {
		return !!this.keys[id];
	}

	/** False when the key cannot be a key (empty, spaces, not ASCII); nothing is saved then. */
	setKey(id: AiEngineId, raw: string): boolean {
		const key = cleanKey(raw);
		if (!key) return false;
		this.writeKeys({ ...this.keys, [id]: key });
		return true;
	}

	removeKey(id: AiEngineId): void {
		const { [id]: _gone, ...rest } = this.keys;
		this.writeKeys(rest);
	}

	private writeKeys(next: Record<string, string>): void {
		this.keys = next;
		this.clearErrors();
		if (!browser) return;
		try {
			localStorage.setItem(KEYS_KEY, JSON.stringify(next));
		} catch {
			/* quota: the key works until this page closes */
		}
	}

	choose(id: AiEngineId): void {
		settings.aiEngine = id;
		settings.save();
		this.clearErrors();
	}

	/** The model picked for an engine; '' = its default. */
	model(id: AiEngineId, job: ModelJob = 'chat'): string {
		return settings.aiModels[modelSlot(id, job)] ?? '';
	}

	chooseModel(id: AiEngineId, job: ModelJob, model: string): void {
		const { [modelSlot(id, job)]: _old, ...rest } = settings.aiModels;
		settings.aiModels = model ? { ...rest, [modelSlot(id, job)]: model } : rest;
		settings.save();
		this.clearErrors();
	}

	/** Ask the engine's provider for its models now. Never throws: the reason comes back in the list. */
	async listModels(id: AiEngineId, feature: AiFeature): Promise<ModelList> {
		const none = { models: [], speech: [] };
		try {
			const res = await apiFetch('/api/ai-models', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ feature, ...pickBody({ engine: id, apiKey: this.keys[id] }) })
			});
			if (!res.ok) return { ...none, error: 'failed', detail: `HTTP ${res.status}` };
			return { ...none, ...((await res.json()) as Partial<ModelList>) };
		} catch (e) {
			return { ...none, error: 'failed', detail: (e as Error)?.message };
		}
	}

	/**
	 * The engine that will answer `feature` now. Auto stands in when the pick cannot serve it (a
	 * translate-only engine for voice) or still waits for its key; the picker says so on screen.
	 */
	active(feature: AiFeature): AiEngineId {
		const id = settings.aiEngine;
		if (!engineOf(id)?.features.includes(feature)) return 'auto';
		return engineNeedsKey(id) && !this.keys[id] ? 'auto' : id;
	}

	/** What a request for `feature` carries. */
	pick(feature: AiFeature): AiPick {
		const engine = this.active(feature);
		if (engine === 'auto') return { engine };
		const speechModel = feature === 'voice' ? this.model(engine, 'speech') : '';
		// A late answer of an earlier engine, model or key says nothing about the present one.
		const asked = () => JSON.stringify([this.tag(feature), this.model(engine, 'speech'), this.keys[engine]]);
		const mine = asked();
		const onError = (e: AiError | null, detail = '') => {
			if (asked() !== mine) return;
			if (this.errors[feature] !== e) this.errors[feature] = e;
			if (this.details[feature] !== detail) this.details[feature] = detail;
		};
		return { engine, apiKey: this.keys[engine], model: this.model(engine) || undefined, speechModel: speechModel || undefined, onError };
	}

	/** Who answers `feature` now, engine and picked model: caches and re-runs key on it. */
	tag(feature: AiFeature): string {
		const engine = this.active(feature);
		return pickTag({ engine, model: this.model(engine) });
	}
}

export const aiEngine = new AiEngineStore();
