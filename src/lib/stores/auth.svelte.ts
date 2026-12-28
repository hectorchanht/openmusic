// Account session (Svelte 5 runes singleton) — magic-link sign-in + sync status
// (quick-261020-acct). Standalone like `online`: imports no other store, and the sync
// engine ($lib/services/sync.ts) is driven through injected hooks so the dependency stays
// one-way and settings remains a LEAF.
//
// Credential channels (see $lib/auth/auth-core.ts for the server side):
//   - WEB: the httpOnly `openmusic_session` cookie. Every request here carries
//     credentials:'include' semantics and this store NEVER sees — let alone stores — the
//     token. The verify() response body also contains the token (the native seam); on web
//     it is deliberately ignored.
//   - NATIVE (Capacitor WebView): cookies for the deployed origin are unreliable, so the
//     bearer token from verify() is persisted under `openmusic:auth-token:v1` and sent as
//     `Authorization: Bearer <token>` on every authed request. The WebView's JS context is
//     the app's own code only, which is what makes localStorage an acceptable home here.
//
// This store NEVER localizes: methods return closed-union status strings and the Settings →
// Account page maps them to i18n keys (the store→UI one-way rule).
import { browser } from '$app/environment';
import { Capacitor } from '@capacitor/core';
import { apiFetch, type ApiFetchInit } from '$lib/services/api-base';
import { TOKEN_RE, diagLine, isValidEmail, type AccountUser } from '$lib/auth/auth-core';
// quick-261119-tipbind: config-level supporter helpers (NOT another store —
// $lib/config/sponsored is a leaf config module, so the imports-no-other-store
// rule above still holds). Used to heal this device's local supporter flag
// from the server-side account claim the session route returns.
import {
	SUPPORTER_KEY,
	TIP_LICENSE_KEY,
	getSupporterTier,
	setSupporterTier,
	type SupporterTier
} from '$lib/config/sponsored';
// quick-261023-syncmerge-review: first-sign-in review gate before the engine starts.
import {
	checkFirstSync,
	isReviewPending,
	resolveFirstSync,
	startSyncEngine,
	type SyncHooks,
	type SyncPreview,
	type SyncStatus
} from '$lib/services/sync';

/** localStorage key for the NATIVE bearer token. Web never writes it (cookie only). */
const TOKEN_KEY = 'openmusic:auth-token:v1';
/** Set while a sign-out has not reached the server yet. */
const SIGN_OUT_KEY = 'openmusic:sign-out-pending:v1';

/** requestLink outcomes — the Account page maps each to an `account.*` i18n key.
 *  quick-261020-sync: 'network' is its own member now (the 2026-10-20 APK report showed a
 *  generic "Something went wrong" while the server HAD created the token and Resend HAD
 *  sent the mail — every failure class gets its own message from here on). */
export type RequestLinkResult = 'ok' | 'invalid-email' | 'invalid-scheme' | 'rate-limited' | 'not-configured' | 'send-failed' | 'network' | 'error';

/**
 * quick-261020-code — verifyCode outcomes. The store stays i18n-free; the Account page
 * maps each to an `account.*` key (same pattern as requestLinkErrorKey).
 */
export type VerifyCodeResult =
	| 'ok'
	| 'invalid' // malformed email/code shape — client-side, never sent
	| 'invalid-code' // wrong / expired / unknown — one refusal, no oracle
	| 'too-many-attempts' // 5 wrong guesses on this code
	| 'rate-limited'
	| 'network';

/**
 * What the /auth/magic page needs after the redeem POST: whether it worked, the scheme
 * the token was minted with (null for a plain web request), and — when the scheme is
 * present — the session bearer token the deep-link handoff carries to the app.
 * quick-261020-deeplink.
 */
export interface VerifyResult {
	ok: boolean;
	/** The scheme the magic token was minted with, or null. */
	scheme: string | null;
	/** The 30-day session bearer token, or null when !ok. */
	token: string | null;
}

/**
 * quick-261119-tipbind — the account's server-side supporter claim, as the
 * session route reports it: the tier the verified tip landed on and when it
 * was first verified (`since` = the claim's verified_at). Null = the account
 * holds no claim (or the claim store was unavailable).
 */
export interface SupporterClaim {
	tier: SupporterTier;
	since: string;
}

