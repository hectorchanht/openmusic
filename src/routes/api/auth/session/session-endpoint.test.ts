// Sessions end to end: sign-in, the boot probe (GET /api/auth/session), other signed-in reads
// and sign-out, over a REAL in-memory SQLite shaped like openmusic-accounts before the
// `created_at` and `deleted_at` columns existed (the app adds them itself).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE_NAME, sha256hex } from '$lib/auth/auth-core';
import { getUserFromRequest, issueSessionForEmail } from '$lib/server/session';
import { sqliteD1 } from '$lib/services/boost-test-db';
import { POST as signOut } from '../logout/+server';
import { GET } from './+server';

const OLD_DDL = [
	'CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)',
	'CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL)'
];
const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 1);
const day = (n: number) => vi.setSystemTime(T0 + n * DAY);
const web = (token: string) => ({ cookie: `${SESSION_COOKIE_NAME}=${token}` });
const native = (token: string) => ({ authorization: `Bearer ${token}` });
const request = (headers: Record<string, string>, method = 'GET') =>
	new Request('https://openmusic.lol/api/auth/session', { method, headers });

let h: ReturnType<typeof sqliteD1>;
async function probe(headers: Record<string, string>) {
	const res = await GET({ request: request(headers), platform: { env: { ACCOUNTS_DB: h.db } } } as never);
	expect(res.status).toBe(200);
	const { user } = (await res.json()) as { user: { email: string } | null };
	return { email: user?.email ?? null, cookie: res.headers.get('set-cookie') };
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	day(0);
	h = sqliteD1(OLD_DDL);
});
afterEach(() => vi.useRealTimers());

describe('sessions', () => {
	it.each([['web', web], ['native', native]])('%s: regular use keeps someone signed in until day 180, not longer', async (_, as) => {
		const { token } = await issueSessionForEmail(h.db, 'a@b.co');
		for (const d of [20, 45, 70, 95, 120, 145, 170, 179]) {
			day(d);
			expect(await getUserFromRequest(request(as(token)), h.db), `day ${d}`).toMatchObject({ email: 'a@b.co' });
		}
		day(180);
		expect((await probe(as(token))).email).toBeNull();
	});

	// The live table: created_at is TEXT. The schema above lacks the column, which hid that every sign-in from
	// 2026-12-28 to 12-31 was refused one moment later.
	it.each([['web', web], ['native', native]])('%s: a sign-in on the live table shape still counts a second later, and on day 170', async (_, as) => {
		h = sqliteD1([
			"CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at INTEGER)",
			"CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))"
		]);
		const { token } = await issueSessionForEmail(h.db, 'a@b.co');
		for (const d of [1 / 86_400, 20, 45, 70, 95, 120, 145, 170]) {
			day(d);
			expect((await probe(as(token))).email, `day ${d}`).toBe('a@b.co');
		}
		day(180);
		expect((await probe(as(token))).email).toBeNull();
	});

	it('an unused session ends on day 30', async () => {
		const { token } = await issueSessionForEmail(h.db, 'a@b.co');
		day(30);
		expect((await probe(web(token))).email).toBeNull();
	});

	it('the boot probe renews the browser cookie, never past the cap; a bearer gets none', async () => {
		const { token } = await issueSessionForEmail(h.db, 'a@b.co');
		day(20);
		expect((await probe(web(token))).cookie).toBe(
			`${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86_400}`
		);
		expect((await probe(native(token))).cookie).toBeNull();
		for (const d of [45, 70, 95, 120, 145]) {
			day(d);
			await probe(web(token));
		}
		day(170);
		expect((await probe(web(token))).cookie).toContain(`Max-Age=${10 * 86_400}`);
	});

	it('a session from before the change stays signed in, and gets the cap too', async () => {
		const token = 'b'.repeat(64);
		h.sqlite.exec("INSERT INTO users VALUES ('u1', 'old@b.co')");
		h.sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(await sha256hex('session:' + token), 'u1', T0 + 10 * DAY);
		expect((await probe(web(token))).email).toBe('old@b.co'); // last extended on day -20
		for (let d = 20; d < 160; d += 20) {
			day(d);
			expect((await probe(web(token))).email, `day ${d}`).toBe('old@b.co');
		}
		day(160);
		expect((await probe(web(token))).email).toBeNull();
	});

	it('sign-out ends the session itself and clears the cookie', async () => {
		const { token } = await issueSessionForEmail(h.db, 'a@b.co');
		const res = await signOut({ request: request(web(token), 'POST'), platform: { env: { ACCOUNTS_DB: h.db } } } as never);
		expect(res.headers.get('set-cookie')).toBe(`${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
		expect((await probe(native(token))).email).toBeNull();
	});

	it('signed out, unknown or malformed token: user null, no cookie', async () => {
		for (const headers of [{}, web('e'.repeat(64)), web('short'), native('short')]) {
			expect(await probe(headers as Record<string, string>)).toEqual({ email: null, cookie: null });
		}
	});

	it('a signed-out request never touches the database', async () => {
		const db = { prepare: () => { throw new Error('touched'); } } as unknown as D1Database;
		expect(await getUserFromRequest(request({}), db)).toBeNull();
	});
});
