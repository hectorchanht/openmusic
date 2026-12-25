// Cross-device sync engine (quick-261020-acct) — browser-guarded, never-throw.
//
// The server stores ONE backup envelope per user (PUT/GET /api/me/sync); this engine keeps
// the local copy and the server copy converged. Every pass GETs first (sync-p0-gaps,
// 2026-12-23) so a device that changed data offline can never blind-push over a newer
// cloud copy — the old push-first order lost the other device's concurrent edits:
//   - local dirty, server NOT ahead of our meta → PUSH only the changed keys (null =
//     delete a key the client no longer carries), guarded by baseUpdatedAt: if another
//     device wrote between our GET and PUT the server answers 409 and the pass retries
//     once through the merge path below. Clean keys never leave the device
//     (quick-261020-incsync).
//   - server ahead of our meta (local clean OR dirty) → quick-261023-syncmerge: MERGE
//     each present family with the local copy (union; tombstones suppress deletes) instead
//     of replacing; when local was dirty too, the merged result is pushed back (only the
//     keys that differ from the remote) BEFORE validate + applyEnvelope +
//     location.reload() (35-D-13: every store re-runs load() cold; never a live
//     re-hydrate). A family ABSENT from the remote envelope is delete-wins for a SELECTED
//     family; a DESELECTED family is carried through locally untouched (see
//     keepDeselectedFamilies) — unchecking stops syncing, it never deletes local data.
//   - server has nothing → PUSH the local envelope as the baseline.
//   - quick-261023-syncmerge-review: on FIRST sign-in, when both sides hold differing data,
//     the engine stays parked until the user picks Merge / Keep this device / Use cloud in
//     the review modal (checkFirstSync/resolveFirstSync below) — never an auto-merge.
// quick-261118-xdresume — IDLE-ONLY player application: a pull whose merged player state
// differs from the local one is DEFERRED (nothing applied, no reload) while this device is
// actively playing, probed via the optional SyncHooks.isPlaying. The engine still never imports
// the player store — the auth store wires the probe (see shouldDeferPull below).
//
// Only the backup key set travels (BACKUP_EXACT_KEYS + the name-tr prefix family — exactly
// what buildEnvelope reads), and the change hash covers exactly that set, so a cover-cache
// write can never trigger a sync.
//
// quick-261020-sync — the sync-item PICKER: settings.syncItems (SYNC_DEFAULTS in
// $lib/config/defaults) selects which of the six families travels (quick-261118-xdresume
// added the player family — 35-D-02 superseded for player state, 2026-11-18). The engine reads the
// selection from the settings blob through the `read` closure (never the settings runes
// singleton), filters push AND pull by it (filterEnvelopeKeys), and folds it into the
// change hash so a pure toggle counts as dirty and pushes immediately.
//
// The engine knows NOTHING about the auth store: the store injects `SyncHooks` (an authed
// fetch, a signed-in probe, and two status sinks). That keeps the dependency one-way
// (auth → sync) and the engine's decision helpers below pure + node-testable.
//
// Anonymous users NEVER sync: every entry point checks hooks.isSignedIn() first, and the
// store only starts the engine after a user is known.

import { browser } from '$app/environment';
import {
	LIBRARY_KEY,
	NAME_TR_PREFIX,
	PLAYER_KEY,
	SETTINGS_KEY,
	applyEnvelope,
	buildEnvelope,
	cleanPlayerPayload,
	slimLibraryForSync,
	storageKeys,
	validateEnvelope,
	type BackupEnvelope
} from '$lib/backup/backup-logic';
// HISTORY_KEY / SEARCH_HISTORY_KEY are NOT re-exported by backup-logic — both live in
// already-pure modules the node test project imports without globals.
import { HISTORY_KEY } from '$lib/history/history-logic';
import { SEARCH_HISTORY_KEY } from '$lib/search/search-history-logic';
import { GLOSSARY_LEARN_KEY } from '$lib/services/glossary-learn';
// quick-261020-sync: SYNC_DEFAULTS is a pure value module (defaults.ts has no runtime
// imports from any store — only type imports + pure value modules), so the engine can
// read the selection straight from the settings blob without importing the settings
// runes singleton (the node Vitest project can't compile runes).
import { SYNC_DEFAULTS, type SyncItems } from '$lib/config/defaults';
// quick-261023-syncmerge: the pull path unions instead of replacing (see merge-logic.ts).
// quick-261023-syncmerge-review: first-sign-in review gate (checkFirstSync/resolveFirstSync).
import {
	mergeEnvelopes,
	playerStateDiffers,
	previewHasDiff,
	previewMerge,
	type SyncPreview
} from '$lib/sync/merge-logic';
import { ensureFoldReady } from '$lib/services/zh-convert';
/** Re-exported for the auth store's review-modal state (the type lives in merge-logic). */
export type { SyncPreview } from '$lib/sync/merge-logic';

/** localStorage key for the sync bookkeeping: { updatedAt: server ms, hash: last synced }. */
export const SYNC_META_KEY = 'openmusic:sync:v1';

