import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// COVER-HEAL-GATE (failing-if-broken): the ruling of commit dd23546b (Hector 2026-11-21, "app-wide
// cover self-heal + TTL retry in the shared layer, current-track seeds tunnel through the canon").
// cover-heal.test.ts pins the heal service and the TUNNEL tests in player.svelte.test.ts pin the
// seeds. This file pins what those leave open: CoverArt really calls the service, a NEW surface or a
// NEW seed site cannot skip it, and all of them run in the deploy gate.
// The lists are exact: a new entry needs a reason, a stale one is deleted.
const h = vi.hoisted(() => ({ report: vi.fn(), unwatch: vi.fn(), watch: vi.fn() }));
vi.mock('$lib/services/cover-heal', () => ({ reportCoverFailure: h.report, watchCoverMiss: h.watch }));
vi.mock('$lib/services/cover-first-paint', () => ({
	firstPaintCover: (_id: unknown, url: string | null) => ({ url, hold: false }),
	healBeforePaint: vi.fn()
}));

import CoverArt from './CoverArt.svelte';
import { COVER_STALL_MS } from '$lib/services/cover-probe';

const SONG = { uid: 'netease:1', artist: 'Gareth.T', title: '玻璃' };
const URL_ = 'https://img.example.com/glass.jpg';