/** Parse an untrusted session-response `supporter` field. Pure + exported for tests. */
export function parseSupporterClaim(v: unknown): SupporterClaim | null {
	if (!v || typeof v !== 'object') return null;
	const tier = (v as { tier?: unknown }).tier;
	if (tier !== 'bronze' && tier !== 'silver' && tier !== 'gold') return null;
	const since = (v as { since?: unknown }).since;
	return { tier, since: typeof since === 'string' ? since : '' };
}

class Auth {
	/** The signed-in user, or null. Read one-way by the UI. */
	user = $state<AccountUser | null>(null);
	/** False until the boot session probe settles — the Account page waits for this so a
	 *  signed-in user never flashes the sign-in form. */
	ready = $state<boolean>(false);
	/** Sync engine status, written ONLY by the engine via the injected hooks. */
	syncStatus = $state<SyncStatus>('idle');
	/** Epoch ms of the last successful sync pass, or null. */
	lastSyncedAt = $state<number | null>(null);
	/**
	 * quick-261020-realerr — raw diagnostic from the last requestLink network failure
	 * (per-attempt name/message/elapsed + the differential probe). The Account page shows
	 * it under the friendly error; Hector asked for the real error, not a paraphrase.
	 */
	lastLinkDiag = $state<string | null>(null);

	/**
	 * quick-261023-syncmerge-review: the first-sync review preview. Non-null while the
	 * review modal is open — the SyncReviewModal (mounted once in the root layout) reads
	 * this one-way and the three choice buttons resolve through resolveFirstSyncChoice.
	 */
	firstSyncPreview = $state<SyncPreview | null>(null);

	/**
	 * quick-261119-tipbind: the account's server-side supporter claim (from the
	 * session route), or null. Read one-way by the UI / layout wiring; the local
	 * healing it drives (see settleSupporter) is what every isSupporter() gate
	 * actually reads.
	 */
	supporter = $state<SupporterClaim | null>(null);

	// PLAIN fields (house rule: state the UI never reads reactively stays non-$state).
	/** Native bearer token; null on web, where the cookie is the credential. */
	private bearer: string | null = null;
	private loaded = false;
	private engine: { stop: () => void; syncNow: () => Promise<void> } | null = null;
	/** quick-261118-xdresume: "is this device actively playing?" — REGISTERED by the app layout
	 *  (which already imports both stores) rather than imported here, so this store keeps its
	 *  imports-no-other-store rule and the dependency graph stays acyclic. Plain field: the
	 *  engine reads it imperatively, the UI never does. Null = idle (the sync pull applies). */
	private playbackProbe: (() => boolean) | null = null;
	/** quick-261119-tipbind: the claim-on-login migration fires AT MOST ONCE per
	 *  page load (set only when the POST is actually sent — a sign-in with no
	 *  local key to migrate does not burn the one shot for a later sign-in). */
	private supporterClaimAttempted = false;

	/** quick-261118-xdresume: register the playback probe the sync engine's idle-only player
	 *  application reads (SyncHooks.isPlaying). Called once from the app layout. */
	setPlaybackProbe(probe: (() => boolean) | null): void {
		this.playbackProbe = probe;
	}

	/**
	 * quick-261119-tipbind — settle the supporter state from the server's word.
	 * A present claim HEALS this device: every feature gate reads isSupporter()
	 * from localStorage at call time, so writing SUPPORTER_KEY + the tier here
	 * makes this device a supporter with zero user action — the user never
	 * re-enters (or even remembers) their tip key. An absent claim while signed
	 * in kicks off the claim-on-login migration instead (below).
	 */
	private settleSupporter(claim: SupporterClaim | null): void {
		this.supporter = claim;
		if (!browser || !this.user) return;
		if (claim) {
			try {
				localStorage.setItem(SUPPORTER_KEY, '1');
				setSupporterTier(claim.tier);
			} catch {
				/* storage unavailable — the $state above still reports the claim */
			}
			return;
		}
		void this.claimLocalSupporterOnce();
	}