/**
 * Background convergence cadence while the app is open. quick-261020-syncfreq: was 30s —
 * with history dirtying on every played song that meant an upload every 30s during active
 * listening. The tick is hash-gated (clean = zero network), so this is only the *detection*
 * cadence; 5 min is plenty, and visibilitychange→hidden + beforeunload push dirty state
 * promptly when the user leaves.
 */
export const SYNC_INTERVAL_MS = 300_000;

/** What the auth store renders (Settings → Account). The engine is the only writer. */
export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error';

export interface SyncMeta {
	/** Server `updatedAt` (epoch ms) of the envelope we last pushed or pulled. 0 = none yet. */
	updatedAt: number;
	/** quick-261020-incsync: per-key hashes — only changed keys are pushed, never the
	 *  whole envelope. Replaces the old aggregate `hash` (see readSyncMeta migration). */
	hashes: Record<string, string>;
}

/** Injected seams — the auth store supplies these; tests supply fakes. */
export interface SyncHooks {
	/** apiFetch through the api-base seam, credentials + native bearer already applied. */
	request(path: string, init?: RequestInit): Promise<Response>;
	/** Anonymous users never sync — every engine entry point checks this first. */
	isSignedIn(): boolean;
	setStatus(status: SyncStatus): void;
	setLastSyncedAt(at: number | null): void;
	/** quick-261118-xdresume: is this device actively playing right now? OPTIONAL — absent means
	 *  "idle" (the pull applies). The auth store wires it from a probe the app layout registers,
	 *  so neither this engine nor the auth store imports the player store. */
	isPlaying?: () => boolean;
}

/** cyrb53 — a fast non-cryptographic string hash. Change DETECTION only (never a security
 *  boundary): two different local states colliding is a missed push, not a breach. */
function cyrb53(str: string, seed = 0): string {
	let h1 = 0xdeadbeef ^ seed;
	let h2 = 0x41c6ce57 ^ seed;
	for (let i = 0; i < str.length; i++) {
		const ch = str.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/**
 * quick-261020-sync: the sync-item PICKER. The selection lives in the settings blob
 * (settings.syncItems, SYNC_DEFAULTS in $lib/config/defaults) and the engine reads it
 * through the injected `read` closure — it never imports the settings runes singleton
 * (the node Vitest project can't compile runes; see the defaults.ts import note above).
 */

/** PURE: the exact localStorage key list the current selection allows to travel. */
export function selectedWantedKeys(items: SyncItems, allKeys: readonly string[]): string[] {
	const out: string[] = [];
	if (items.settings) out.push(SETTINGS_KEY);
	if (items.library) out.push(LIBRARY_KEY);
	if (items.history) out.push(HISTORY_KEY);
	if (items.searchHistory) out.push(SEARCH_HISTORY_KEY);
	if (items.nameTr) out.push(...allKeys.filter((k) => k.startsWith(NAME_TR_PREFIX)));
	// quick-261118-xdresume: the now-playing state (35-D-02 superseded for player state).
	if (items.player) out.push(PLAYER_KEY);
	if (items.learned) out.push(GLOSSARY_LEARN_KEY);
	return out;
}

/**
 * PURE: read the picker selection from the settings blob through `read`. A missing /
 * corrupt / tampered blob falls back PER-KEY to SYNC_DEFAULTS — never throws.
 */
export function readSyncItems(read: (k: string) => string | null): SyncItems {
	const def = { ...SYNC_DEFAULTS.items };
	let raw: string | null = null;
	try {
		raw = read(SETTINGS_KEY);
	} catch {
		return def;
	}
	if (raw == null) return def;
	try {
		const v = JSON.parse(raw) as { syncItems?: unknown };
		const s = v.syncItems;
		if (s == null || typeof s !== 'object' || Array.isArray(s)) return def;
		const r = s as Record<string, unknown>;
		return {
			settings: typeof r.settings === 'boolean' ? r.settings : def.settings,
			library: typeof r.library === 'boolean' ? r.library : def.library,
			history: typeof r.history === 'boolean' ? r.history : def.history,
			searchHistory: typeof r.searchHistory === 'boolean' ? r.searchHistory : def.searchHistory,
			nameTr: typeof r.nameTr === 'boolean' ? r.nameTr : def.nameTr,
			// quick-261118-xdresume: absent in every pre-resume blob → the default (ON).
			player: typeof r.player === 'boolean' ? r.player : def.player,
			learned: typeof r.learned === 'boolean' ? r.learned : def.learned
		};
	} catch {
		return def;
	}
}

/**
 * PURE: drop every key the selection excludes from an envelope.
 *  - PUSH side: a deselected family simply does not travel. Unchecking STOPS syncing
 *    that family — it deletes nothing, neither the cloud copy nor any device's local
 *    copy (sync-p0-gaps, 2026-12-23; the old delete-the-cloud-copy semantics wiped the
 *    deselecting device's local data on a later pull and could clear another device's
 *    library outright). diffSyncKeys ignores deselected meta keys so no null tombstone
 *    is ever pushed for them; re-checking resumes syncing and the union merge reconciles.
 *  - PULL side: filter the server envelope BEFORE validateEnvelope, so a deselected
 *    family is never applied to the local store; keepDeselectedFamilies then carries
 *    the local copy through the apply-wipe untouched.
 */
export function filterEnvelopeKeys(env: BackupEnvelope, items: SyncItems): BackupEnvelope {
	const allowExact = new Set<string>();
	if (items.settings) allowExact.add(SETTINGS_KEY);
	if (items.library) allowExact.add(LIBRARY_KEY);
	if (items.history) allowExact.add(HISTORY_KEY);
	if (items.searchHistory) allowExact.add(SEARCH_HISTORY_KEY);
	// quick-261118-xdresume: the player family maps to exactly PLAYER_KEY, like the others.
	if (items.player) allowExact.add(PLAYER_KEY);
	if (items.learned) allowExact.add(GLOSSARY_LEARN_KEY);
	const keys: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(env.keys)) {
		if (k.startsWith(NAME_TR_PREFIX)) {
			if (items.nameTr) keys[k] = v;
		} else if (allowExact.has(k)) {
			keys[k] = v;
		}
		// Dropped silently: an unselected family, or a foreign/unknown key the validator
		// would drop anyway.
	}
	return { ...env, keys };
}

/**
 * PURE: hash of exactly the key set the selection allows to sync — the exact keys
 * + the name-tr prefix family present in `allKeys`, each gated by the picker.
 * The SELECTION itself is folded into the hash: a pure toggle changes no payload but
 * MUST still count as dirty, or the push carrying the new selection never fires.
 * `items` defaults to all-on, so the two-arg call shape (and the existing tests) keeps
 * meaning "everything", as before the picker existed.
 */
export function hashSyncedKeys(
	read: (k: string) => string | null,
	allKeys: readonly string[],
	items: SyncItems = { ...SYNC_DEFAULTS.items }
): string {
	let acc = '';
	for (const k of selectedWantedKeys(items, allKeys)) acc += `${k}=${read(k) ?? ''}\n`;
	return cyrb53(`selection=${JSON.stringify(items)}\n${acc}`);
}

/**
 * quick-261020-incsync — per-key change hashes over the FILTERED envelope (what would
 * actually be pushed: slimmed + picker-filtered). A key whose hash differs from the meta
 * is pushed; a key in the meta but absent here (cleared data, deselected family) is
 * pushed as null so the server deletes that row. Clean keys never leave the device.
 */
export function hashEachKey(keys: Record<string, unknown>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(keys)) {
		out[k] = cyrb53(`${k}=${JSON.stringify(v) ?? ''}`);
	}
	return out;
}

