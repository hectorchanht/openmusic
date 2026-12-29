// A session renewed on the server reaches the browser only through Set-Cookie. If that header is
// lost, people are signed out after 30 days although they use the app every day.
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ currentSession: vi.fn() }));
vi.mock('$lib/server/session', () => ({ currentSession: h.currentSession }));
vi.mock('$lib/auth/supporter-core', () => ({ getAccountSupporter: async () => null }));
import { GET } from './session/+server';

const user = { id: '1', email: 'a@example.com' };
const ask = () =>
	GET({
		request: new Request('https://openmusic.lol/api/auth/session', { headers: { origin: 'https://openmusic.lol' } }),
		platform: { env: { ACCOUNTS_DB: {} } }
	} as never) as Promise<Response>;

beforeEach(() => {
	h.currentSession.mockReset();
});

it('a renewed session sends its new cookie with the user', async () => {
	h.currentSession.mockResolvedValue({ user, setCookie: 'openmusic_session=x; Max-Age=1' });
	const res = await ask();
	expect(res.headers.get('set-cookie')).toBe('openmusic_session=x; Max-Age=1');
	expect(res.headers.get('access-control-allow-origin')).toBe('https://openmusic.lol');
	expect(await res.json()).toEqual({ user, supporter: null });
});

it('a session that needs no renewal sets no cookie', async () => {
	h.currentSession.mockResolvedValue({ user });
	expect((await ask()).headers.get('set-cookie')).toBeNull();
});