describe('COVER-HEAL-GATE: CoverArt hands dead and missing covers to the shared heal', () => {
	let host: HTMLElement;
	let app: ReturnType<typeof mount> | null = null;
	const render = (props: Record<string, unknown>) => {
		app = mount(CoverArt, { target: host, props });
		flushSync();
	};
	const close = () => {
		if (app) void unmount(app);
		app = null;
		flushSync();
	};

	beforeEach(() => {
		h.report.mockReset();
		h.unwatch.mockReset();
		h.watch.mockReset().mockReturnValue(h.unwatch);
		host = document.body.appendChild(document.createElement('div'));
	});
	afterEach(() => {
		close();
		host.remove();
	});

	it('a dead cover is reported once with its song and url, then watched for the retry', () => {
		render({ src: URL_, heal: SONG });
		expect(h.watch).not.toHaveBeenCalled(); // real art on screen: nothing to retry
		const imgs = [...host.querySelectorAll('img')];
		expect(imgs.length).toBeGreaterThan(0);
		for (const img of imgs) img.dispatchEvent(new Event('error')); // both layers fail
		flushSync();
		expect(h.report.mock.calls).toEqual([[SONG, URL_]]);
		expect(host.querySelector('img')).toBeNull();
		expect(h.watch.mock.calls).toEqual([[SONG]]);
	});

	it('a cover that never finishes loading (stall) is reported like a dead one', () => {
		vi.useFakeTimers();
		vi.stubGlobal('IntersectionObserver', undefined); // the watchdog then arms at once
		try {
			render({ src: URL_, heal: SONG });
			vi.advanceTimersByTime(COVER_STALL_MS - 1);
			expect(h.report).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(h.report.mock.calls).toEqual([[SONG, URL_]]);
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it('a missing cover is watched while on screen and unwatched when the tile leaves', () => {
		render({ src: null, heal: SONG });
		expect(h.watch.mock.calls).toEqual([[SONG]]);
		expect(h.unwatch).not.toHaveBeenCalled();
		close();
		expect(h.unwatch).toHaveBeenCalledTimes(1);
	});
});

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const svelteFiles = readdirSync(resolve(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' })
	.filter((f) => f.endsWith('.svelte'))
	.map((f) => join('src', f))
	.sort();
/** The attributes of a tag opening at `i`, up to its `>` outside any `{...}` expression. */
const tagAt = (s: string, i: number) => {
	let depth = 0;
	for (let j = i; j < s.length; j++) {
		if (s[j] === '{') depth++;
		else if (s[j] === '}') depth--;
		else if (s[j] === '>' && depth === 0) return s.slice(i, j + 1);
	}
	return s.slice(i);
};
/** `<file>: <src expression>` for every `<name ...>` tag that `keep` accepts. */
const tags = (name: string, keep: (tag: string, before: string) => boolean) =>
	svelteFiles.flatMap((f) => {
		const s = read(f).replace(/<!--[\s\S]*?-->/g, '');
		return [...s.matchAll(new RegExp(`<${name}(?=\\s)`, 'g'))]
			.map((m) => ({ tag: tagAt(s, m.index), before: s.slice(0, m.index) }))
			.filter(({ tag, before }) => keep(tag, before))
			.map(({ tag }) => `${f.replace(/^src\//, '')}: ${tag.match(/\ssrc=\{([\w.]*)/)?.[1] ?? '(static)'}`);
	});

// Album, artist-list and playlist art, and the cover picker's candidates: no single song to heal.
const NOT_A_SONG = [
	'lib/components/TrackMenu.svelte: sizedCover',
	'lib/components/VoiceSheet.svelte: listCover',
	'routes/(app)/+page.svelte: a.image',
	'routes/(app)/+page.svelte: a.image',
	'routes/(app)/album/[name]/+page.svelte: heroImg',
	'routes/(app)/artist/[name]/+page.svelte: al.image',
	'routes/(app)/artist/[name]/albums/+page.svelte: al.image',
	'routes/(app)/charts/shelf/[kind]/[id]/+page.svelte: a.image'
];
// Artist photos (CompactRow's raw <img> is its round artist variant), book series, flags, screenshots.
const RAW_IMG = [
	'lib/components/CompactRow.svelte: effectiveCover',
	'routes/(app)/+page.svelte: (static)',
	'routes/(app)/+page.svelte: cover',
	'routes/(app)/+page.svelte: a.image',
	'routes/(app)/+page.svelte: s.cover',
	'routes/(app)/+page.svelte: artistCover',
	'routes/(app)/+page.svelte: r.img',
	'routes/(app)/+page.svelte: artistCover',
	'routes/(app)/charts/fans/+page.svelte: a.image',
	'routes/(app)/free/+page.svelte: s.src',
	'routes/(app)/search/+page.svelte: tile.image'
];
const UNWATCHED = [
	'routes/(app)/+page.svelte: art',
	'routes/(app)/+page.svelte: tileCover',
	'routes/(app)/+page.svelte: tileCover',
	'routes/(app)/+page.svelte: rowCover',
	'routes/(app)/+page.svelte: rowCover',
	'routes/(app)/settings/downloads/+page.svelte: e.cover',
	'routes/tv/+page.svelte: tr.cover'
];
// Each one reaches both cache layers (tunnelSeedCover, writeCoverBoth, or the search it awaited writes
// them itself) or shows art that must not go there: a pin, a crowd pick, a full-size data: url.
const SEED_SITES = [
	'adoptCover',
	'armTrack',
	'enrichFromLocalFile',
	'healCover',
	'healCover',
	'play',
	'play',
	'play',
	'preferItunesOverNetease',
	'resolveCoverAsync',
	'restore',
	'restore'
];

describe('COVER-HEAL-GATE: no surface skips the shared heal', () => {
	it('every CoverArt names its song (heal or song), except art that belongs to no single song', () => {
		expect(tags('CoverArt', (t) => !/\s(heal|song)=\{/.test(t))).toEqual(NOT_A_SONG);
	});

	it('no new raw <img> paints a cover outside CoverArt', () => {
		expect(tags('img', () => true).filter((x) => !x.startsWith('lib/components/CoverArt.svelte'))).toEqual(RAW_IMG);
	});

	it('KNOWN GAP: these tiles mount CoverArt only when they have a cover, so a missing one is not watched', () => {
		// A dead cover still heals here. Delete an entry when its {#if} goes.
		expect(tags('CoverArt', (t, before) => /\sheal=\{/.test(t) && /\{#if [^{}]*\}(<span[^>]*>)?\s*$/.test(before))).toEqual(UNWATCHED);
	});
});

describe('COVER-HEAL-GATE: current-track seeds go through the tunnel', () => {
	const code = read('src/lib/stores/player.svelte.ts').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
	const members = (re: RegExp) => {
		let member = '';
		const out: string[] = [];
		for (const l of code) {
			const m = l.match(/^\t(?:(?:private|public|static|async|get|set)\s+)*(\w+)\s*(?:<[^>]*>)?\(/);
			if (m) member = m[1];
			if (re.test(l)) out.push(member);
		}
		return out.sort();
	};

	it('play(), restore() and armTrack() all call tunnelSeedCover', () => {
		expect(members(/this\.tunnelSeedCover\(/)).toEqual(['armTrack', 'play', 'restore']);
	});

	it('no new place sets the shown cover without a decision about the shared cache', () => {
		expect(members(/this\.resolvedCover\s*=(?!=)/)).toEqual(SEED_SITES);
	});
});

it('COVER-HEAL-GATE: these tests run in the deploy gate (package.json test:gate)', () => {
	const gate: string = JSON.parse(read('package.json')).scripts['test:gate'];
	expect(gate.match(/-t '([^']+)'/)![1].split('|')).toEqual(expect.arrayContaining(['COVER-HEAL-GATE', 'TUNNEL']));
	for (const f of ['src/lib/components/cover-heal-gate.dom.test.ts', 'src/lib/services/cover-heal.test.ts', 'src/lib/stores/player.svelte.test.ts']) {
		expect(gate.split(/\s+/)).toContain(f);
	}
	expect(read('src/lib/services/cover-heal.test.ts').match(/^describe\('(?!COVER-HEAL-GATE)/gm)).toBeNull();
});
