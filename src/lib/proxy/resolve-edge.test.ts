// Unit tests for the server-side qq resolve behind /api/resolve (phase 31 D-06/D-10, retargeted
// kuwo → qq by 32-D-01 / 32-D-10).
//
// The upstreams have their own tests (qq.test.ts, jbsou.test.ts), so both are mocked here: what is
// pinned is which row may become the shared entry, and what counts as a fault.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveOnEdge, resolveUrlOnEdge } from './resolve-edge';
import { searchQq } from './qq';
import { resolveViaJbsou } from './jbsou';

vi.mock('./qq', () => ({ searchQq: vi.fn() }));
vi.mock('./jbsou', () => ({ resolveViaJbsou: vi.fn() }));
const search = vi.mocked(searchQq);
const jbsou = vi.mocked(resolveViaJbsou);

const ARTIST = 'Nirvana';
const TITLE = 'Come As You Are';
const MID = '003OUlho2gk0Ny';
const OTHER = { song_mid: 'zzz', song_title: 'Something Else', singer_name: 'Someone' };
const HIT = [OTHER, { song_mid: MID, song_title: 'Come as you are!', singer_name: '  nirvana ' }];
const DRY = { source: null, songid: null, avail: { qq: 'dry' }, url: null, urlExp: null, urlQuality: null };

const live = () => new AbortController().signal;

beforeEach(() => {
	search.mockReset();
	jbsou.mockReset();
});

describe('resolveOnEdge', () => {
	it('a matching search row returns the qq mid entry from ONE search, with no url yet', async () => {
		search.mockResolvedValue(HIT);
		expect(await resolveOnEdge(ARTIST, TITLE, live())).toEqual({
			source: 'qq',
			songid: MID,
			avail: { qq: 'ok' },
			url: null,
			urlExp: null,
			urlQuality: null
		});
		expect(search).toHaveBeenCalledTimes(1);
		expect(search.mock.calls[0][0]).toBe(`${ARTIST} ${TITLE}`);
		expect(jbsou).not.toHaveBeenCalled();
	});

	it('matches through matchKey normalization, not a literal string compare', async () => {
		search.mockResolvedValue(HIT);
		expect((await resolveOnEdge('NIRVANA', 'come  as-you  are', live()))?.songid).toBe(MID);
	});

	it('no matching row, or no rows at all, is a clean negative the caller may cache', async () => {
		search.mockResolvedValueOnce([OTHER]).mockResolvedValueOnce([]);
		expect(await resolveOnEdge(ARTIST, TITLE, live())).toEqual(DRY);
		expect(await resolveOnEdge(ARTIST, TITLE, live())).toEqual(DRY);
	});

	it('every upstream failed (null) or a throw is a FAULT: null, so nothing is cached', async () => {
		search.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('boom'));
		expect(await resolveOnEdge(ARTIST, TITLE, live())).toBeNull();
		await expect(resolveOnEdge(ARTIST, TITLE, live())).resolves.toBeNull();
	});

	it('an aborted signal or empty words cost no search; an abort during it discards the result', async () => {
		const ac = new AbortController();
		ac.abort();
		expect(await resolveOnEdge(ARTIST, TITLE, ac.signal)).toBeNull();
		expect(await resolveOnEdge('  ', '  ', live())).toBeNull();
		expect(search).not.toHaveBeenCalled();

		const late = new AbortController();
		search.mockImplementation(async () => {
			late.abort();
			return HIT;
		});
		expect(await resolveOnEdge(ARTIST, TITLE, late.signal)).toBeNull();
	});
});

// 32-D-20 — the ONE server-side url producer. The entry is shared, text-keyed PoP data, so the url
// must stay server-derived (T-31-03-03) and belong to the entry's own mid.
describe('resolveUrlOnEdge — the url refill (32-D-20)', () => {
	const URL_OK = 'https://aqqmusic.tc.qq.com/M800.mp3';

	it('asks for this exact mid only, tags the url and stamps a ~900s expiry', async () => {
		jbsou.mockResolvedValue({ kind: 'ok', url: URL_OK });
		const before = Date.now();
		const got = await resolveUrlOnEdge(MID, ARTIST, TITLE, live());
		expect(jbsou.mock.calls[0].slice(0, 2)).toEqual(['qq', { id: MID, artist: ARTIST, title: TITLE, idOnly: true }]);
		expect(got?.url).toBe(URL_OK);
		expect(got?.urlQuality).toBe('lossless');
		expect(got?.urlExp).toBeGreaterThanOrEqual(before + 900_000);
		expect(got?.urlExp).toBeLessThanOrEqual(Date.now() + 900_000);
	});

	it('no match, a failure and a throw all resolve null (never-throw)', async () => {
		jbsou
			.mockResolvedValueOnce({ kind: 'nomatch' })
			.mockResolvedValueOnce({ kind: 'fail' })
			.mockRejectedValueOnce(new Error('boom'));
		for (let i = 0; i < 3; i++) await expect(resolveUrlOnEdge(MID, ARTIST, TITLE, live())).resolves.toBeNull();
	});

	it('an already-aborted signal and a blank mid cost nothing', async () => {
		const ac = new AbortController();
		ac.abort();
		expect(await resolveUrlOnEdge(MID, ARTIST, TITLE, ac.signal)).toBeNull();
		expect(await resolveUrlOnEdge('  ', ARTIST, TITLE, live())).toBeNull();
		expect(jbsou).not.toHaveBeenCalled();
	});
});
