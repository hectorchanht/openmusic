import { describe, it, expect, vi, beforeEach } from 'vitest';

// Fan boost store — coverage burn 2026-12-21b. The optimistic count must roll back on every
// failure, or a user sees a boost that was never recorded.

const { auth, storage } = vi.hoisted(() => ({
	auth: { user: { id: 'u' } as { id: string } | null, authedFetch: vi.fn() },
	storage: new Map<string, string>()
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('./auth.svelte', () => ({ auth }));
vi.stubGlobal('localStorage', {
	getItem: (k: string) => storage.get(k) ?? null,
	setItem: (k: string, v: string) => void storage.set(k, v)
});

import { boosts } from './boost.svelte';
import { BOOST_DEVICE_KEY } from '$lib/services/boost-client';

const DEVICE = 'a'.repeat(64);
const ok = (extra: object) => Response.json({ ok: true, ...extra });
const snap = () => boosts.get('Eason', 'Song');

beforeEach(() => {
	boosts.states.clear();
	boosts.pending.clear();
	storage.clear();
	auth.user = { id: 'u' };
	auth.authedFetch.mockReset();
});

describe('boosts.boost', () => {
	it('ticks at once, ignores a double tap, settles to the server count and keeps the device token', async () => {
		let answer!: (r: Response) => void;
		auth.authedFetch.mockReturnValue(new Promise<Response>((r) => (answer = r)));
		const version = boosts.version;
		const first = boosts.boost('Eason', 'Song');
		expect(snap()).toEqual({ boosts: 1, total: 1, mine: true });
		expect(await boosts.boost('Eason', 'Song')).toBe('already');
		answer(ok({ status: 'boosted', boosts: 8, total: 20, mine: true, device: DEVICE }));
		expect(await first).toBe('boosted');
		expect(snap()).toEqual({ boosts: 8, total: 20, mine: true });
		expect(boosts.version).toBe(version + 1);
		expect(boosts.pending.size).toBe(0);
		expect(storage.get(BOOST_DEVICE_KEY)).toBe(DEVICE);
		expect(auth.authedFetch).toHaveBeenCalledTimes(1);
	});

	it.each([
		['a rate limit', () => Promise.resolve(Response.json({ ok: false, err: 'slow-down' }, { status: 429 })), 'slow-down'],
		['a non-JSON 500', () => Promise.resolve(new Response('x', { status: 500 })), 'error'],
		['a network failure', () => Promise.reject(new Error('offline')), 'error']
	])('%s rolls the count back and frees the button', async (_name, answer, outcome) => {
		boosts.states.set(boosts.keyOf('Eason', 'Song'), { boosts: 5, total: 9, mine: false });
		auth.authedFetch.mockImplementation(answer);
		expect(await boosts.boost('Eason', 'Song')).toBe(outcome);
		expect(snap()).toEqual({ boosts: 5, total: 9, mine: false });
		expect(boosts.pending.size).toBe(0);
	});

	it('signed out → signin, with no request and no tick', async () => {
		auth.user = null;
		expect(await boosts.boost('Eason', 'Song')).toBe('signin');
		expect(snap()).toBeNull();
		expect(auth.authedFetch).not.toHaveBeenCalled();
	});

	it('sends a stored device token only when it is well-formed', async () => {
		auth.authedFetch.mockImplementation(async () => new Response('x', { status: 500 }));
		const sent = () => JSON.parse(auth.authedFetch.mock.lastCall![1].body) as { device?: string };
		storage.set(BOOST_DEVICE_KEY, 'junk');
		await boosts.boost('Eason', 'Song');
		expect(sent().device).toBeUndefined();
		storage.set(BOOST_DEVICE_KEY, DEVICE);
		await boosts.boost('Eason', 'Song');
		expect(sent().device).toBe(DEVICE);
	});
});

describe('boosts.load / seed', () => {
	it('load is throttled per song unless forced, and a failure keeps the last count', async () => {
		auth.authedFetch.mockImplementation(async () => ok({ boosts: 3, total: 4 }));
		await boosts.load('Load', 'Me');
		await boosts.load('Load', 'Me');
		expect(auth.authedFetch).toHaveBeenCalledTimes(1);
		auth.authedFetch.mockRejectedValue(new Error('offline'));
		await boosts.load('Load', 'Me', true);
		expect(auth.authedFetch).toHaveBeenCalledTimes(2);
		expect(boosts.get('Load', 'Me')).toEqual({ boosts: 3, total: 4, mine: false });
	});

	it('a chart seed updates the count without losing "mine"', () => {
		const key = boosts.keyOf('Eason', 'Song');
		boosts.seed(key, 2);
		expect(snap()).toEqual({ boosts: 2, total: 2, mine: false });
		boosts.states.set(key, { boosts: 2, total: 6, mine: true });
		boosts.seed(key, 7);
		expect(snap()).toEqual({ boosts: 7, total: 6, mine: true });
	});
});