	/**
	 * quick-261119-tipbind — claim-on-login migration: a user who verified
	 * BEFORE this feature existed (or while signed out) has the flag + key only
	 * in this device's localStorage. Re-verify that stored key ONCE through the
	 * authed fetch (the session cookie/bearer rides along, so the server can
	 * bind the claim to this account); NO public_wall field is sent, so the
	 * supporters wall is untouched. Fire-and-forget and silent on failure — the
	 * local flag already makes this device a supporter either way; a later boot
	 * (a new page load) may retry.
	 */
	private async claimLocalSupporterOnce(): Promise<void> {
		if (this.supporterClaimAttempted || !browser || !this.user || this.supporter) return;
		let key = '';
		try {
			if (localStorage.getItem(SUPPORTER_KEY) !== '1') return;
			key = (localStorage.getItem(TIP_LICENSE_KEY) ?? '').trim();
		} catch {
			return;
		}
		if (!key) return;
		this.supporterClaimAttempted = true;
		try {
			const res = await this.authedFetch('/api/sponsored/verify', {
				method: 'POST',
				body: JSON.stringify({ license_key: key })
			});
			const data = (await res.json().catch(() => null)) as { ok?: boolean; account?: boolean } | null;
			if (data?.ok && data.account) {
				// The server now holds the claim; mirror it locally from the tier
				// this device already recorded (the exact `since` arrives with the
				// next session probe — the local now is the honest stand-in).
				this.supporter = { tier: getSupporterTier(), since: new Date().toISOString() };
			}
		} catch {
			/* silent — migration is a bonus, never a sign-in failure */
		}
	}

	/**
	 * quick-261119-tipbind — for the post-login paths whose own response carries
	 * no supporter field (verify / Google / code / native-token adoption):
	 * re-probe the session route and settle from its answer. Fire-and-forget.
	 */
	private async fetchAndSettleSupporter(): Promise<void> {
		try {
			const res = await this.authedFetch('/api/auth/session', { priorityLane: true });
			const body = (await res.json().catch(() => null)) as {
				user: AccountUser | null;
				supporter?: unknown;
			} | null;
			if (!this.user) return; // signed out again while the probe was in flight
			if (body?.user && body.user.id !== this.user.id) return; // a different account won the race
			this.settleSupporter(parseSupporterClaim(body?.supporter));
		} catch {
			/* silent — the next boot probe settles it */
		}
	}

	/**
	 * One authed fetch through the api-base seam: credentials:'include' for the web cookie,
	 * the bearer header on native, JSON content-type whenever a body is present.
	 * Pass `priorityLane: true` for the auth-critical calls (session probe, magic-link, verify,
	 * logout) — quick-261020-authprio: they must never be fast-rejected or starved by the
	 * governor's circuit breaker / FIFO queue.
	 */
	authedFetch(path: string, init: ApiFetchInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		if (init.body != null && !headers.has('content-type')) {
			headers.set('content-type', 'application/json');
		}
		if (Capacitor.isNativePlatform() && this.bearer) {
			headers.set('authorization', `Bearer ${this.bearer}`);
		}
		return apiFetch(path, { noCache: 'per-user session data', ...init, credentials: 'include', headers });
	}

	/** Boot probe: GET /api/auth/session, then start the sync engine when signed in.
	 *  Fire-and-forget from the app layout; idempotent. */
	async load(): Promise<void> {
		if (this.loaded || !browser) return;
		this.loaded = true;
		try {
			if (Capacitor.isNativePlatform()) {
				try {
					const raw = localStorage.getItem(TOKEN_KEY);
					const parsed = raw ? (JSON.parse(raw) as { token?: unknown }) : null;
					this.bearer = typeof parsed?.token === 'string' ? parsed.token : null;
				} catch {
					this.bearer = null;
				}
			}
			await this.finishSignOut(); // the page closed before a sign-out reached the server
			if (this.signOutMarked()) throw new Error('sign-out not confirmed yet');
			const res = await this.authedFetch('/api/auth/session', { priorityLane: true });
			const body = (await res.json().catch(() => null)) as {
				user: AccountUser | null;
				supporter?: unknown;
			} | null;
			this.user = body?.user ?? null;
			// quick-261119-tipbind: heal / migrate supporter status from the
			// account's server-side claim (signed-out ⇒ nothing to settle).
			if (this.user) this.settleSupporter(parseSupporterClaim(body?.supporter));
			// A native token the server no longer knows is dead weight — drop it so the next
			// sign-in starts clean instead of sending a stale bearer forever.
			if (!this.user && this.bearer) {
				this.bearer = null;
				try {
					localStorage.removeItem(TOKEN_KEY);
				} catch {
					/* ignore */
				}
			}
		} catch {
			this.user = null;
		}
		this.ready = true;
		// quick-261023-syncmerge-review: the review gate runs before the engine.
		if (this.user) void this.beginSync();
	}

