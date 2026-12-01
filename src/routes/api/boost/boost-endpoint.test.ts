// /api/boost + /api/boost/chart endpoint tests — the HTTP seam over a REAL in-memory SQLite
// (users / sessions / rate_limits + the boost DDL applied by the route's own self-heal).
// What these cannot prove: that SvelteKit loads the module at request time — that is the live
// dev-server check (verb-only exports).
import { describe, expect, it } from 'vitest';
import { sqliteD1 } from '$lib/services/boost-test-db';
import { sha256hex } from '$lib/auth/auth-core';
import { GET, POST } from './+server';
import { GET as CHART } from './chart/+server';

const AUTH_DDL = [
	'CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)',
	'CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT, expires_at INTEGER)',
	'CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count INTEGER, window_start INTEGER)'
];
const TOK = (c: string) => c.repeat(64);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Omit<Response, 'json'> & { json(): Promise<any> };

async function setup() {
	const h = sqliteD1(AUTH_DDL);
	for (const [id, c] of [['u1', 'a'], ['u2', 'b'], ['u3', 'c']] as const) {
		h.sqlite.prepare('INSERT INTO users VALUES (?, ?)').run(id, `${id}@x.test`);
		h.sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(await sha256hex('session:' + TOK(c)), id, Date.now() + 1e9);
	}
	return h;
}

function post(db: D1Database | undefined, body: unknown, session?: string) {
	const headers: Record<string, string> = { origin: 'https://openmusic.lol', 'content-type': 'application/json' };
	if (session) headers.cookie = `openmusic_session=${session}`;
	const request = new Request('https://openmusic.lol/api/boost', { method: 'POST', headers, body: JSON.stringify(body) });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return POST({ request, platform: { env: { ACCOUNTS_DB: db }, cf: { country: 'HK' } } } as any) as Promise<R>;
}
function get(db: D1Database | undefined, q: Record<string, string>, session?: string) {
	const url = new URL('https://openmusic.lol/api/boost');
	for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
	const headers: Record<string, string> = {};
	if (session) headers.cookie = `openmusic_session=${session}`;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ request: new Request(url, { headers }), url, platform: { env: { ACCOUNTS_DB: db } } } as any) as Promise<R>;
}

const song = { artist: '周杰倫', title: '晴天' };

describe('POST /api/boost', () => {
	it('requires a session (401 signin) and writes nothing', async () => {
		const { db, sqlite } = await setup();
		const r = await post(db, song);
		expect(r.status).toBe(401);
		expect((await r.json()).err).toBe('signin');
		expect(() => sqlite.prepare('SELECT * FROM boost_events').all()).toThrow(/no such table/);
	});

	it('fails closed without the database binding', async () => {
		expect((await post(undefined, song, TOK('a'))).status).toBe(503);
	});

	it('first boost mints a device token, records region, and counts 1', async () => {
		const { db, sqlite } = await setup();
		const j = await (await post(db, song, TOK('a'))).json();
		expect(j).toMatchObject({ ok: true, status: 'boosted', boosts: 1, total: 1, mine: true });
		expect(j.device).toMatch(/^[0-9a-f]{64}$/);
		const row = sqlite.prepare('SELECT region, device_hash FROM boost_events').get() as { region: string; device_hash: string };
		expect(row.region).toBe('HK');
		expect(row.device_hash).not.toBe(j.device); // only the hash is stored
	});

	it('repeat from the same account → already, count unchanged', async () => {
		const { db } = await setup();
		const first = await (await post(db, song, TOK('a'))).json();
		const again = await (await post(db, { ...song, device: first.device }, TOK('a'))).json();
		expect(again).toMatchObject({ status: 'already', boosts: 1 });
		expect(again.device).toBeUndefined();
	});

	it('a second account on the SAME device cannot add a boost (device wall)', async () => {
		const { db } = await setup();
		const first = await (await post(db, song, TOK('a'))).json();
		const alt = await (await post(db, { ...song, device: first.device }, TOK('b'))).json();
		expect(alt).toMatchObject({ status: 'already', boosts: 1, total: 1 });
	});

	it('a variant spelling from another device/account counts on the same canonical song', async () => {
		const { db } = await setup();
		await post(db, { artist: 'Taylor Swift', title: 'Love Story' }, TOK('a'));
		const j = await (await post(db, { artist: 'taylor swift', title: 'Love Story!' }, TOK('b'))).json();
		expect(j).toMatchObject({ status: 'boosted', boosts: 2 });
	});

	it('device-token farming is capped per account', async () => {
		const { db } = await setup();
		const titles = ['a', 'b', 'c', 'd'];
		const res: string[] = [];
		for (const title of titles) res.push((await (await post(db, { artist: 'X', title }, TOK('c'))).json()).err ?? 'ok');
		expect(res).toEqual(['ok', 'ok', 'ok', 'device-limit']);
	});

	it('rejects an unboostable song', async () => {
		const { db } = await setup();
		expect((await post(db, { artist: '', title: '晴天' }, TOK('a'))).status).toBe(400);
	});
});

describe('GET /api/boost', () => {
	it('reports count and the caller’s own state', async () => {
		const { db } = await setup();
		await post(db, song, TOK('a'));
		expect(await (await get(db, song, TOK('a'))).json()).toMatchObject({ boosts: 1, mine: true });
		expect(await (await get(db, song)).json()).toMatchObject({ boosts: 1, mine: false });
	});
});

describe('GET /api/boost/chart', () => {
	it('returns aggregates only — never a user id, device hash or region', async () => {
		const { db } = await setup();
		await post(db, song, TOK('a'));
		const url = new URL('https://openmusic.lol/api/boost/chart');
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const r: R = await CHART({ request: new Request(url), url, platform: { env: { ACCOUNTS_DB: db } } } as any);
		const j = await r.json();
		expect(j.sources).toEqual({ boosts: true, plays: false });
		expect(j.rows).toHaveLength(1);
		expect(j.rows[0]).toMatchObject({ rank: 1, layer: 'boost', boosts: 1, title: '晴天' });
		const text = JSON.stringify(j);
		expect(text).not.toMatch(/u1|device|HK/);
	});

	it('degrades to an empty, honest chart with no bindings at all (never 5xx)', async () => {
		const url = new URL('https://openmusic.lol/api/boost/chart');
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const r: R = await CHART({ request: new Request(url), url, platform: { env: {} } } as any);
		expect(r.status).toBe(200);
		expect(await r.json()).toMatchObject({ ok: true, rows: [], sources: { boosts: false, plays: false } });
	});
});
