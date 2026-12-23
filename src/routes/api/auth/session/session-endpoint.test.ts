// GET /api/auth/session — sync-p0-gaps sliding-cookie tests: a request that carried
// the session cookie and resolved to a user gets the cookie re-issued with a fresh
// 30-day Max-Age (the browser half of the sliding session); bearer-only and signed-out
// responses set no cookie.

import { describe, expect, it } from 'vitest';
import { SESSION_COOKIE_NAME, sha256hex } from '$lib/auth/auth-core';
import { GET } from './+server';

const TOKEN = 'b'.repeat(64);

function fakeDb() {
	const sessions = new Map<string, { user_id: string; expires_at: number }>();
	const prepare = (sql: string) => {
		let args: unknown[] = [];
		const stmt = {
			bind(...a: unknown[]) {
				args = a;
				return stmt;
			},
			async first() {
				if (sql.startsWith('SELECT s.user_id AS id')) {
					const s = sessions.get(args[0] as string);
					if (!s || s.expires_at <= (args[1] as number)) return null;
					return { id: s.user_id, email: 't@x.invalid', expires_at: s.expires_at };
				}
				return null; // no supporter claim
			},
			async run() {
				if (sql.startsWith('UPDATE sessions SET expires_at')) {
					const s = sessions.get(args[1] as string);
					if (s) s.expires_at = args[0] as number;
				}
				return { success: true };
			}
		};
		return stmt;
	};
	return {
		prepare,
		sessions,
		async _addSession(expiresAt: number) {
			sessions.set(await sha256hex('session:' + TOKEN), { user_id: 'u1', expires_at: expiresAt });
		}
	};
}

const platform = (db: ReturnType<typeof fakeDb>) => ({ env: { ACCOUNTS_DB: db } }) as never;
const req = (headers: Record<string, string> = {}) =>
	new Request('https://openmusic.lol/api/auth/session', { headers });

describe('GET /api/auth/session (sync-p0-gaps)', () => {
	it('re-issues the session cookie with a fresh Max-Age for a cookie request', async () => {
		const db = fakeDb();
		await db._addSession(Date.now() + 29 * 24 * 3600 * 1000);
		const res = await GET({ request: req({ cookie: `${SESSION_COOKIE_NAME}=${TOKEN}` }), platform: platform(db) } as never);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { user: { id: string } | null };
		expect(body.user?.id).toBe('u1');
		const setCookie = res.headers.get('set-cookie') ?? '';
		expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=${TOKEN}`);
		expect(setCookie).toContain(`Max-Age=${30 * 24 * 3600}`);
		expect(setCookie).toContain('HttpOnly');
	});

	it('sets no cookie for a bearer-only request (native keeps its token)', async () => {
		const db = fakeDb();
		await db._addSession(Date.now() + 29 * 24 * 3600 * 1000);
		const res = await GET({ request: req({ authorization: `Bearer ${TOKEN}` }), platform: platform(db) } as never);
		expect(res.status).toBe(200);
		expect(res.headers.get('set-cookie')).toBeNull();
	});

	it('signed out → user null, no cookie', async () => {
		const db = fakeDb();
		const res = await GET({ request: req({ cookie: `${SESSION_COOKIE_NAME}=${TOKEN}` }), platform: platform(db) } as never);
		const body = (await res.json()) as { user: unknown };
		expect(body.user).toBeNull();
		expect(res.headers.get('set-cookie')).toBeNull();
	});
});
