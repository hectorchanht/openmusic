// openmusic-tubehaus-resolver — daily doctor verdicts. Brief (g): "全鏈死" (red) and "死咗一隻腳"
// (yellow) must read apart; a green total over a dead leg is never green.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { classify, legState, ticketMarkdown, type LegResult } from './yt-doctor';
import { PLAYER_URL, SEARCH_URL, WEB_REMIX_KEY } from '$lib/proxy/ytmusic-innertube';

const ok = (videoId = 'v1') => ({ videoId, ok: true, bytes: 2_097_152 });
const fail = (videoId = 'v1', error = 'LOGIN_REQUIRED: Sign in to confirm you are not a bot') => ({ videoId, ok: false, error });
const leg = (name: LegResult['leg'], samples: LegResult['samples'], probed = true): LegResult => ({ leg: name, probed, samples });

describe('yt-doctor classify', () => {
	it('green only when every leg answered every sample', () => {
		const v = classify([leg('search', [ok()]), leg('visionos', [ok(), ok()]), leg('tubehaus', [ok(), ok()]), leg('edge', [ok()])]);
		expect(v.level).toBe('green');
	});

	it('one dead stream leg while the other plays → YELLOW (one foot gone), never green', () => {
		const v = classify([leg('search', [ok()]), leg('visionos', [fail(), fail()]), leg('tubehaus', [ok(), ok()]), leg('edge', [ok()])]);
		expect(v.level).toBe('yellow');
		expect(v.dead).toEqual(['visionos']);
		expect(v.headline).toMatch(/dead leg: visionos.*covered by tubehaus/);
	});

	it('the TubeHaus leg dying alone is also YELLOW', () => {
		const v = classify([leg('visionos', [ok()]), leg('tubehaus', [fail()]), leg('edge', [ok()])]);
		expect(v.level).toBe('yellow');
		expect(v.dead).toEqual(['tubehaus']);
	});

	it('every stream leg dead → RED (whole chain)', () => {
		const v = classify([leg('visionos', [fail(), fail()]), leg('tubehaus', [fail(), fail()]), leg('edge', [ok()])]);
		expect(v.level).toBe('red');
	});

	it('the live production chain failing every sample → RED even if the Mac-side legs play', () => {
		const v = classify([leg('visionos', [ok()]), leg('tubehaus', [ok()]), leg('edge', [fail('a'), fail('b')])]);
		expect(v.level).toBe('red');
		expect(v.headline).toMatch(/production chain/);
	});

	it('a flaky leg (some samples fail) is YELLOW, not green and not red', () => {
		const v = classify([leg('visionos', [ok('a'), fail('b')]), leg('tubehaus', [ok()]), leg('edge', [ok()])]);
		expect(v.level).toBe('yellow');
		expect(v.flaky).toEqual(['visionos']);
	});

	it('an unprobed leg is skipped, never counted dead', () => {
		expect(legState(leg('tubehaus', [], false))).toBe('skipped');
		const v = classify([leg('visionos', [ok()]), leg('tubehaus', [], false), leg('edge', [ok()])]);
		expect(v.level).toBe('green');
	});
});

describe('yt-doctor ticket', () => {
	it('names the leg, the sample and the upstream error text, and carries the config-only fix', () => {
		const legs = [leg('visionos', [fail('JGwWNGJdvx8', 'player HTTP 404')]), leg('tubehaus', [ok()])];
		const md = ticketMarkdown(classify(legs), legs, '2026-12-06T10:00:00Z', {
			row: { clientName: 'VISIONOS', clientVersion: '1.02' },
			tried: [{ client: 'VISIONOS 1.02', ok: true }]
		});
		expect(md).toMatch(/YELLOW/);
		expect(md).toMatch(/visionos — dead/);
		expect(md).toMatch(/FAIL JGwWNGJdvx8 .*player HTTP 404/);
		expect(md).toMatch(/yt-clients\.json/);
		expect(md).toMatch(/"clientVersion": "1\.02"/);
	});
});

describe('yt-doctor script mirrors the shared InnerTube constants', () => {
	it('key / player / search URLs in scripts/yt-doctor.mjs equal ytmusic-innertube.ts', () => {
		const src = readFileSync(new URL('../../../scripts/yt-doctor.mjs', import.meta.url), 'utf8');
		expect(src).toContain(`const WEB_REMIX_KEY = '${WEB_REMIX_KEY}'`);
		expect(PLAYER_URL).toBe('https://www.youtube.com/youtubei/v1/player?prettyPrint=false&key=' + WEB_REMIX_KEY);
		expect(SEARCH_URL).toBe('https://music.youtube.com/youtubei/v1/search?prettyPrint=false&key=' + WEB_REMIX_KEY);
		expect(src).toContain("'https://www.youtube.com/youtubei/v1/player?prettyPrint=false&key=' + WEB_REMIX_KEY");
		expect(src).toContain("'https://music.youtube.com/youtubei/v1/search?prettyPrint=false&key=' + WEB_REMIX_KEY");
	});
});
