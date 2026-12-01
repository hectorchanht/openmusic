// isrc — ISRC everywhere: harvest, link, and Dawn's own code (Hector 2026-11-21 02:34 CST:
// "OpenMusic has to know about all the ISRC codes").
//
// ISRC (International Standard Recording Code) is the industry identity of ONE RECORDING. It is
// the strongest entity-resolution signal OpenMusic has, so it joins the ManyToCanon TrackRecord
// (services/track-record.ts) as provenance'd EVIDENCE — never a parallel identity store.
//
// Locked rules (do not re-grill):
//  1. HARVEST with provenance — every claim records which provider supplied it and when.
//  2. CONFLICTS ARE RECONCILIATION EVENTS — two providers disagreeing about the SAME subject is
//     stored as a conflict; the first claim is never overwritten (no last-write-wins).
//  3. LINK — same ISRC = same recording (variants link under it); different ISRCs on different
//     variants of one song = sibling recordings, which stay separate variant CHOICES.
//  4. SURVIVORSHIP — an ISRC is evidence for "official"; precedence stays pin > official > auto.
//  5. DAWN'S OWN CODE — no ISRC anywhere is a normal state: the canonical songKey is the identity,
//     and a user pin canonises the reference variant.
//  6. NEVER FABRICATED — the ONLY way a value enters is normalizeIsrc() over a provider field.
//     Normalisation strips separators/case (a provider's "FR 9W1 19 1551 5" is "FR9W11915515");
//     it never guesses, pads, derives or scrapes. Anything not ISRC-shaped is dropped as absence.
//
// Pure `.ts`: node-testable, never throws, never mutates its inputs.

/** CC-XXX-YY-NNNNN: country (2 letters), registrant (3 alnum), year (2 digits), designation (5). */
const ISRC_SHAPE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;

/** Separators providers are known to print inside an ISRC (spaces, hyphens, dots). */
const SEPARATORS = /[\s\-.]/g;

/**
 * Normalise ONE provider-supplied ISRC field to its canonical 12-char form, or null when the
 * value is absent or not ISRC-shaped. This is the single entry point for ISRC values — a value
 * that does not pass here is absence, never a guess.
 */
export function normalizeIsrc(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const v = raw.replace(SEPARATORS, '').toUpperCase();
	return ISRC_SHAPE.test(v) ? v : null;
}

/** Normalise a provider field that may be one ISRC or a list (MusicBrainz `isrcs`). Deduped. */
export function normalizeIsrcList(raw: unknown): string[] {
	const items = Array.isArray(raw) ? raw : [raw];
	const out: string[] = [];
	for (const it of items) {
		const v = normalizeIsrc(it);
		if (v && !out.includes(v)) out.push(v);
	}
	return out;
}

/** The record-level subject: a claim about the song as a whole, not one provider instance. */
export const RECORD_SUBJECT = '*';

/**
 * One provider's ISRC claim. `isrcs` lists the codes the provider says denote ONE recording
 * (MusicBrainz can list several for a single recording — they are aliases, not a conflict).
 * `subject` is the instance uid the claim is about, or RECORD_SUBJECT for a record-level claim
 * (an enrichment provider matched on artist+title).
 */
export interface IsrcClaim {
	isrcs: string[];
	provider: string;
	subject: string;
	at: number;
}

/** A stored disagreement for the reconciliation layer — never resolved automatically. */
export interface IsrcConflict {
	subject: string;
	/** The accepted claim's codes (what the subject keeps). */
	kept: string[];
	keptProvider: string;
	/** The disagreeing claim's codes (stored, not applied). */
	incoming: string[];
	incomingProvider: string;
	at: number;
}

export interface IsrcState {
	claims: IsrcClaim[];
	conflicts: IsrcConflict[];
}

export function emptyIsrcState(): IsrcState {
	return { claims: [], conflicts: [] };
}

/** Tolerate records persisted before the field existed (or a malformed blob). */
export function isrcStateOf(raw: unknown): IsrcState {
	const s = raw as Partial<IsrcState> | null | undefined;
	return {
		claims: Array.isArray(s?.claims) ? s.claims : [],
		conflicts: Array.isArray(s?.conflicts) ? s.conflicts : []
	};
}

