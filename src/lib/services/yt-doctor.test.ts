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

describe('yt-doctor ticket — no no-op fixes, name the real cause (RED 2026-12-16)', () => {
	const player = { clientName: 'VISIONOS', clientVersion: '1.02', deviceModel: 'RealityDevice17,1' };

	it('repair row identical to the current player → transient, never "set player to <the same row>"', () => {
		const legs = [leg('visionos', [fail('JGwWNGJdvx8', 'googlevideo HTTP 403')]), leg('tubehaus', [ok()])];
		const md = ticketMarkdown(classify(legs), legs, '2026-12-16T15:17:07Z', {
			row: { ...player },
			current: { deviceModel: 'RealityDevice17,1', clientVersion: '1.02', clientName: 'VISIONOS' },
			tried: [{ client: 'VISIONOS 1.02', ok: true }]
		});
		expect(md).not.toMatch(/Config-only fix: set `player`/);
		expect(md).toMatch(/current `player` row streams again/);
		expect(md).toMatch(/no config change/i);
	});

	it('a different repair row still carries the config-only fix', () => {
		const legs = [leg('visionos', [fail('v', 'player HTTP 404')]), leg('tubehaus', [ok()])];
		const md = ticketMarkdown(classify(legs), legs, '2026-12-16T15:17:07Z', {
			row: { clientName: 'IOS_PRODUCER', clientVersion: '0.147.945' },
			current: player,
			tried: [{ client: 'IOS_PRODUCER 0.147.945', ok: true }]
		});
		expect(md).toMatch(/Config-only fix: set `player`/);
		expect(md).toMatch(/IOS_PRODUCER/);
	});

	it('edge dead + bot gate + tubehaus=unconfigured → names the switched-off TubeHaus tier and its human gate', () => {
		const err = 'HTTP 503 LOGIN_REQUIRED Sign in to confirm you?re not a bot tubehaus=unconfigured';
		const legs = [leg('visionos', [ok()]), leg('tubehaus', [ok()]), leg('edge', [fail('a', err), fail('b', err)])];
		const md = ticketMarkdown(classify(legs), legs, '2026-12-16T15:17:07Z', null);
		expect(md).toMatch(/RED/);
		expect(md).toMatch(/TUBEHAUS_BASE_URL/);
		expect(md).toMatch(/HUMAN-GATES/);
		expect(md).toMatch(/bot gate/i);
	});

	it('edge dead for another reason → no TubeHaus-gate claim', () => {
		const legs = [leg('edge', [fail('a', 'HTTP 502 tubehaus=down'), fail('b', 'HTTP 502 tubehaus=down')])];
		const md = ticketMarkdown(classify(legs), legs, '2026-12-16T15:17:07Z', null);
		expect(md).not.toMatch(/HUMAN-GATES/);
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
