// openmusic-tubehaus-resolver — daily doctor verdicts. Brief (g): "全鏈死" (red) and "死咗一隻腳"
// (yellow) must read apart; a green total over a dead leg is never green.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { classify, diagnoseTubehausDown, firewallAppPath, legState, needsSettle, settleLeg, SETTLE_MS, ticketMarkdown, ticketTarget, type LegResult, type TubehausHostFacts } from './yt-doctor';
import { PLAYER_URL, SEARCH_URL } from '$lib/proxy/ytmusic-innertube';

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

describe('yt-doctor ticket — edge egress 403 is the same TubeHaus gate (RED 2026-12-17)', () => {
	// Verbatim from the 2026-12-17 run: VISIONOS resolved on the edge, googlevideo refused the bytes.
	const err403 = 'HTTP 403 tubehaus=unconfigured (and 1st: HTTP 403 tubehaus=unconfigured)';
	const legs403 = () => [
		leg('search', [ok('q')]),
		leg('visionos', [ok('a'), ok('b'), ok('c')]),
		leg('tubehaus', [ok('a'), ok('b'), ok('c')]),
		leg('edge', ['a', 'b', 'c'].map((id) => ({ ...fail(id, err403), via: 'visionos' })))
	];

	it('names the TubeHaus gate with a GATE line, never just "look at the failing leg"', () => {
		const legs = legs403();
		const md = ticketMarkdown(classify(legs), legs, '2026-12-17T15:17:06Z', null);
		expect(md).toMatch(/RED/);
		expect(md).toMatch(/^> GATE: OpenMusic TubeHaus production host/m);
		expect(md).toMatch(/TUBEHAUS_BASE_URL/);
		expect(md).toMatch(/googlevideo 403/);
		expect(md).not.toMatch(/Look at the failing leg above/);
	});

	it('files a gate-held RED to parked/ under one stable name (no daily pending ticket)', () => {
		const legs = legs403();
		const t = ticketTarget(classify(legs), legs, '2026-12-17');
		expect(t).toEqual({ column: 'parked', name: 'openmusic-yt-doctor-tubehaus-gate.md', gated: true });
		const bot = 'HTTP 503 LOGIN_REQUIRED Sign in to confirm you?re not a bot tubehaus=unconfigured';
		const legsBot = [leg('edge', [fail('a', bot), fail('b', bot)])];
		expect(ticketTarget(classify(legsBot), legsBot, '2026-12-18').column).toBe('parked');
	});

	it('edge 403 with TubeHaus configured (tier down / other) stays a daily pending ticket, no GATE line', () => {
		const e = 'HTTP 403 tubehaus=error';
		const legs = [leg('edge', [fail('a', e), fail('b', e)])];
		const v = classify(legs);
		expect(ticketTarget(v, legs, '2026-12-17')).toEqual({ column: 'pending', name: 'openmusic-yt-doctor-red-2026-12-17.md', gated: false });
		expect(ticketMarkdown(v, legs, '2026-12-17T00:00:00Z', null)).not.toMatch(/> GATE/);
	});

	it('a 502 with tubehaus=unconfigured is not an egress refusal → not gated', () => {
		const e = 'HTTP 502 tubehaus=unconfigured';
		const legs = [leg('edge', [fail('a', e), fail('b', e)])];
		expect(ticketTarget(classify(legs), legs, '2026-12-17').column).toBe('pending');
	});

	it('a YELLOW from a dead visionos leg stays a daily pending ticket', () => {
		const legs = [leg('visionos', [fail('a', 'googlevideo HTTP 403')]), leg('tubehaus', [ok()]), leg('edge', [ok()])];
		expect(ticketTarget(classify(legs), legs, '2026-12-17').column).toBe('pending');
	});

	it('a flaky edge on the same 403 gate (YELLOW 2026-12-17, 2/3 fail) is the gate too → parked', () => {
		const legs = legs403();
		legs[3].samples[2] = { ...ok('c'), via: 'visionos' };
		const v = classify(legs);
		expect(v.level).toBe('yellow');
		expect(ticketTarget(v, legs, '2026-12-17').column).toBe('parked');
		expect(ticketMarkdown(v, legs, '2026-12-17T15:19:00Z', null)).toMatch(/^> GATE: /m);
	});

	it('a flaky edge while another leg is also failing is not blamed on the gate', () => {
		const legs = legs403();
		legs[3].samples[2] = { ...ok('c'), via: 'visionos' };
		legs[2] = leg('tubehaus', [fail('a', 'HTTP 500')]);
		expect(ticketTarget(classify(legs), legs, '2026-12-17').column).toBe('pending');
	});
});

