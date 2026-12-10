// boost-client — the PURE client half of the fan boost (openmusic-boost-chart): the response →
// outcome mapping, the outcome → copy key table, and the device-token storage key. Node-testable;
// the reactive wrapper is stores/boost.svelte.ts.
import type { TranslationKey } from '$lib/i18n';

/** localStorage key of the server-issued boost device token (house namespace). */
export const BOOST_DEVICE_KEY = 'openmusic:boost-device:v1';
export const DEVICE_RE = /^[0-9a-f]{64}$/;

export type BoostOutcome = 'boosted' | 'already' | 'signin' | 'device-limit' | 'slow-down' | 'error';

export interface BoostSnapshot {
	boosts: number;
	total: number;
	mine: boolean;
}

/** Map an /api/boost POST answer (status + parsed JSON, or null) to one outcome. */
export function boostOutcomeOf(status: number, j: unknown): BoostOutcome {
	const b = (j ?? {}) as { ok?: unknown; status?: unknown; err?: unknown };
	if (b.ok === true && (b.status === 'boosted' || b.status === 'already')) return b.status;
	if (status === 401 || b.err === 'signin') return 'signin';
	if (b.err === 'device-limit') return 'device-limit';
	if (status === 429 || b.err === 'slow-down') return 'slow-down';
	return 'error';
}

/** A server snapshot, or null when the answer does not carry one. */
export function snapshotOf(j: unknown): BoostSnapshot | null {
	const b = (j ?? {}) as Record<string, unknown>;
	if (b.ok !== true || typeof b.boosts !== 'number' || typeof b.total !== 'number') return null;
	return { boosts: b.boosts, total: b.total, mine: b.mine === true };
}

/** The toast copy for each outcome. */
export const OUTCOME_KEY: Record<BoostOutcome, TranslationKey> = {
	boosted: 'boost.done',
	already: 'boost.already',
	signin: 'boost.signIn',
	'device-limit': 'boost.deviceLimit',
	'slow-down': 'boost.slowDown',
	error: 'boost.error'
};

/** Rank movement between two chart polls: +n up, -n down, 'new' when absent before. */
export function movement(prevRank: number | undefined, rank: number): number | 'new' {
	return prevRank === undefined ? 'new' : prevRank - rank;
}