/** PURE-ish read of the sync meta; absent / corrupt → null (treated as "never synced"). */
export function readSyncMeta(store: Pick<Storage, 'getItem'>): SyncMeta | null {
	try {
		const raw = store.getItem(SYNC_META_KEY);
		if (!raw) return null;
		const v = JSON.parse(raw) as Partial<SyncMeta> & { hash?: unknown };
		if (typeof v.updatedAt !== 'number') return null;
		if (v.hashes != null && typeof v.hashes === 'object' && !Array.isArray(v.hashes)) {
			return { updatedAt: v.updatedAt, hashes: v.hashes as Record<string, string> };
		}
		// quick-261020-incsync migration: the old aggregate-hash meta carries no per-key
		// state — start with empty hashes so the next tick pushes every key once, then
		// goes incremental.
		if (typeof v.hash === 'string') return { updatedAt: v.updatedAt, hashes: {} };
		return null;
	} catch {
		return null;
	}
}

/** Write the sync meta. Best-effort — a quota failure just re-syncs next tick. */
export function writeSyncMeta(store: Pick<Storage, 'setItem'>, meta: SyncMeta): void {
	try {
		store.setItem(SYNC_META_KEY, JSON.stringify(meta));
	} catch {
		/* quota — the next tick re-detects the drift and retries */
	}
}

function localRead(k: string): string | null {
	try {
		return localStorage.getItem(k);
	} catch {
		return null;
	}
}

/** The live picker selection, read from the settings blob on every pass — a toggle
 *  takes effect on the very next tick without restarting the engine. */
function localItems(): SyncItems {
	return readSyncItems(localRead);
}

/** The filtered envelope's keys + their per-key hashes (what a push would carry). */
function localEnvelopeHashes(): { keys: Record<string, unknown>; hashes: Record<string, string> } {
	const keys = localEnvelope().keys as Record<string, unknown>;
	return { keys, hashes: hashEachKey(keys) };
}

/** Build the full envelope, then filter to the selection — the cloud copy carries ONLY
 *  what the user checked (filterEnvelopeKeys documents the uncheck-drops-it semantics).
 *  quick-261023-syncmerge: the sync payload strips the device-local downloads/unavailable
 *  (they describe this device's files and never sync). */
/** The exact storage key each picker family owns (nameTr is a prefix family, handled apart). */
const FAMILY_KEYS: readonly (readonly [keyof SyncItems, string])[] = [
	['settings', SETTINGS_KEY],
	['library', LIBRARY_KEY],
	['history', HISTORY_KEY],
	['searchHistory', SEARCH_HISTORY_KEY],
	['player', PLAYER_KEY],
	['learned', GLOSSARY_LEARN_KEY]
];

