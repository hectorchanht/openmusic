import { afterEach, describe, expect, it, vi } from 'vitest';
import { isClip, secondsParam } from './clip';

const URL_ = 'https://m801.music.126.net/x/song.mp3';
const sized = (bytes: number | null, status = 200) =>
	vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status, headers: bytes ? { 'content-length': String(bytes) } : {} })));

afterEach(() => vi.unstubAllGlobals());

// Sizes measured on 2027-01-01.
describe('WHOLE-SONG-GATE isClip', () => {
	it('a 30 s clip of a 256 s song is a clip, with or without a known length', async () => {
		sized(481_115);
		expect(await isClip(URL_, 256)).toBe(true);
		expect(await isClip(URL_)).toBe(true);
	});

	it('the whole song is not, at 128 and at 320 kbit/s', async () => {
		for (const bytes of [4_096_879, 10_242_133]) {
			sized(bytes);
			expect(await isClip(URL_, 256)).toBe(false);
			expect(await isClip(URL_)).toBe(false);
		}
	});

	it('a song that really lasts 30 s is not', async () => {
		sized(481_115);
		expect(await isClip(URL_, 30)).toBe(false);
	});

	it('no readable size is no proof', async () => {
		sized(null);
		expect(await isClip(URL_, 256)).toBe(false);
		sized(200, 403);
		expect(await isClip(URL_, 256)).toBe(false);
		vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
		expect(await isClip(URL_, 256)).toBe(false);
	});
});

it('secondsParam keeps a sane number only', () => {
	expect(secondsParam('256.5')).toBe(256.5);
	for (const bad of [null, '', '0', '-3', 'abc', 'Infinity', '999999']) expect(secondsParam(bad)).toBeUndefined();
});