	/** Sign-in step 1: ask the server to email a magic link. Returns a status union the
	 *  page localizes; never throws.
	 *
	 *  quick-261020-sync — honest errors, one retry: a NETWORK failure (fetch threw,
	 *  timeout, DNS) retries ONCE (2 attempts total) before reporting 'network', so a
	 *  flaky first attempt doesn't burn the flow. A 4xx/5xx from the server NEVER retries —
	 *  the server already decided, and a blind retry could re-send the mail the first
	 *  attempt already queued (the production case this fixes: the token existed and the
	 *  mail was sent, but the client showed "Something went wrong"). */
	/**
	 * quick-261020-deeplink — `opts.scheme` is the NATIVE handoff only: the APK passes
	 * NATIVE_APP_SCHEME ('openmusic://') so the /auth/magic page offers the "Open in
	 * OpenMusic" button after the system browser burns the token. The server re-validates
	 * it against the strict allowlist (exact match), so a stale client can only ever get
	 * an 'invalid-scheme' refusal, never a crafted URL.
	 */
	async requestLink(email: string, opts?: { scheme?: string }): Promise<RequestLinkResult> {
		if (!browser) return 'error';
		const clean = email.trim().toLowerCase();
		if (!isValidEmail(clean)) return 'invalid-email';
		this.lastLinkDiag = null;
		const diagParts: string[] = [];
		for (let attempt = 0; attempt < 2; attempt++) {
			const t0 = Date.now();
			try {
				// AbortSignal.timeout is the native timeout — never hand-rolled (the fetch
				// helpers carry the same convention). A hung edge call strands the form
				// forever otherwise; a timeout reports as a NETWORK failure like any other.
				const res = await this.authedFetch('/api/auth/magic-link', {
					method: 'POST',
					body: JSON.stringify({ email: clean, ...(opts?.scheme ? { scheme: opts.scheme } : {}) }),
					signal: AbortSignal.timeout(15_000),
					priorityLane: true // quick-261020-authprio: never queued / fast-rejected
				});
				if (res.ok) return 'ok';
				const err = ((await res.json().catch(() => null)) as { err?: string } | null)?.err;
				if (err === 'rate-limited') return 'rate-limited';
				if (err === 'invalid-email') return 'invalid-email';
				if (err === 'invalid-scheme') return 'invalid-scheme';
				if (err === 'not-configured') return 'not-configured';
				if (err === 'send-failed') return 'send-failed';
				return 'error';
			} catch (e) {
				// quick-261020-realerr (Hector: "why don't you show the real error message?") —
				// capture the RAW failure per attempt (see diagLine in auth-core).
				diagParts.push(diagLine(e, attempt, Date.now() - t0));
				if (attempt === 0) continue; // retry once, on network failure only
				this.lastLinkDiag = diagParts.join(' | ') + (await this.probeDiag());
				return 'network';
			}
		}
		return 'network'; // unreachable — every loop path returns above
	}

	/**
	 * quick-261020-realerr — differential probe after a failed requestLink: can the phone
	 * reach the API AT ALL? A priority GET /api/auth/session (no preflight, trivial D1
	 * read) answers it. Probe reachable + POST failed → the POST itself is the problem
	 * (preflight / timeout); probe failed too → the phone↔server path is down.
	 */
	private async probeDiag(): Promise<string> {
		const t0 = Date.now();
		try {
			const res = await this.authedFetch('/api/auth/session', {
				priorityLane: true,
				signal: AbortSignal.timeout(8_000)
			});
			return ` || probe: HTTP ${res.status} @${Date.now() - t0}ms`;
		} catch (e) {
			const name = e instanceof Error ? e.name : 'Unknown';
			const msg = e instanceof Error ? e.message : String(e);
			return ` || probe: ${name}: ${msg || '(no message)'} @${Date.now() - t0}ms`;
		}
	}