/** PURE: does the picker selection allow this storage key to travel? */
export function isKeySelected(key: string, items: SyncItems): boolean {
	if (key.startsWith(NAME_TR_PREFIX)) return items.nameTr;
	for (const [family, familyKey] of FAMILY_KEYS) if (key === familyKey) return items[family];
	return false;
}

/**
 * sync-p0-gaps (2026-12-23) — PURE: keep EVERY deselected family's local copy through an
 * apply. applyEnvelope's 35-D-08 wipe clears every exact key (and name-tr key) the applied
 * envelope lacks, and a deselected family is filtered out of the remote copy before the
 * merge — so without this, turning a family OFF wiped its local data on the next pull (the
 * player family was exempted in quick-261118-xdresume; the other five were the known bug).
 * A selected family is untouched: a remote copy WITHOUT it stays delete-wins.
 * `read`/`allKeys` are the local store's, so name-tr keys enumerate by prefix.
 */
export function keepDeselectedFamilies(
	env: BackupEnvelope,
	items: SyncItems,
	read: (k: string) => string | null,
	allKeys: readonly string[]
): BackupEnvelope {
	const carried: Record<string, unknown> = {};
	for (const [family, familyKey] of FAMILY_KEYS) {
		if (items[family]) continue;
		const raw = read(familyKey);
		if (raw == null) continue;
		try {
			carried[familyKey] = JSON.parse(raw);
		} catch {
			/* corrupt local blob — nothing worth carrying */
		}
	}
	if (!items.nameTr) {
		for (const k of allKeys) {
			if (!k.startsWith(NAME_TR_PREFIX)) continue;
			const raw = read(k);
			if (raw == null) continue;
			try {
				carried[k] = JSON.parse(raw);
			} catch {
				/* corrupt — skip */
			}
		}
	}
	if (Object.keys(carried).length === 0) return env;
	return { ...env, keys: { ...env.keys, ...carried } };
}

/**
 * quick-261118-xdresume — the player-only predecessor of keepDeselectedFamilies, kept as a
 * thin wrapper (its tests pin the player semantics; the engine calls the general form).
 */
export function keepDeselectedPlayer(
	env: BackupEnvelope,
	items: SyncItems,
	localPlayerRaw: string | null
): BackupEnvelope {
	return keepDeselectedFamilies(env, { ...items, settings: true, library: true, history: true, searchHistory: true, nameTr: true, learned: true }, (k) =>
		k === PLAYER_KEY ? localPlayerRaw : null, []
	);
}

/**
 * quick-261118-xdresume — PURE: the idle-only gate for applying a pull. True (DEFER the whole
 * pull: no apply, no meta anchor, no reload) exactly when the merged player state differs from
 * this device's (ignoring the LWW clock) AND this device is actively playing — applying would
 * reload the page and yank the user out of the song. An undefined probe counts as idle. A later
 * tick (or the next load) applies it once playback stops.
 */
export function shouldDeferPull(
	merged: BackupEnvelope,
	localPlayerRaw: string | null,
	isPlaying: (() => boolean) | undefined
): boolean {
	if (!isPlaying) return false;
	let local: unknown = null;
	if (localPlayerRaw != null) {
		try {
			local = JSON.parse(localPlayerRaw);
		} catch {
			local = null;
		}
	}
	if (!playerStateDiffers(asKeys(merged)[PLAYER_KEY], local)) return false;
	try {
		return isPlaying() === true;
	} catch {
		return false;
	}
}

function asKeys(env: BackupEnvelope): Record<string, unknown> {
	return env.keys != null && typeof env.keys === 'object' ? (env.keys as Record<string, unknown>) : {};
}

function localEnvelope(): BackupEnvelope {
	return filterEnvelopeKeys(
		buildEnvelope(localRead, storageKeys(localStorage), new Date(), { stripDeviceLocal: true }),
		localItems()
	);
}

/** pushNow outcome: 'conflict' = another device wrote after our base (server 409) — the
 *  caller retries through the merge path instead of clobbering that write. */
type PushResult = 'ok' | 'conflict' | 'error';

/**
 * PUSH only the changed keys (quick-261020-incsync); on success the meta's per-key
 * hashes are re-anchored to the server's updatedAt. `changed` maps key → value, or
 * key → null to delete a key the client no longer carries. `baseUpdatedAt` (sync-p0-gaps)
 * is the server updatedAt this push was computed against; the server refuses with 409
 * when its copy has moved past it. Omit it only for a deliberate force-push (the
 * first-sync "Keep this device" choice).
 */