describe('yt-doctor settle re-probe — a googlevideo burst is not a dead leg (YELLOW 2026-12-19)', () => {
	const burst = 'googlevideo HTTP 403 (and 1st: googlevideo HTTP 403)';
	const first = leg('visionos', [fail('a', burst), fail('b', burst), fail('c', burst)]);

	it('a dead visionos leg is re-probed before it counts; a live one is not', () => {
		expect(needsSettle(classify([first, leg('tubehaus', [ok()])]))).toBe(true);
		expect(needsSettle(classify([leg('visionos', [ok()]), leg('tubehaus', [ok()])]))).toBe(false);
		expect(SETTLE_MS).toBeGreaterThanOrEqual(60_000);
	});

	it('re-probe streams → leg ok, GREEN, and the burst stays on record per sample and in the note', () => {
		const settled = settleLeg(first, leg('visionos', [ok('a'), ok('b'), ok('c')]), SETTLE_MS);
		expect(legState(settled)).toBe('ok');
		expect(classify([settled, leg('tubehaus', [ok()])]).level).toBe('green');
		for (const s of settled.samples) expect(s.via).toMatch(/settled 90s; 1st: googlevideo HTTP 403/);
		expect(settled.note).toMatch(/1st run 3\/3 FAIL/);
	});

	it('re-probe still fails → still dead, YELLOW, both errors quoted (no silent breakage)', () => {
		const settled = settleLeg(first, leg('visionos', [fail('a', 'player HTTP 404'), fail('b', 'player HTTP 404'), fail('c', 'player HTTP 404')]), SETTLE_MS);
		expect(legState(settled)).toBe('dead');
		expect(classify([settled, leg('tubehaus', [ok()])]).level).toBe('yellow');
		expect(settled.samples[0].error).toMatch(/player HTTP 404 \(and 90s before: googlevideo HTTP 403/);
	});

	it('the live script settles the visionos leg before classifying for the repair probe', () => {
		const src = readFileSync(new URL('../../../scripts/yt-doctor.mjs', import.meta.url), 'utf8');
		const settle = src.indexOf('settleLeg(legs[i], await legVisionos()');
		expect(settle).toBeGreaterThan(0);
		expect(src.indexOf('await repairProbe()')).toBeGreaterThan(settle);
	});

	it('partial recovery → flaky, still YELLOW', () => {
		const settled = settleLeg(first, leg('visionos', [ok('a'), fail('b', 'googlevideo HTTP 403'), ok('c')]), SETTLE_MS);
		expect(legState(settled)).toBe('flaky');
		expect(classify([settled, leg('tubehaus', [ok()])]).level).toBe('yellow');
	});
});

describe('yt-doctor names a host-side TubeHaus outage, never a bare `fetch failed` (YELLOW 2026-12-21)', () => {
	const PY_NEW = '/opt/homebrew/Cellar/python@3.15/3.15.3/Frameworks/Python.framework/Versions/3.15/Resources/Python.app';
	const PY_OLD = '/opt/homebrew/Cellar/python@3.15/3.15.0/Frameworks/Python.framework/Versions/3.15/Resources/Python.app';
	const facts = (over: Partial<TubehausHostFacts> = {}): TubehausHostFacts => ({
		port: 3010,
		listener: { pid: 43120, exe: PY_NEW + '/Contents/MacOS/Python', exeExists: true },
		firewallOn: true,
		firewallApps: [PY_OLD, '/usr/bin/python3'],
		...over
	});
	it('keys a framework Python under its .app bundle, a plain binary under itself', () => {
		expect(firewallAppPath(PY_NEW + '/Contents/MacOS/Python')).toBe(PY_NEW);
		expect(firewallAppPath('/usr/bin/python3')).toBe('/usr/bin/python3');
	});
	it('a brew-upgraded interpreter the firewall does not list is the cause (the 2026-12-21 outage)', () => {
		const c = diagnoseTubehausDown(facts());
		expect(c).toMatch(/^cause: the macOS Application Firewall does not list .*3\.15\.3.*Python\.app \(pid 43120\)/);
		expect(c).toContain('/usr/bin/python3');
	});
	it('a deleted binary, and a job that is not listening, are named too', () => {
		expect(diagnoseTubehausDown(facts({ listener: { pid: 58376, exe: PY_OLD + '/Contents/MacOS/Python', exeExists: false } }))).toMatch(/no longer exists on disk/);
		expect(diagnoseTubehausDown(facts({ listener: null }))).toMatch(/nothing listens on :3010 .*lol\.openmusic\.tubehaus/);
	});
	it('says nothing when the host looks fine (allowed interpreter, or firewall off)', () => {
		expect(diagnoseTubehausDown(facts({ listener: { pid: 1, exe: '/usr/bin/python3', exeExists: true } }))).toBe('');
		expect(diagnoseTubehausDown(facts({ firewallOn: false }))).toBe('');
	});
	it("the ticket's What to do carries the cause from the tubehaus note", () => {
		const th: LegResult = { ...leg('tubehaus', [fail('a', 'fetch failed'), fail('b', 'fetch failed')]), note: 'health unreachable: fetch failed; ' + diagnoseTubehausDown(facts()) };
		const legs = [leg('visionos', [ok('a'), ok('b')]), th, leg('edge', [ok('a'), ok('b')])];
		const md = ticketMarkdown(classify(legs), legs, '2026-12-21T15:17:04.547Z', null);
		expect(md).toMatch(/## What to do\nTubeHaus is down on the doctor's own host — cause: the macOS Application Firewall/);
		expect(md).not.toMatch(/Look at the failing leg above/);
	});
	it('the live script diagnoses the host when TubeHaus health does not answer', () => {
		const src = readFileSync(new URL('../../../scripts/yt-doctor.mjs', import.meta.url), 'utf8');
		const unreachable = src.indexOf("note = 'health unreachable: '");
		expect(unreachable).toBeGreaterThan(0);
		const diag = src.indexOf('diagnoseTubehausDown(facts)', unreachable);
		expect(diag).toBeGreaterThan(unreachable);
		expect(diag - unreachable).toBeLessThan(300);
		expect(src).toMatch(/function tubehausHostFacts\(\)[\s\S]*socketfilterfw[\s\S]*--listapps/);
	});
});

describe('yt-doctor script mirrors the shared InnerTube constants', () => {
	it('the search leg samples several queries, so one lucky answer cannot hide an outage', () => {
		const src = readFileSync(new URL('../../../scripts/yt-doctor.mjs', import.meta.url), 'utf8');
		const names = src.match(/const SEARCH_NAMES = \[(.*?)\]/)?.[1].split(',') ?? [];
		expect(names.length).toBeGreaterThanOrEqual(6);
		expect(src).toMatch(/SEARCH_NAMES\.slice\([^)]*\)\.map\(sample\)/);
		expect(classify([leg('search', [ok('q=a'), fail('q=b'), fail('q=c')]), leg('edge', [ok()])]).level).toBe('yellow');
	});

	it('player / search URLs in scripts/yt-doctor.mjs equal ytmusic-innertube.ts', () => {
		const src = readFileSync(new URL('../../../scripts/yt-doctor.mjs', import.meta.url), 'utf8');
		expect(PLAYER_URL).toBe('https://www.youtube.com/youtubei/v1/player?prettyPrint=false');
		expect(SEARCH_URL).toBe('https://music.youtube.com/youtubei/v1/search?prettyPrint=false');
		expect(src).toContain(`'${PLAYER_URL}'`);
		expect(src).toContain(`'${SEARCH_URL}'`);
	});
});
