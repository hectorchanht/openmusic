// The fan boost store: one count per song, an optimistic tick that must not outlive a refusal, and
// the server-issued device token.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';

const m = vi.hoisted(() => ({ auth: { user: { id: 'u1' } as { id: string } | null, authedFetch: vi.fn() } }));
vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('./auth.svelte', () => ({ auth: m.auth }));

import { boosts } from './boost.svelte';
import { BOOST_DEVICE_KEY } from '$lib/services/boost-client';

const SONG = ['Adele', 'Hello'] as const;
const TOKEN = 'ab'.repeat(32);
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const sentBody = (n = 0) => JSON.parse(m.auth.authedFetch.mock.calls[n][1].body);
let mem: Map<string, string>;

beforeEach(() => {
	const s = memStorage();
	mem = s.mem;
	vi.stubGlobal('localStorage', s.storage);
	m.auth.user = { id: 'u1' };
	m.auth.authedFetch.mockReset();
	boosts.states.clear();
	boosts.pending.clear();
	(boosts as unknown as { fetchedAt: Map<string, number> }).fetchedAt.clear();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('boost', () => {
	it('shows the tick at once, then the number the server gives, and keeps the device token', async () => {
		let reply!: (r: Response) => void;
		m.auth.authedFetch.mockReturnValue(new Promise((r) => (reply = r)));
		boosts.seed(boosts.keyOf(...SONG), 4);
		const version = boosts.version;
		const p = boosts.boost(...SONG);
		expect(boosts.get(...SONG)).toEqual({ boosts: 5, total: 5, mine: true });
		// A second tap while the first is in flight sends nothing.
		await expect(boosts.boost(...SONG)).resolves.toBe('already');
		reply(answer({ ok: true, status: 'boosted', boosts: 9, total: 20, mine: true, device: TOKEN }));
		await expect(p).resolves.toBe('boosted');
		expect(m.auth.authedFetch).toHaveBeenCalledTimes(1);
		expect(boosts.get(...SONG)).toEqual({ boosts: 9, total: 20, mine: true });
		expect(boosts.version).toBe(version + 1);
		expect(boosts.pending.size).toBe(0);
		expect(mem.get(BOOST_DEVICE_KEY)).toBe(TOKEN);
	});

	it.each([
		['a refusal', () => Promise.resolve(answer({ err: 'device-limit' }, 403)), 'device-limit'],
		['a rate limit', () => Promise.resolve(answer({}, 429)), 'slow-down'],
		['an HTML error page', () => Promise.resolve(new Response('<html>', { status: 502 })), 'error'],
		['a dropped connection', () => Promise.reject(new TypeError('network')), 'error']
	])('%s takes the tick back and leaves the button usable', async (_n, reply, outcome) => {
		m.auth.authedFetch.mockImplementation(reply);
		boosts.seed(boosts.keyOf(...SONG), 4);
		const version = boosts.version;
		await expect(boosts.boost(...SONG)).resolves.toBe(outcome);
		expect(boosts.get(...SONG)).toEqual({ boosts: 4, total: 4, mine: false });
		expect(boosts.pending.size).toBe(0);
		expect(boosts.version).toBe(version);
	});

	it('a count refresh landing mid-boost does not open the door to a second one', async () => {
		m.auth.authedFetch.mockReturnValue(new Promise(() => {}));
		void boosts.boost(...SONG);
		boosts.states.set(boosts.keyOf(...SONG), { boosts: 4, total: 4, mine: false });
		await expect(boosts.boost(...SONG)).resolves.toBe('already');
		expect(m.auth.authedFetch).toHaveBeenCalledTimes(1);
	});

	it('asks a signed-out listener to sign in without counting or sending', async () => {
		m.auth.user = null;
		await expect(boosts.boost(...SONG)).resolves.toBe('signin');
		expect(boosts.get(...SONG)).toBeNull();
		expect(m.auth.authedFetch).not.toHaveBeenCalled();
	});

	it('sends a stored device token, and never a malformed one', async () => {
		m.auth.authedFetch.mockImplementation(async () => answer({}, 500));
		mem.set(BOOST_DEVICE_KEY, TOKEN);
		await boosts.boost(...SONG);
		expect(sentBody()).toEqual({ artist: 'Adele', title: 'Hello', device: TOKEN });
		mem.set(BOOST_DEVICE_KEY, 'tampered');
		await boosts.boost(...SONG);
		expect(sentBody(1)).toEqual({ artist: 'Adele', title: 'Hello' });
	});
});

describe('load and seed', () => {
	it('asks at most once per 30 s for a song unless forced', async () => {
		vi.useFakeTimers();
		m.auth.authedFetch.mockImplementation(async () => answer({ ok: true, boosts: 2, total: 3 }));
		await boosts.load(...SONG);
		await boosts.load(...SONG);
		expect(m.auth.authedFetch).toHaveBeenCalledTimes(1);
		expect(boosts.get(...SONG)).toEqual({ boosts: 2, total: 3, mine: false });
		await boosts.load(...SONG, true);
		vi.advanceTimersByTime(30_000);
		await boosts.load(...SONG);
		expect(m.auth.authedFetch).toHaveBeenCalledTimes(3);
	});

	it('a failed load keeps the last known count', async () => {
		boosts.seed(boosts.keyOf(...SONG), 7);
		m.auth.authedFetch.mockRejectedValue(new TypeError('offline'));
		await boosts.load(...SONG);
		expect(boosts.get(...SONG)?.boosts).toBe(7);
	});

	it("a chart refresh updates the count but not the listener's own boost", () => {
		const key = boosts.keyOf(...SONG);
		boosts.states.set(key, { boosts: 5, total: 30, mine: true });
		boosts.seed(key, 6);
		expect(boosts.states.get(key)).toEqual({ boosts: 6, total: 30, mine: true });
	});
});