async function pushNow(
	hooks: SyncHooks,
	changed: Record<string, unknown>,
	hashes: Record<string, string>,
	keepalive = false,
	baseUpdatedAt?: number
): Promise<PushResult> {
	hooks.setStatus('syncing');
	try {
		const res = await hooks.request('/api/me/sync', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(baseUpdatedAt === undefined ? { keys: changed } : { keys: changed, baseUpdatedAt }),
			keepalive
		});
		if (res.status === 409) return 'conflict';
		if (!res.ok) {
			hooks.setStatus('error');
			return 'error';
		}
		const body = (await res.json().catch(() => null)) as { updatedAt?: number } | null;
		const meta = readSyncMeta(localStorage) ?? { updatedAt: 0, hashes: {} };
		for (const k of Object.keys(changed)) {
			if (changed[k] === null) delete meta.hashes[k];
			else meta.hashes[k] = hashes[k];
		}
		meta.updatedAt = body?.updatedAt ?? Date.now();
		writeSyncMeta(localStorage, meta);
		hooks.setStatus('synced');
		hooks.setLastSyncedAt(Date.now());
		return 'ok';
	} catch {
		hooks.setStatus('error');
		return 'error';
	}
}

/**
 * Diff the filtered envelope against the meta's per-key hashes. Returns null when
 * nothing changed, else the partial key set to push (null = delete a selected key the
 * client no longer carries). A DESELECTED family's meta key is ignored (sync-p0-gaps):
 * unchecking stops syncing, it never pushes a null tombstone that would delete the
 * cloud copy. `items` defaults to all-on, preserving the pre-picker call shape.
 */
export function diffSyncKeys(
	keys: Record<string, unknown>,
	hashes: Record<string, string>,
	meta: SyncMeta,
	items: SyncItems = { ...SYNC_DEFAULTS.items }
): Record<string, unknown> | null {
	const changed: Record<string, unknown> = {};
	for (const [k, h] of Object.entries(hashes)) {
		if (meta.hashes[k] !== h) changed[k] = keys[k];
	}
	for (const k of Object.keys(meta.hashes)) {
		// Tombstone a vanished SELECTED key (cleared data) and any unknown meta key (a
		// leftover from an older client — cleaning it out of the cloud is correct). Only a
		// known DESELECTED family is spared: unchecking must delete nothing.
		const knownFamily = k.startsWith(NAME_TR_PREFIX) || FAMILY_KEYS.some(([, fk]) => fk === k);
		if (!(k in hashes) && (!knownFamily || isKeySelected(k, items))) changed[k] = null;
	}
	return Object.keys(changed).length > 0 ? changed : null;
}

/**
 * quick-261023-syncmerge-review: the first-sign-in review gate.
 *
 * On first sign-in, when BOTH this device and the cloud hold data AND they differ, the app
 * must NOT auto-merge — the user reviews the itemized diff first and picks Merge / Keep
 * this device / Use cloud data. checkFirstSync returns the preview exactly when ALL hold:
 * signed in, this device never synced (no meta), the cloud holds an envelope, the device
 * holds syncable data, and the two differ. Otherwise null — the engine's normal converge
 * handles it (pure pull when the device is empty, baseline push when the cloud is empty).
 *
 * The fetched remote envelope is stashed in localStorage (SYNC_REVIEW_KEY) alongside, so a
 * reload mid-review neither loses the review nor needs a refetch. resolveFirstSync applies
 * the user's choice; until then the engine stays parked (syncOnce + beforeunload gate on
 * isReviewPending). Nothing here throws — a failure must never block sign-in.
 */

/** Persisted first-sync review state: the remote envelope, stashed at check time. */
export const SYNC_REVIEW_KEY = 'openmusic:sync-review:v1';

interface ReviewStash {
	envelope: BackupEnvelope;
	updatedAt: number;
}

/** In-memory: a first-sync review is awaiting the user's choice — the engine stays parked. */
let reviewPending = false;

/** The engine (and the beforeunload push) must not run while the user hasn't chosen. */
export function isReviewPending(): boolean {
	if (reviewPending) return true;
	try {
		return localStorage.getItem(SYNC_REVIEW_KEY) != null;
	} catch {
		return false;
	}
}

function readReviewStash(): ReviewStash | null {
	try {
		const raw = localStorage.getItem(SYNC_REVIEW_KEY);
		if (!raw) return null;
		const v = JSON.parse(raw) as { envelope?: unknown; updatedAt?: unknown };
		if (v == null || typeof v !== 'object') return null;
		const env = v.envelope as { keys?: unknown } | null;
		if (env == null || typeof env !== 'object' || env.keys == null || typeof env.keys !== 'object')
			return null;
		if (typeof v.updatedAt !== 'number') return null;
		return { envelope: v.envelope as BackupEnvelope, updatedAt: v.updatedAt };
	} catch {
		return null;
	}
}

function writeReviewStash(envelope: BackupEnvelope, updatedAt: number): void {
	try {
		localStorage.setItem(SYNC_REVIEW_KEY, JSON.stringify({ envelope, updatedAt, at: Date.now() }));
	} catch {
		/* quota — the in-memory flag still gates this session */
	}
}

function clearReviewStash(): void {
	reviewPending = false;
	try {
		localStorage.removeItem(SYNC_REVIEW_KEY);
	} catch {
		/* ignore */
	}
}

