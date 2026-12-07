import { describe, it, expect } from 'vitest';
import { pickLastfmImage, GREY_STAR_HASH } from './lastfm-image';

// coverage-burn-261207 — pickLastfmImage is a shared primitive (CLAUDE.md "Shared Primitives")
// serving /api/lastfm/info + /api/lastfm/discovery, and it carries a SECURITY control (the
// safeImageUrl host allowlist, CR-01). It had no direct test.

const host = 'https://lastfm.freetls.fastly.net/i/u';
const img = (size: string | undefined, file: string) => ({ size, '#text': `${host}/${size ?? 'x'}/${file}.png` });

describe('pickLastfmImage', () => {
	it('returns null for a non-array / empty input', () => {
		expect(pickLastfmImage(undefined)).toBeNull();
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect(pickLastfmImage({} as any)).toBeNull();
		expect(pickLastfmImage([])).toBeNull();
	});

	it('picks the largest labelled size regardless of array order', () => {
		const out = pickLastfmImage([img('mega', 'm'), img('small', 's'), img('extralarge', 'xl'), img('large', 'l')]);
		expect(out).toBe(`${host}/mega/m.png`);
	});

	it('size labels are case-insensitive; unknown/absent labels lose to any known one', () => {
		expect(pickLastfmImage([img('LARGE', 'l'), img('weird', 'w'), img(undefined, 'u')])).toBe(`${host}/LARGE/l.png`);
	});

	it('on a tie the LATER entry wins (Last.fm canonical order)', () => {
		expect(pickLastfmImage([img('large', 'first'), img('large', 'second')])).toBe(`${host}/large/second.png`);
	});

	it('never returns the grey-star placeholder (ENRICH-02), even when it is the largest', () => {
		const star = { size: 'mega', '#text': `${host}/300x300/${GREY_STAR_HASH}.png` };
		expect(pickLastfmImage([img('small', 's'), star])).toBe(`${host}/small/s.png`);
		expect(pickLastfmImage([star])).toBeNull();
	});

	it('rejects off-allowlist hosts, http:, and CSS-breaking URLs (CR-01)', () => {
		expect(pickLastfmImage([{ size: 'mega', '#text': 'https://evil.example.com/a.png' }])).toBeNull();
		expect(pickLastfmImage([{ size: 'mega', '#text': 'http://lastfm.freetls.fastly.net/a.png' }])).toBeNull();
		expect(pickLastfmImage([{ size: 'mega', '#text': `${host}/a.png");background:url(x` }])).toBeNull();
		// A bad mega does not shadow a good small.
		expect(
			pickLastfmImage([img('small', 'ok'), { size: 'mega', '#text': 'https://evil.example.com/a.png' }])
		).toBe(`${host}/small/ok.png`);
	});

	it('skips blank / whitespace / null entries', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect(pickLastfmImage([null as any, { size: 'mega', '#text': '   ' }, img('small', 's')])).toBe(`${host}/small/s.png`);
	});
});
