// Accounts sessions, read and written through @dawn-studio/auth (the library this app's own
// copy was extracted from). Server only: $lib/auth/auth-core also ships to the browser.
//
// A session slides: any signed-in request in the second half of its 30 days extends the row,
// at most to 180 days from sign-in. /api/auth/session re-issues the cookie to match.
// Both channels work everywhere: the httpOnly cookie (web) and `Authorization: Bearer` (native).

import {
	clearSessionCookie,
	createD1Store,
	defineAuth,
	destroySession,
	ensureAuthSchema,
	getAuthToken,
	getSession,
	issueSessionForEmail as issue,
	type AuthStore,
	type CurrentSession
} from '@dawn-studio/auth';
import { DEFAULT_MAGIC_LINK_FROM, SESSION_COOKIE_NAME, SESSION_TTL_MS, type AccountUser } from '$lib/auth/auth-core';

const AUTH = defineAuth({
	appName: 'OpenMusic',
	domain: 'openmusic.lol',
	from: DEFAULT_MAGIC_LINK_FROM,
	cookieName: SESSION_COOKIE_NAME,
	sessionTtlMs: SESSION_TTL_MS
});

/** The library's store, on a database that has the columns it reads (added on first use). */
async function accounts(db: D1Database): Promise<AuthStore> {
	await ensureAuthSchema(db);
	return createD1Store(db);
}

/** Who is signed in, plus the renewed cookie (null for a bearer request): for the session route. */
export async function currentSession(request: Request, db: D1Database): Promise<CurrentSession | null> {
	// Most requests are signed out: they must not depend on the database.
	if (!getAuthToken(request, SESSION_COOKIE_NAME)) return null;
	return getSession(await accounts(db), AUTH, request);
}

/** The signed-in user of this request, or null. */
export async function getUserFromRequest(request: Request, db: D1Database): Promise<AccountUser | null> {
	return (await currentSession(request, db))?.user ?? null;
}

/**
 * Sign an email in: one user per address, whichever door they came through (Google, link or
 * code), and a new 30-day session. The route sets the cookie.
 */
export async function issueSessionForEmail(
	db: D1Database,
	email: string
): Promise<{ user: AccountUser; token: string }> {
	return issue(await accounts(db), email, AUTH.sessionTtlMs);
}

/**
 * Sign out: delete every session the request carried. Returns the clearing Set-Cookie value,
 * also without a store or a session: the browser still has a cookie to drop.
 */
export async function endSession(request: Request, db: D1Database | undefined): Promise<string> {
	if (!db || !getAuthToken(request, SESSION_COOKIE_NAME)) return clearSessionCookie(AUTH.cookieName, AUTH.cookie);
	return (await destroySession(await accounts(db), AUTH, request)).clearCookie;
}