/** Fetch + picker-filter + validate the cloud envelope. Null when there is nothing (or on any failure). */
async function fetchRemoteEnvelope(
	hooks: SyncHooks
): Promise<{ envelope: BackupEnvelope; updatedAt: number } | null> {
	try {
		const res = await hooks.request('/api/me/sync');
		if (!res.ok) return null;
		const body = (await res.json().catch(() => null)) as {
			envelope: unknown;
			updatedAt: number | null;
		} | null;
		if (!body || body.envelope == null) return null;
		const verdict = validateEnvelope(
			JSON.stringify(filterEnvelopeKeys(body.envelope as BackupEnvelope, localItems()))
		);
		if (!verdict.ok) return null;
		return { envelope: verdict.envelope, updatedAt: body.updatedAt ?? 0 };
	} catch {
		return null;
	}
}

function envelopeKeysEmpty(env: BackupEnvelope): boolean {
	return Object.keys(env.keys ?? {}).length === 0;
}

export async function checkFirstSync(hooks: SyncHooks): Promise<SyncPreview | null> {
	try {
		if (!browser || !hooks.isSignedIn()) return null;
		// This device converged before — the normal engine owns every later decision.
		if (readSyncMeta(localStorage) != null) return null;
		const stashed = readReviewStash();
		let remote: { envelope: BackupEnvelope; updatedAt: number } | null = stashed
			? { envelope: stashed.envelope, updatedAt: stashed.updatedAt }
			: null;
		if (!remote) {
			const fresh = await fetchRemoteEnvelope(hooks);
			if (!fresh) return null;
			remote = fresh;
		}
		const localEnv = localEnvelope();
		// The device holds nothing syncable — a plain pull converges; nothing to review.
		// (Also clears a stale stash, e.g. the user wiped the device mid-review.)
		if (envelopeKeysEmpty(localEnv)) {
			clearReviewStash();
			return null;
		}
		await ensureFoldReady(); // quick-261102-sdm: favourite folds are compared + persisted below
		const preview = previewMerge(localEnv, remote.envelope);
		if (!previewHasDiff(preview)) {
			clearReviewStash();
			return null;
		}
		writeReviewStash(remote.envelope, remote.updatedAt);
		reviewPending = true;
		return preview;
	} catch {
		return null;
	}
}

/**
 * Apply the user's first-sync choice. Returns false when there was nothing pending (the
 * caller then just starts the engine). 'merge' and 'theirs' end in location.reload() —
 * code after those branches never runs; the post-reload boot finds the anchored meta and
 * starts the engine without re-reviewing. Never throws.
 */
export async function resolveFirstSync(
	hooks: SyncHooks,
	choice: 'merge' | 'mine' | 'theirs'
): Promise<boolean> {
	try {
		const stashed = readReviewStash();
		if (!stashed || !hooks.isSignedIn()) {
			clearReviewStash();
			return false;
		}
		const { envelope: remoteEnv, updatedAt: serverAt } = stashed;
		if (choice === 'mine') {
			// Local wins: push the whole local envelope over the cloud copy.
			const { keys, hashes } = localEnvelopeHashes();
			clearReviewStash();
			await pushNow(hooks, keys, hashes);
			return true;
		}
		hooks.setStatus('syncing');
		await ensureFoldReady(); // quick-261102-sdm: the merge folds + persists favourite keys
		// quick-261118-xdresume: the full local player blob rides along (an LWW keep-local never
		// truncates this device's queue); sync-p0-gaps: EVERY deselected family is carried
		// through locally, not just the player.
		const merged = keepDeselectedFamilies(
			choice === 'merge'
				? mergeEnvelopes(localEnvelope(), remoteEnv, localRead(LIBRARY_KEY), localRead(PLAYER_KEY))
				: remoteEnv,
			localItems(),
			localRead,
			storageKeys(localStorage)
		);
		let applied: ReturnType<typeof applyEnvelope>;
		try {
			applied = applyEnvelope(merged, localStorage, sessionStorage);
		} catch {
			hooks.setStatus('error');
			return true;
		}
		clearReviewStash();
		if (applied !== 'ok') {
			hooks.setStatus('error');
			return true;
		}
		// Anchor the meta to the adopted state BEFORE the reload (the pull-path idiom).
		const { hashes } = localEnvelopeHashes();
		// openmusic-academy-tap-to-define: words only this device had were just merged in; leave them
		// un-anchored so the next tick uploads them instead of calling them already synced.
		if (choice === 'merge') delete hashes[GLOSSARY_LEARN_KEY];
		writeSyncMeta(localStorage, { updatedAt: serverAt, hashes });
		hooks.setLastSyncedAt(Date.now());
		hooks.setStatus('synced');
		// 35-D-13: a FULL reload so every store re-runs load() on a cold path.
		location.reload();
		return true;
	} catch {
		clearReviewStash();
		return false;
	}
}

/**
 * One convergence pass (see the header for the decision table). Never throws; failures land
 * on the 'error' status and the next tick (or "Sync now") retries. A 409 conflict (another
 * device wrote between our GET and PUT) retries the whole pass ONCE through the merge path.
 */
