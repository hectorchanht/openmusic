// openmusic-download-centre — addendum 2 seam ("one song, two contradictory states", 季候風):
// NowPlaying's transport ✓ and the queue card's red error disagreed about the SAME song because the
// surfaces read separate download records. These tests fail if that can silently come back:
//   1. the pure rule (songDownloadState) is total and deterministic;
//   2. the real store answers every surface — rows, NowPlaying, queue cards, TrackMenu AND the
//      centre — with the same state for the 季候風 case;
//   3. structurally, every surface reads only THE reader; no surface reads a raw download record.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import { songDownloadState } from './download-state';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// Settle waits / deadlines run on setTimeout; run those virtually so full-run load cannot push a
// test past the 5 s budget.
useAutoAdvancingTimers();

const lib = vi.hoisted(() => ({
	records: [] as { uid: string; source: string }[],
	unavailable: new Set<string>()
}));
const attempt = vi.hoisted(() => ({ result: 'failed' as string }));

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/stores/library.svelte', () => ({
	library: {
		isDownloadedForCurrentSource: (t: { uid: string; source: string } | null) =>
			!!t && lib.records.some((r) => r.uid === t.uid && r.source === t.source),
		isUnavailable: (uid: string) => lib.unavailable.has(uid)
	}
}));
vi.mock('$lib/stores/names.svelte', () => ({ names: { dnTitle: (s: string) => s, dnArtist: (s: string) => s } }));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: { downloadQuality: '320' } }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
vi.mock('$lib/stores/player.svelte', () => ({ player: { adoptDownloadedCurrent: async () => false } }));
vi.mock('$lib/services/download-track', () => ({ downloadTrack: vi.fn(async () => attempt.result) }));
vi.mock('$lib/services/variants', () => ({ fetchVariants: async () => [], versionsIncludingOwn: (t: Track) => [t] }));
vi.mock('$lib/services/download-probe', () => ({ probeDownload: async () => ({ track: null }) }));

const { downloads } = await import('$lib/stores/downloads.svelte');

const jihoufeng = { uid: 'qq:jhf', source: 'qq', songid: 'jhf', title: '季候風', artist: '王菲', quality: '320k' } as unknown as Track;

const settle = async () => {
	for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
	await new Promise((r) => setTimeout(r, 250)); // past the store's repaint throttle
};

afterEach(() => vi.restoreAllMocks());

describe('songDownloadState — the one rule (total + deterministic)', () => {
	const jobs = [null, 'queued', 'downloading', 'retrying', 'done', 'failed', 'cancelled'] as const;
	it('in-flight beats everything; a good file beats a stale failed job', () => {
		for (const job of jobs) {
			for (const downloaded of [false, true]) {
				for (const unavailable of [false, true]) {
					const st = songDownloadState({ job, downloaded, unavailable });
					if (job === 'queued' || job === 'downloading' || job === 'retrying') expect(st).toBe('busy');
					else if (downloaded && !unavailable) expect(st).toBe('downloaded');
					else if (downloaded || job === 'failed') expect(st).toBe('unavailable');
					else expect(st).toBe('idle');
				}
			}
		}
	});
});

describe('季候風 — every surface shows the SAME state at all times (store-level)', () => {
	beforeEach(() => {
		lib.records = [];
		lib.unavailable = new Set();
		downloads.clearFinished();
		// Zero the ladder's full-jitter backoff so this file stays light on wall-clock (it shares
		// workers with timing-sensitive suites).
		vi.spyOn(Math, 'random').mockReturnValue(0);
	});

	it('a failed job whose song plays from a good file reads downloaded on every surface, centre included', async () => {
		attempt.result = 'failed';
		const p = downloads.enqueue(jihoufeng);
		await settle();
		// ladder exhausted (no donors in this harness) → failed everywhere
		await p;
		await settle();
		const job = downloads.jobFor(jihoufeng)!;
		expect(downloads.stateFor(jihoufeng)).toBe('unavailable');
		expect(downloads.centreState(job)).toBe('failed');

		// The song's file lands by another path (a twin heal, the player repair) — the old bug kept
		// the red on one surface while another showed ✓. Now every read flips together.
		lib.records = [{ uid: 'qq:jhf', source: 'qq' }];
		expect(downloads.stateFor(jihoufeng)).toBe('downloaded');
		expect(downloads.centreState(job)).toBe('done');
	});

	it('a record marked unavailable reads as failure on the row AND in the centre — never ✓ on one of them', async () => {
		attempt.result = 'saved';
		await downloads.enqueue(jihoufeng);
		await settle();
		lib.records = [{ uid: 'qq:jhf', source: 'qq' }];
		lib.unavailable = new Set(['qq:jhf']); // the file would not read at last play
		const job = downloads.jobFor(jihoufeng)!;
		expect(downloads.stateFor(jihoufeng)).toBe('unavailable');
		expect(downloads.centreState(job)).toBe('failed');
	});

	it('a downloaded song never gets a second job (disable-don\'t-warn)', async () => {
		lib.records = [{ uid: 'qq:jhf', source: 'qq' }];
		expect(await downloads.enqueue(jihoufeng)).toBe('saved');
		expect(downloads.jobFor(jihoufeng)).toBeNull();
	});
});

describe('every download surface reads THE one reader (structural seam)', () => {
	const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
	const SURFACES = {
		'DownloadControl.svelte': 'downloads.stateFor(', // NowPlaying's transport row mounts this
		'RowBadges.svelte': 'downloads.stateFor(', // track rows + Up Next queue cards (CompactRow/SongRow)
		'SongRow.svelte': 'downloads.isBusy(',
		'TrackMenu.svelte': 'downloads.stateFor(',
		'DownloadCentre.svelte': 'downloads.centreState('
	} as const;

	for (const [file, reader] of Object.entries(SURFACES)) {
		it(`${file} reads ${reader}… and no raw download record`, () => {
			const src = read(`./${file}`);
			expect(src).toContain(reader);
			expect(src).not.toMatch(/library\.(downloading|downloadProgress|isUnavailable\()/);
		});
	}

	it('NowPlaying shows download state only through DownloadControl (no private read)', () => {
		const np = read('./NowPlaying.svelte');
		expect(np).toContain('<DownloadControl');
		expect(np).not.toMatch(/library\.(downloading|downloadProgress|isUnavailable\()/);
	});
});

describe('monitor visibility rule is wired (idle = not mounted)', () => {
	const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
	it('the layout mounts DownloadMonitor only behind downloads.visible (= conductor.monitorVisible)', () => {
		const layout = read('../../routes/(app)/+layout.svelte');
		expect(layout).toMatch(/\{#if downloads\.visible && !carMode\.active\}\s*<DownloadMonitor/);
		const store = read('../stores/downloads.svelte.ts');
		expect(store).toContain('visible = $derived(monitorVisible(this.jobs))');
	});

	it('the real store: hidden when idle, visible while a job is in flight', async () => {
		lib.records = [];
		downloads.clearFinished();
		expect(downloads.visible).toBe(false);
		attempt.result = 'saved';
		const p = downloads.enqueue({ ...jihoufeng, uid: 'qq:vis' } as Track);
		expect(downloads.visible).toBe(true);
		await p;
		await settle();
		expect(downloads.visible).toBe(false); // done alone = idle → hidden
	});
});