function overlaps(a: string[], b: string[]): boolean {
	return a.some((x) => b.includes(x));
}

/**
 * Apply one provider claim (PURE — returns a new state, or the same state object when nothing
 * changed). Rules:
 *  - codes are re-normalised here, so an un-normalised value can never slip in;
 *  - an empty claim (no valid code) is absence → no change;
 *  - first claim on a subject → accepted;
 *  - a claim sharing a code with the subject's accepted claims → accepted (same recording; any
 *    new codes it carries are aliases MusicBrainz-style), unless it adds nothing new;
 *  - a claim DISJOINT from the subject's accepted claims → a conflict event is stored and the
 *    claim is NOT applied (rule 2: honest conflict beats a wrong merge). A repeat of the same
 *    disagreement is not stored twice.
 */
export function applyIsrcClaim(
	state: IsrcState,
	claim: { isrcs: unknown; provider: string; subject?: string | null; at?: number }
): IsrcState {
	const isrcs = normalizeIsrcList(claim.isrcs);
	if (!isrcs.length) return state;
	const subject = claim.subject || RECORD_SUBJECT;
	const provider = claim.provider || 'unknown';
	const at = claim.at ?? Date.now();
	const onSubject = state.claims.filter((c) => c.subject === subject);
	if (!onSubject.length) {
		return { ...state, claims: [...state.claims, { isrcs, provider, subject, at }] };
	}
	const accepted = onSubject.flatMap((c) => c.isrcs);
	if (overlaps(accepted, isrcs)) {
		const fresh = isrcs.some((x) => !accepted.includes(x));
		const sameProvider = onSubject.some((c) => c.provider === provider);
		if (!fresh && sameProvider) return state;
		return { ...state, claims: [...state.claims, { isrcs, provider, subject, at }] };
	}
	const dup = state.conflicts.some(
		(c) =>
			c.subject === subject &&
			c.incomingProvider === provider &&
			c.incoming.length === isrcs.length &&
			c.incoming.every((x) => isrcs.includes(x))
	);
	if (dup) return state;
	const first = onSubject[0];
	return {
		...state,
		conflicts: [
			...state.conflicts,
			{
				subject,
				kept: [...first.isrcs],
				keptProvider: first.provider,
				incoming: isrcs,
				incomingProvider: provider,
				at
			}
		]
	};
}

/** The accepted codes for one subject (an instance uid, or RECORD_SUBJECT), first-seen order. */
export function isrcsOfSubject(state: IsrcState, subject: string): string[] {
	const out: string[] = [];
	for (const c of state.claims) {
		if (c.subject !== subject) continue;
		for (const x of c.isrcs) if (!out.includes(x)) out.push(x);
	}
	return out;
}

/** Every accepted code the record knows (record-level first, then per-instance). */
export function allIsrcs(state: IsrcState): string[] {
	const out = isrcsOfSubject(state, RECORD_SUBJECT);
	for (const c of state.claims) for (const x of c.isrcs) if (!out.includes(x)) out.push(x);
	return out;
}

/** The record's primary ISRC: the first accepted record-level code, else the first instance code. */
export function primaryIsrc(state: IsrcState): string | null {
	return allIsrcs(state)[0] ?? null;
}

/**
 * LINK (rule 3): group instance uids by the recording their ISRC names. Uids whose accepted
 * codes overlap land in one group (same recording); disjoint codes are separate groups (sibling
 * recordings of the same work — distinct variant choices, never merged). Uids with no ISRC are
 * not listed. Returns groups in first-seen order, each `{ isrcs, uids }`.
 */
export function linkRecordings(state: IsrcState, uids: string[]): { isrcs: string[]; uids: string[] }[] {
	const groups: { isrcs: string[]; uids: string[] }[] = [];
	for (const uid of uids) {
		const codes = isrcsOfSubject(state, uid);
		if (!codes.length) continue;
		const hit = groups.find((g) => overlaps(g.isrcs, codes));
		if (hit) {
			if (!hit.uids.includes(uid)) hit.uids.push(uid);
			for (const x of codes) if (!hit.isrcs.includes(x)) hit.isrcs.push(x);
		} else {
			groups.push({ isrcs: [...codes], uids: [uid] });
		}
	}
	return groups;
}