	/** Sign-in step 2 (called by the /auth/magic page): redeem the token from the email
	 *  link. On success the user is set and the sync engine starts (its first pass pulls
	 *  the account's envelope, so a fresh device converges on its own data).
	 *
	 *  quick-261020-deeplink: now returns the full VerifyResult — the page needs the
	 *  scheme + bearer to build the deep-link handoff button for scheme-tagged tokens. */
	async verify(token: string): Promise<VerifyResult> {
		const failed: VerifyResult = { ok: false, scheme: null, token: null };
		if (!browser) return failed;
		try {
			await this.finishSignOut();
			const res = await this.authedFetch('/api/auth/verify', {
				method: 'POST',
				body: JSON.stringify({ token }),
				priorityLane: true // quick-261020-authprio
			});
			if (!res.ok) return failed;
			const body = (await res.json().catch(() => null)) as {
				user: AccountUser;
				token: string;
				scheme?: string | null;
			} | null;
			if (!body?.user) return failed;
			const scheme = typeof body.scheme === 'string' ? body.scheme : null;
			const bearer = typeof body.token === 'string' ? body.token : null;
			this.establishSession(body.user, bearer);
			return { ok: true, scheme, token: bearer };
		} catch {
			return failed;
		}
	}

	/**
	 * The post-login path verify() and signInWithGoogle() share: set the user, persist the
	 * native bearer (web ignores it — the httpOnly cookie is already set and JS must not
	 * hold the token), and run the first-sync review gate before the sync engine starts.
	 */
	private establishSession(user: AccountUser, bearer: string | null): void {
		this.markSignOut(false); // the new session replaced whatever that mark was about
		this.user = user;
		this.ready = true;
		// Native ONLY: persist the bearer (see header). On web the token in this body is
		// ignored on purpose — the httpOnly cookie is already set and JS must not hold it.
		if (Capacitor.isNativePlatform() && bearer) {
			this.bearer = bearer;
			try {
				localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: bearer }));
			} catch {
				/* quota — the in-memory bearer still covers this session */
			}
		}
		// quick-261119-tipbind: the login responses carry no supporter field, so
		// settle supporter status from a fresh session probe (heal or migrate).
		void this.fetchAndSettleSupporter();
		// quick-261023-syncmerge-review: the review gate runs before the engine.
		void this.beginSync();
	}

	/**
	 * quick-261020-google — Google sign-in: exchange a Google ID token for the app's own
	 * session. The token comes from the web's Google Identity Services button or the APK's
	 * Play-Services sign-in (NO Firebase either way); the server verifies the JWT and
	 * upserts by email, so a same-email Google + magic-link sign-in is ONE user. Session
	 * establishment is byte-identical to verify() — the only difference is the credential
	 * presented. Returns VerifyResult (scheme is always null here; token is the native
	 * bearer seam). Never throws.
	 */
	async signInWithGoogle(idToken: string): Promise<VerifyResult> {
		const failed: VerifyResult = { ok: false, scheme: null, token: null };
		if (!browser || !idToken) return failed;
		try {
			await this.finishSignOut();
			const res = await this.authedFetch('/api/auth/google', {
				method: 'POST',
				body: JSON.stringify({ idToken }),
				priorityLane: true // quick-261020-authprio: auth-critical, never queued / fast-rejected
			});
			if (!res.ok) return failed;
			const body = (await res.json().catch(() => null)) as {
				user: AccountUser;
				token: string;
				scheme?: string | null;
			} | null;
			if (!body?.user) return failed;
			const bearer = typeof body.token === 'string' ? body.token : null;
			this.establishSession(body.user, bearer);
			return { ok: true, scheme: null, token: bearer };
		} catch {
			return failed;
		}
	}

	/**
	 * quick-261020-code — verify the 6-digit code from the sign-in email (the native-APK
	 * path: typed into the app, no browser). Same post-login path as verify() and
	 * signInWithGoogle() — the only difference is the credential presented. Never throws.
	 */
	async verifyCode(email: string, code: string): Promise<VerifyCodeResult> {
		if (!browser) return 'network';
		const cleanEmail = email.trim().toLowerCase();
		if (!isValidEmail(cleanEmail) || !/^[0-9]{6}$/.test(code.trim())) return 'invalid';
		try {
			await this.finishSignOut();
			const res = await this.authedFetch('/api/auth/verify-code', {
				method: 'POST',
				body: JSON.stringify({ email: cleanEmail, code: code.trim() }),
				priorityLane: true // quick-261020-authprio: auth-critical, never queued / fast-rejected
			});
			if (res.status === 429) return 'rate-limited';
			if (!res.ok) {
				const err = (await res.json().catch(() => null)) as { err?: string } | null;
				return err?.err === 'too-many-attempts' ? 'too-many-attempts' : 'invalid-code';
			}
			const body = (await res.json().catch(() => null)) as {
				user: AccountUser;
				token: string | null;
			} | null;
			if (!body?.user) return 'invalid-code';
			const bearer = typeof body.token === 'string' ? body.token : null;
			this.establishSession(body.user, bearer);
			return 'ok';
		} catch {
			return 'network';
		}
	}

	/**
	 * quick-261020-deeplink — adopt the session bearer that crossed on the deep link
	 * (`openmusic://auth/callback?token=…`), after the system browser burned the magic
	 * token. Called from the root layout's appUrlOpen / getLaunchUrl handler — the ONLY
	 * path a credential may enter the app outside /auth/magic.
	 *
	 * The intent payload is attacker-reachable (T-38-02 twin), so the 64-hex screen is the
	 * gate here too; a session the server no longer knows just leaves user null and the
	 * stored bearer is dropped like the boot probe's stale-token path. Idempotent — a
	 * duplicate delivery re-probes, it never re-burns anything (the bearer is multi-use).
	 * Never throws.
	 */
	async adoptNativeToken(token: string): Promise<boolean> {
		if (!browser || !Capacitor.isNativePlatform()) return false;
		if (!TOKEN_RE.test(token)) return false;
		await this.finishSignOut();
		this.markSignOut(false);
		this.bearer = token;
		try {
			localStorage.setItem(TOKEN_KEY, JSON.stringify({ token }));
		} catch {
			/* quota — the in-memory bearer still covers this session */
		}
		try {
			const res = await this.authedFetch('/api/auth/session', { priorityLane: true });
			const body = (await res.json().catch(() => null)) as {
				user: AccountUser | null;
				supporter?: unknown;
			} | null;
			this.user = body?.user ?? null;
			// quick-261119-tipbind: same supporter settle as the boot probe.
			if (this.user) this.settleSupporter(parseSupporterClaim(body?.supporter));
		} catch {
			this.user = null;
		}
		// A bearer the server doesn't know is dead weight — drop it, same as load()'s
		// stale-token path, so the next sign-in starts clean.
		if (!this.user) {
			this.bearer = null;
			try {
				localStorage.removeItem(TOKEN_KEY);
			} catch {
				/* ignore */
			}
		}
		this.ready = true;
		// quick-261023-syncmerge-review: the review gate runs before the engine.
		if (this.user) void this.beginSync();
		return this.user !== null;
	}

	/** Sign out: stop the engine, delete the server session, drop every local credential.
	 *  The server call is best-effort — local sign-out proceeds even when it fails. */
	async logout(): Promise<void> {
		this.dropPendingSignOut();
		this.engine?.stop();
		this.engine = null;
		// The httpOnly cookie outlives a failed call, so the mark stays until the server has
		// answered: the next boot (or sign-in) finishes the job instead of signing back in.
		this.markSignOut(true);
		try {
			const res = await this.authedFetch('/api/auth/logout', { method: 'POST', priorityLane: true, keepalive: true });
			if (res.ok) this.markSignOut(false);
		} catch {
			/* unreachable server — the local sign-out below still applies */
		}
		this.user = null;
		this.bearer = null;
		// quick-261119-tipbind: the account claim is the SERVER's record — signing
		// out clears only this store's mirror of it. The device-local supporter
		// flag is deliberately left alone (it is also set by anonymous verifies).
		this.supporter = null;
		this.syncStatus = 'idle';
		this.lastSyncedAt = null;
		if (Capacitor.isNativePlatform()) {
			try {
				localStorage.removeItem(TOKEN_KEY);
			} catch {
				/* ignore */
			}
			// quick-261020-google — also release the Play-Services identity so the next
			// "Sign in with Google" re-prompts the account chooser instead of silently
			// reusing the previous Google account. Best-effort: our own sign-out above
			// already applied. Dynamic import keeps the plugin out of the web bundle.
			try {
				const { GoogleAuth } = await import('@codetrix-studio/capacitor-google-auth');
				await GoogleAuth.signOut();
			} catch {
				/* plugin missing or already signed out — nothing to release */
			}
		}
	}

	/**
	 * Sign out with a way back: this device shows signed-out at once, the server session ends
	 * after `undoMs`, and the returned function cancels it. Closing the page ends it right away.
	 */
	signOut(undoMs: number): () => void {
		const before = { user: this.user, supporter: this.supporter };
		if (!browser || !before.user) return () => {};
		this.dropPendingSignOut();
		this.engine?.stop();
		this.engine = null;
		this.user = null;
		this.supporter = null;
		this.syncStatus = 'idle';
		this.markSignOut(true);
		const finish = () => void this.finishSignOut();
		const pending = { timer: setTimeout(finish, undoMs), finish };
		this.pendingSignOut = pending;
		globalThis.addEventListener?.('pagehide', finish);
		return () => {
			if (this.pendingSignOut !== pending) return; // already final
			this.dropPendingSignOut();
			this.markSignOut(false);
			this.user = before.user;
			this.supporter = before.supporter;
			void this.beginSync();
		};
	}

	/** End a sign-out that is still pending, here or from an earlier visit. Every sign-in runs it
	 *  first: a late logout call would end the NEW session. */
	private async finishSignOut(): Promise<void> {
		if (this.pendingSignOut || this.signOutMarked()) await this.logout();
	}

	private pendingSignOut: { timer: ReturnType<typeof setTimeout>; finish: () => void } | null = null;

	private dropPendingSignOut(): void {
		if (!this.pendingSignOut) return;
		clearTimeout(this.pendingSignOut.timer);
		globalThis.removeEventListener?.('pagehide', this.pendingSignOut.finish);
		this.pendingSignOut = null;
	}

	private signOutMarked(): boolean {
		try {
			return localStorage.getItem(SIGN_OUT_KEY) !== null;
		} catch {
			return false;
		}
	}

	private markSignOut(on: boolean): void {
		try {
			if (on) localStorage.setItem(SIGN_OUT_KEY, '1');
			else localStorage.removeItem(SIGN_OUT_KEY);
		} catch {
			/* storage blocked — the timer and pagehide still end the session */
		}
	}

	/** "Sync now" (Settings → Account): one immediate convergence pass. */
	async syncNow(): Promise<void> {
		if (!this.user) return;
		// quick-261023-syncmerge-review: the review modal owns this flow until resolved.
		if (isReviewPending()) return;
		if (!this.engine) await this.beginSync();
		else await this.engine.syncNow();
	}

	/** The injected hooks the sync engine (and the review gate) run on. */
	private syncHooks(): SyncHooks {
		return {
			request: (path, init) => this.authedFetch(path, init),
			isSignedIn: () => this.user !== null,
			setStatus: (s) => (this.syncStatus = s),
			setLastSyncedAt: (t) => (this.lastSyncedAt = t),
			// quick-261118-xdresume: read at call time, so a probe registered after the engine
			// started still takes effect; no probe → idle.
			isPlaying: () => this.playbackProbe?.() ?? false
		};
	}

	/**
	 * quick-261023-syncmerge-review: post-sign-in entry — runs the first-sync review gate
	 * BEFORE the engine. When this device never synced and both sides hold differing data,
	 * the preview opens the review modal INSTEAD of starting the engine; the engine starts
	 * once the user resolves (resolveFirstSyncChoice). Never throws — sign-in must never
	 * hang on this; on any failure the engine's normal converge covers it.
	 */
	private async beginSync(): Promise<void> {
		if (this.engine || !browser) return;
		try {
			const preview = await checkFirstSync(this.syncHooks());
			if (preview) {
				this.firstSyncPreview = preview;
				return;
			}
		} catch {
			/* fall through — start the engine normally */
		}
		this.startEngine();
	}

	/**
	 * quick-261023-syncmerge-review: the review modal's three buttons land here. Applies
	 * the choice (resolveFirstSync), closes the modal, and starts the engine. For
	 * merge/theirs the page reloads inside resolveFirstSync — the post-reload boot finds
	 * the anchored meta and starts the engine without re-reviewing.
	 */
	async resolveFirstSyncChoice(choice: 'merge' | 'mine' | 'theirs'): Promise<void> {
		if (!browser) return;
		try {
			await resolveFirstSync(this.syncHooks(), choice);
		} catch {
			/* resolveFirstSync never throws by contract; belt-and-braces */
		}
		this.firstSyncPreview = null;
		this.startEngine();
	}

	private startEngine(): void {
		if (this.engine || !browser) return;
		this.engine = startSyncEngine(this.syncHooks());
	}
}

export const auth = new Auth();
