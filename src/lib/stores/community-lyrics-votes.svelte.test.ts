// Community lyrics for the playing song: fetched once, and a listener's submit, vote or report
// changes the list on screen. The transport is a stub; the request code is the real one.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), key: vi.fn() }));
vi.mock('$lib/services/api-base', () => ({ apiFetch: h.apiFetch }));
vi.mock('$lib/services/comments', () => ({ commentThreadKey: h.key }));
import { communityLyrics as store } from './community-lyrics.svelte';

const K = 'a'.repeat(64);
const version = (id: string) => ({ id, lrc: `[00:01.00]${id}`, cls: 'precise', t: 1, pins: 0 });
const list = (...ids: string[]) => new Response(JSON.stringify({ ok: true, id: ids[0], lrc: 'x', versions: ids.map(version) }));
const ids = (uid: string) => store.versionsFor(uid).map((v) => v.id);
let n = 0;
let song: { uid: string; artist: string; title: string };
const input = { k: K, lrc: 'x', estimated: false, title: 'T', artist: 'A', duration: 1, token: 't' };

beforeEach(() => {
	song = { uid: `qq:${++n}`, artist: 'A', title: 'T' };
	h.key.mockReset().mockResolvedValue(K);
	h.apiFetch.mockReset().mockImplementation(async () => list('a', 'b'));
});

describe('community lyrics', () => {
	it('fetches a song once; the first version is the one shown', async () => {
		const first = store.ensure(song);
		expect(store.isLoading(song.uid)).toBe(true);
		await Promise.all([first, store.ensure(song)]);
		expect(h.apiFetch).toHaveBeenCalledTimes(1);
		expect(store.isLoading(song.uid)).toBe(false);
		expect(store.canonicalLrc(song.uid)).toBe('[00:01.00]a');
		await store.ensure(song, true);
		expect(h.apiFetch).toHaveBeenCalledTimes(2);
	});

	it('a song with no key, no song, and a failed fetch all end with an empty list, not a spinner', async () => {
		h.key.mockResolvedValueOnce(null);
		await store.ensure(song);
		expect(h.apiFetch).not.toHaveBeenCalled();
		await store.ensure(null);
		const other = { ...song, uid: `${song.uid}-x` };
		h.apiFetch.mockRejectedValueOnce(new TypeError('offline'));
		await store.ensure(other);
		for (const uid of [song.uid, other.uid]) {
			expect(store.isLoading(uid)).toBe(false);
			expect(store.canonicalLrc(uid)).toBeNull();
		}
	});

	it('a submitted version replaces the list; a refused one leaves it', async () => {
		await store.ensure(song);
		const refused = await store.submit(song.uid, async () => new Response('{}', { status: 429 }), input);
		expect(refused).toEqual({ ok: false, err: 'slow-down' });
		expect(ids(song.uid)).toEqual(['a', 'b']);
		expect(await store.submit(song.uid, async () => list('mine', 'a'), input)).toMatchObject({ ok: true });
		expect(ids(song.uid)).toEqual(['mine', 'a']);
	});

	it('a vote sends this song and version, and shows the new order; a failed vote changes nothing', async () => {
		await store.ensure(song);
		const send = vi.fn(async (_p: string, _i?: RequestInit) => list('b', 'a'));
		await store.pin(song.uid, send, 'b');
		expect(JSON.parse(String(send.mock.calls[0][1]!.body))).toEqual({ k: K, id: 'b', action: 'pin' });
		expect(ids(song.uid)).toEqual(['b', 'a']);
		await store.pin(song.uid, async () => new Response('', { status: 500 }), 'a');
		expect(ids(song.uid)).toEqual(['b', 'a']);
	});

	it('a reported version disappears at once, before the server answers', async () => {
		await store.ensure(song);
		const send = vi.fn((_p: string, _i?: RequestInit) => new Promise<Response>(() => {}));
		void store.report(song.uid, send, 'a');
		expect(ids(song.uid)).toEqual(['b']);
		expect(JSON.parse(String(send.mock.calls[0][1]!.body))).toEqual({ k: K, id: 'a', action: 'report' });
	});

	it('votes and reports on a song never loaded send nothing', async () => {
		const send = vi.fn();
		await store.pin('none', send, 'a');
		await store.report('none', send, 'a');
		expect(send).not.toHaveBeenCalled();
	});

	it('remembers 300 songs; the oldest is fetched again', async () => {
		await store.ensure(song);
		for (let i = 0; i < 300; i++) await store.ensure({ ...song, uid: `fill:${i}` });
		expect(ids(song.uid)).toEqual([]);
		h.apiFetch.mockClear();
		await store.ensure(song);
		expect(h.apiFetch).toHaveBeenCalledTimes(1);
		await store.ensure({ ...song, uid: 'fill:299' });
		expect(h.apiFetch).toHaveBeenCalledTimes(1);
	});
});