export async function syncOnce(hooks: SyncHooks): Promise<void> {
	if (!browser || !hooks.isSignedIn()) return;
	// quick-261023-syncmerge-review: parked until the user resolves the first-sync review.
	if (isReviewPending()) return;
	for (let attempt = 0; attempt < 2; attempt++) {
		const outcome = await syncOncePass(hooks);
		if (outcome !== 'conflict') return;
	}
	hooks.setStatus('error');
}

/** One GET-first convergence attempt. 'conflict' asks syncOnce for one merge retry. */
async function syncOncePass(hooks: SyncHooks): Promise<'done' | 'conflict'> {
	const items = localItems();
	const { keys, hashes } = localEnvelopeHashes();
	const meta = readSyncMeta(localStorage) ?? { updatedAt: 0, hashes: {} };
	// quick-261020-incsync: only the keys that changed since the meta ever push.
	const changed = diffSyncKeys(keys, hashes, meta, items);

	// sync-p0-gaps: GET FIRST, even when local is dirty. The old push-first order let a
	// device that edited offline blind-push its whole library/history blob over a newer
	// cloud copy, silently losing the other device's concurrent edits. Knowing whether
	// the server is ahead decides push vs merge-before-push.
	let body: { envelope: unknown; updatedAt: number | null } | null = null;
	try {
		const res = await hooks.request('/api/me/sync');
		if (!res.ok) {
			hooks.setStatus('error');
			return 'done';
		}
		body = (await res.json().catch(() => null)) as { envelope: unknown; updatedAt: number | null } | null;
	} catch {
		hooks.setStatus('error');
		return 'done';
	}
	if (!body) {
		hooks.setStatus('error');
		return 'done';
	}
	if (body.envelope == null) {
		// Signed in but the server has never seen this account → baseline push of every key,
		// based at 0 so a racing first push from another device conflicts into the merge path
		// instead of being overwritten.
		if (Object.keys(keys).length === 0) {
			hooks.setStatus('synced');
			hooks.setLastSyncedAt(Date.now());
			return 'done';
		}
		const pushed = await pushNow(hooks, keys, hashes, false, 0);
		return pushed === 'conflict' ? 'conflict' : 'done';
	}
	const serverAt = body.updatedAt ?? 0;
	if (serverAt <= meta.updatedAt) {
		// Server is not ahead: a plain incremental push of the local changes, based at the
		// meta so a write landing between our GET and PUT conflicts instead of clobbering.
		if (!changed) {
			hooks.setStatus('synced');
			hooks.setLastSyncedAt(Date.now());
			return 'done';
		}
		const pushed = await pushNow(hooks, changed, hashes, false, meta.updatedAt);
		return pushed === 'conflict' ? 'conflict' : 'done';
	}

	// Another device is ahead. Validate through the ONE validator before any byte of it
	// reaches localStorage (the server validates too — defence in depth, not trust).
	// quick-261020-sync: the server envelope is filtered to the local picker selection
	// FIRST — a deselected family is never applied to the local store.
	const verdict = validateEnvelope(JSON.stringify(filterEnvelopeKeys(body.envelope as BackupEnvelope, items)));
	if (!verdict.ok) {
		hooks.setStatus('error');
		return 'done';
	}
	hooks.setStatus('syncing');
	// quick-261023-syncmerge: MERGE, not replace. Each family present in the remote
	// envelope unions with the local copy (tombstones suppress deletes); a SELECTED family
	// ABSENT from the remote envelope is delete-wins — mergeEnvelopes omits it, so
	// applyEnvelope clears it locally. A DESELECTED family is carried through untouched
	// (keepDeselectedFamilies, sync-p0-gaps). The merge reads the FULL local library blob
	// (localRead, not the slimmed push envelope) so the device-local downloads/unavailable
	// survive the round trip.
	await ensureFoldReady(); // quick-261102-sdm: the merge folds + persists favourite keys
	// quick-261118-xdresume: the player key merges LWW by updatedAt (merge-logic
	// mergePlayerLww) against the FULL local blob.
	const localPlayerRaw = localRead(PLAYER_KEY);
	const merged = keepDeselectedFamilies(
		mergeEnvelopes(localEnvelope(), verdict.envelope, localRead(LIBRARY_KEY), localPlayerRaw),
		items,
		localRead,
		storageKeys(localStorage)
	);
	// quick-261118-xdresume: IDLE-ONLY application. A different now-playing state must never
	// reload the page under a playing user — defer the WHOLE pass (no push, no apply, no meta
	// anchor, no reload; pushing local state now would clobber the remote we just read). The
	// meta stays behind the server, so the next tick (or the next load) re-detects the
	// server-ahead state and applies it once playback has stopped.
	if (shouldDeferPull(merged, localPlayerRaw, hooks.isPlaying)) {
		hooks.setStatus('synced');
		return 'done';
	}
	// sync-p0-gaps: local was dirty TOO — push the merged result back (only the selected
	// keys that differ from the remote copy) before applying it here, so this device's
	// offline edits reach the cloud merged WITH the other device's, never over them.
	let anchoredAt = serverAt;
	if (changed) {
		// The merged envelope is built for LOCAL apply (full library incl. device-local
		// downloads, full player queue) — slim it exactly like buildEnvelope does before
		// anything travels: downloads/unavailable never sync, the player payload is cleaned.
		const mergedKeys = filterEnvelopeKeys(merged, items).keys as Record<string, unknown>;
		if (mergedKeys[LIBRARY_KEY] !== undefined) {
			mergedKeys[LIBRARY_KEY] = slimLibraryForSync(mergedKeys[LIBRARY_KEY], true);
		}
		if (mergedKeys[PLAYER_KEY] !== undefined) {
			const cleaned = cleanPlayerPayload(mergedKeys[PLAYER_KEY]);
			if (cleaned === null) delete mergedKeys[PLAYER_KEY];
			else mergedKeys[PLAYER_KEY] = cleaned;
		}
		const remoteKeys = verdict.envelope.keys as Record<string, unknown>;
		const mergedHashes = hashEachKey(mergedKeys);
		const pushDiff = diffSyncKeys(mergedKeys, mergedHashes, { updatedAt: serverAt, hashes: hashEachKey(remoteKeys) }, items);
		if (pushDiff) {
			const pushed = await pushNow(hooks, pushDiff, mergedHashes, false, serverAt);
			if (pushed === 'conflict') return 'conflict';
			if (pushed === 'error') return 'done'; // local dirty state intact; next tick retries
			anchoredAt = readSyncMeta(localStorage)?.updatedAt ?? serverAt;
		}
	}
	let applied: ReturnType<typeof applyEnvelope>;
	try {
		applied = applyEnvelope(merged, localStorage, sessionStorage);
	} catch {
		hooks.setStatus('error');
		return 'done';
	}
	if (applied !== 'ok') {
		hooks.setStatus('error');
		return 'done';
	}
	// Anchor the meta to the converged state BEFORE the reload, or the post-reload tick
	// would see server > meta and apply the same envelope forever.
	writeSyncMeta(localStorage, { updatedAt: anchoredAt, hashes: localEnvelopeHashes().hashes });
	hooks.setLastSyncedAt(Date.now());
	hooks.setStatus('synced');
	// 35-D-13: a FULL reload so every store re-runs load() on a cold path.
	location.reload();
	return 'done';
}

