// The AI engine pick on the client: which engine answers now, the listener's own keys, and why the
// last answer failed. The PICK is an ordinary preference (settings.aiEngine: persisted, synced). The
// KEYS live in their own localStorage entry on this device: it is outside the backup key set, so a
// key never enters a backup file, account sync or the action log.
import { browser } from '$app/environment';
import { settings } from '$lib/stores/settings.svelte';
import {
	cleanKey,
	engineNeedsKey,
	engineOf,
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

class AiEngineStore {
	private keys = $state<Record<string, string>>(loadKeys());
	/** Why the last answer of each feature failed (named engines only; null = it worked). */
	errors = $state<Record<AiFeature, AiError | null>>({ translate: null, voice: null });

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
		this.errors = { translate: null, voice: null };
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
		this.errors = { translate: null, voice: null };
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
		const onError = (e: AiError | null) => {
			if (this.active(feature) === engine && this.errors[feature] !== e) this.errors[feature] = e;
		};
		return { engine, apiKey: this.keys[engine], onError };
	}
}

export const aiEngine = new AiEngineStore();
