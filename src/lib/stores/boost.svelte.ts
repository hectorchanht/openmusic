// boost store — the fan boost (推) state per CANONICAL song (openmusic-boost-chart v1).
//
// Keyed by boostKey(artist, title) — the golden-record key — so every surface showing the same
// song (Now Playing, the chart row, any provider variant) reads ONE snapshot and the count can
// never split. Emits raw outcomes (house rule: stores never localize); the component maps them to
// copy through OUTCOME_KEY.
//
// The device token is the server-issued 64-hex value from the FIRST boost, kept in localStorage;
// a cleared/blocked storage just means the server mints another (capped per account server-side).

import { browser } from '$app/environment';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { auth } from './auth.svelte';
import { boostKey, isBoostableKey } from '$lib/services/boost-ledger';
import {
	BOOST_DEVICE_KEY,
	DEVICE_RE,
	boostOutcomeOf,
	snapshotOf,
	type BoostOutcome,
	type BoostSnapshot
} from '$lib/services/boost-client';

function readDevice(): string | null {
	if (!browser) return null;
	try {
		const v = localStorage.getItem(BOOST_DEVICE_KEY);
		return v && DEVICE_RE.test(v) ? v : null;
	} catch {
		return null;
	}
}
function writeDevice(v: string): void {
	try {
		localStorage.setItem(BOOST_DEVICE_KEY, v);
	} catch {
		/* storage blocked — the next boost mints again, capped server-side */
	}
}

class Boosts {
	/** Canonical key → last known snapshot. */
	readonly states = new SvelteMap<string, BoostSnapshot>();
	/** Keys with a POST in flight (the button shows busy, a double tap is ignored). */
	readonly pending = new SvelteSet<string>();
	/** Bumped on every successful boost — the chart page re-polls on it so a push is SEEN. */
	version = $state(0);

	// Plain field (house rule): per-key last fetch time, never read reactively.
	private fetchedAt = new Map<string, number>();

	keyOf(artist: string, title: string): string {
		return boostKey(artist, title);
	}

	get(artist: string, title: string): BoostSnapshot | null {
		return this.states.get(boostKey(artist, title)) ?? null;
	}

	/** Seed a snapshot from the chart (no network) — never overwrites a fresher own state. */
	seed(key: string, boosts: number): void {
		const cur = this.states.get(key);
		if (!cur) this.states.set(key, { boosts, total: boosts, mine: false });
		else if (cur.boosts !== boosts) this.states.set(key, { ...cur, boosts });
	}

	/** Load a song's live count + own state (throttled to once per 30 s per song). */
	async load(artist: string, title: string, force = false): Promise<void> {
		if (!browser) return;
		const key = boostKey(artist, title);
		if (!isBoostableKey(key)) return;
		const last = this.fetchedAt.get(key) ?? 0;
		if (!force && Date.now() - last < 30_000) return;
		this.fetchedAt.set(key, Date.now());
		try {
			const q = new URLSearchParams({ artist, title });
			const r = await auth.authedFetch(`/api/boost?${q}`);
			const snap = snapshotOf(await r.json().catch(() => null));
			if (snap) this.states.set(key, snap);
		} catch {
			/* offline / transient — keep the last snapshot */
		}
	}

	/** Boost once. Optimistic: the count ticks up immediately and settles to the server's number. */
	async boost(artist: string, title: string): Promise<BoostOutcome> {
		const key = boostKey(artist, title);
		if (!browser || !isBoostableKey(key)) return 'error';
		if (!auth.user) return 'signin';
		const cur = this.states.get(key);
		if (cur?.mine) return 'already';
		if (this.pending.has(key)) return 'already';
		this.pending.add(key);
		const before = cur ?? { boosts: 0, total: 0, mine: false };
		this.states.set(key, { boosts: before.boosts + 1, total: before.total + 1, mine: true });
		try {
			const device = readDevice();
			const r = await auth.authedFetch('/api/boost', {
				method: 'POST',
				body: JSON.stringify({ artist, title, ...(device ? { device } : {}) })
			});
			const j = (await r.json().catch(() => null)) as { device?: unknown } | null;
			if (j && typeof j.device === 'string' && DEVICE_RE.test(j.device)) writeDevice(j.device);
			const outcome = boostOutcomeOf(r.status, j);
			const snap = snapshotOf(j);
			if (snap) this.states.set(key, snap);
			else this.states.set(key, before); // roll back the optimistic tick
			if (outcome === 'boosted') this.version++;
			return outcome;
		} catch {
			this.states.set(key, before);
			return 'error';
		} finally {
			this.pending.delete(key);
		}
	}
}

export const boosts = new Boosts();
