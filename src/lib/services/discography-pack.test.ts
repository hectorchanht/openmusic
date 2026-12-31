import { describe, it, expect, vi, beforeEach } from 'vitest';

// coverage-burn-261207 — discography-pack feeds the tip-jar-gated bulk download. It had no test:
// a wrong tracklist-source order, a dropped track or a reordered pack would ship silently.

const mbTracks = vi.fn();
const deezerAlbumTracks = vi.fn();
const albumTracklistByName = vi.fn();
const resolveStub = vi.fn();

vi.mock('$lib/services/musicbrainz', () => ({ mbTracks: (...a: unknown[]) => mbTracks(...a) }));
vi.mock('$lib/services/deezer', () => ({ deezerAlbumTracks: (...a: unknown[]) => deezerAlbumTracks(...a) }));
vi.mock('$lib/services/album-tracklist', () => ({ albumTracklistByName: (...a: unknown[]) => albumTracklistByName(...a) }));
vi.mock('$lib/services/discovery', () => ({ resolveStub: (...a: unknown[]) => resolveStub(...a) }));

const { fetchAlbumTracklist, resolvePackTracks } = await import('./discography-pack');
const { library } = await import('$lib/stores/library.svelte');

type Entry = Parameters<typeof fetchAlbumTracklist>[0];
const entry = (over: Partial<Entry>): Entry => ({
	id: null,
	mbid: null,
	name: 'Album',
	image: null,
	releaseDate: null,
	type: null,
	...over
});

beforeEach(() => {
	mbTracks.mockReset();
	deezerAlbumTracks.mockReset();
	albumTracklistByName.mockReset();
	resolveStub.mockReset();
	library.resolvedStubs = {};
});

describe('fetchAlbumTracklist — MusicBrainz → Deezer → Last.fm', () => {
	it('uses MusicBrainz first when an mbid is present (original-script tracklist)', async () => {
		mbTracks.mockResolvedValue([{ artist: '陳奕迅', title: '富士山下', extra: 1 }]);
		const out = await fetchAlbumTracklist(entry({ mbid: 'rg-1', id: 5 }), 'Eason Chan');
		expect(out).toEqual([{ artist: '陳奕迅', title: '富士山下' }]);
		expect(mbTracks).toHaveBeenCalledWith('rg-1', 'Eason Chan');
		expect(deezerAlbumTracks).not.toHaveBeenCalled();
		expect(albumTracklistByName).not.toHaveBeenCalled();
	});

	it('falls through an empty MusicBrainz answer to the Deezer id', async () => {
		mbTracks.mockResolvedValue([]);
		deezerAlbumTracks.mockResolvedValue([{ artist: 'A', title: 'T', position: 1 }]);
		const out = await fetchAlbumTracklist(entry({ mbid: 'rg-1', id: 5 }), 'A');
		expect(out).toEqual([{ artist: 'A', title: 'T' }]);
		expect(deezerAlbumTracks).toHaveBeenCalledWith(5);
	});

	it('falls through to Last.fm by album NAME when neither id yields rows', async () => {
		deezerAlbumTracks.mockResolvedValue([]);
		albumTracklistByName.mockResolvedValue([{ artist: 'A', title: 'LF' }]);
		const out = await fetchAlbumTracklist(entry({ id: 5, name: 'Parachutes' }), 'Coldplay');
		expect(out).toEqual([{ artist: 'A', title: 'LF' }]);
		expect(albumTracklistByName).toHaveBeenCalledWith('Parachutes', 'Coldplay');
		expect(mbTracks).not.toHaveBeenCalled(); // no mbid → MusicBrainz skipped
	});

	it('skips Last.fm when there is no artist name, returning []', async () => {
		expect(await fetchAlbumTracklist(entry({}), '')).toEqual([]);
		expect(albumTracklistByName).not.toHaveBeenCalled();
	});

	it('never throws: a rejecting Last.fm call → []', async () => {
		albumTracklistByName.mockRejectedValue(new Error('boom'));
		await expect(fetchAlbumTracklist(entry({}), 'A')).resolves.toEqual([]);
	});

	it('never throws: a rejecting Deezer call → []', async () => {
		deezerAlbumTracks.mockRejectedValue(new Error('boom'));
		await expect(fetchAlbumTracklist(entry({ id: 5 }), 'A')).resolves.toEqual([]);
	});
});

describe('resolvePackTracks — bounded concurrent resolve', () => {
	const stubs = Array.from({ length: 10 }, (_, i) => ({ artist: 'A', title: `T${i}` }));

	it('preserves input order even when resolves finish out of order, and drops misses', async () => {
		resolveStub.mockImplementation(async (_a: string, title: string) => {
			const i = Number(title.slice(1));
			await new Promise((r) => setTimeout(r, (10 - i) * 2)); // later stubs finish first
			if (i === 3) return null; // unresolvable
			if (i === 6) throw new Error('resolver blew up'); // tolerated
			return { uid: `kuwo:${i}`, title } as never;
		});
		const out = await resolvePackTracks(stubs);
		expect(out.map((t) => t.uid)).toEqual(['kuwo:0', 'kuwo:1', 'kuwo:2', 'kuwo:4', 'kuwo:5', 'kuwo:7', 'kuwo:8', 'kuwo:9']);
	});

	it('never runs more than 4 resolves at once', async () => {
		let inFlight = 0;
		let peak = 0;
		resolveStub.mockImplementation(async () => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await new Promise((r) => setTimeout(r, 5));
			inFlight--;
			return { uid: 'x' } as never;
		});
		await resolvePackTracks(stubs);
		expect(peak).toBe(4);
		expect(resolveStub).toHaveBeenCalledTimes(10);
	});

	it('reports progress once per stub, ending at (total, total) — failures count as done', async () => {
		resolveStub.mockImplementation(async (_a: string, title: string) => {
			if (title === 'T2') throw new Error('x');
			return null;
		});
		const calls: [number, number][] = [];
		await resolvePackTracks(stubs, (d, t) => calls.push([d, t]));
		expect(calls).toHaveLength(10);
		expect(calls.map((c) => c[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(calls.every((c) => c[1] === 10)).toBe(true);
	});

	it('conv-747: a second run asks for the songs that missed, and for nothing else', async () => {
		resolveStub.mockImplementation(async (artist: string, title: string) => (title === 'T3' ? null : ({ uid: `kuwo:${title}`, title, artist } as never)));
		await resolvePackTracks(stubs);
		resolveStub.mockClear();
		expect(await resolvePackTracks(stubs)).toHaveLength(9);
		expect(resolveStub.mock.calls.map((c) => c[1])).toEqual(['T3']);
	});

	it('an empty stub list resolves to [] without calling the resolver', async () => {
		expect(await resolvePackTracks([])).toEqual([]);
		expect(resolveStub).not.toHaveBeenCalled();
	});
});