/**
 * Start the background engine: an immediate pass, then every SYNC_INTERVAL_MS, on
 * visibilitychange (hidden pushes dirty state promptly — mobile beforeunload is
 * unreliable; visible re-checks for a server-ahead pull), on `online` / window focus /
 * pageshow (sync-p0-gaps: reconnecting or returning to the app converges NOW, not at the
 * next 5-minute tick), and a keepalive push on beforeunload when the local state is
 * dirty (so closing the tab cannot strand a change the interval had not reached yet;
 * that last-resort push carries no baseUpdatedAt — the page is going away and cannot
 * merge, and the visibility-hidden tick before it already ran the full merge path).
 * Returns the engine handle; stop() removes every listener and the timer.
 */
export function startSyncEngine(hooks: SyncHooks): { stop: () => void; syncNow: () => Promise<void> } {
	if (!browser) return { stop: () => {}, syncNow: async () => {} };
	let stopped = false;
	let running = false;

	const tick = async (): Promise<void> => {
		if (stopped || running || !hooks.isSignedIn()) return;
		running = true;
		try {
			await syncOnce(hooks);
		} catch {
			hooks.setStatus('error');
		} finally {
			running = false;
		}
	};

	const onVisibility = () => {
		// quick-261020-syncfreq: tick on hidden too — mobile beforeunload often never fires,
		// so backgrounding is the reliable moment to push dirty state promptly.
		void tick();
	};
	// sync-p0-gaps: reconnect / refocus / bfcache-restore converge immediately. tick() is
	// single-flight, so a burst of these events costs one pass.
	const onWake = () => void tick();
	const onBeforeUnload = () => {
		// Fire-and-forget by necessity (the page is going away): push only when dirty, and
		// with keepalive so the request outlives the unload.
		if (!hooks.isSignedIn()) return;
		// quick-261023-syncmerge-review: never push while the first-sync review is pending —
		// that push would clobber the cloud copy before the user has chosen.
		if (isReviewPending()) return;
		const meta = readSyncMeta(localStorage) ?? { updatedAt: 0, hashes: {} };
		const { keys, hashes } = localEnvelopeHashes();
		const changed = diffSyncKeys(keys, hashes, meta, localItems());
		if (!changed) return;
		void pushNow(hooks, changed, hashes, true);
	};

	document.addEventListener('visibilitychange', onVisibility);
	window.addEventListener('beforeunload', onBeforeUnload);
	window.addEventListener('online', onWake);
	window.addEventListener('focus', onWake);
	window.addEventListener('pageshow', onWake);
	const timer = setInterval(() => void tick(), SYNC_INTERVAL_MS);
	void tick();

	return {
		stop: () => {
			stopped = true;
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('beforeunload', onBeforeUnload);
			window.removeEventListener('online', onWake);
			window.removeEventListener('focus', onWake);
			window.removeEventListener('pageshow', onWake);
		},
		syncNow: tick
	};
}
