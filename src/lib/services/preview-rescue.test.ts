// PREVIEW-RESCUE-GATE (Hector 2026-11-19, canon H7): the judgement. The name walk and every source
// are real; only the sources' network answers are stubbed.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { findFullVersion, isCutSuspect } from './preview-rescue';
import { isJunkTitle, junklessTitle } from './song-variant';
import { __clearSearchCache } from './catalog';
import { warmScript } from './zh-convert';
import { SOURCES } from '$lib/sources/registry';
import { makeUid, type SourceId, type Track } from '$lib/sources/types';

vi.mock('$lib/services/resolve-cache-client', () => ({
	readResolveCache: vi.fn(async () => null),
	registerServedResolve: vi.fn(),
	reportDeadUrl: vi.fn()
}));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: vi.fn() }));
vi.mock('$lib/services/lyrics-ovh', () => ({ lyricsOvhLrc: vi.fn(async () => null) }));

const TITLE = '永不失聯的愛';
function mk(source: SourceId, songid: string, title = TITLE, duration?: number, artist = '周興哲'): Track {
	return {
		uid: makeUid(source, songid), source, songid, title, artist, album: '', cover: null,
		audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null,
		qualityLabel: null, keyword: 'x', displayIndex: 1, duration
	};
}
const playing = (t: Track): Track => ({ ...t, audioUrl: `https://cdn/${t.songid}.mp3`, detailsLoaded: true, lrc: '[00:01]x' });

/** Search rows per source; qq learns its length at resolve, as it does live. */
function stub(rows: Partial<Record<SourceId, Track[]>>, qqLength: Record<string, number> = {}) {
	for (const id of Object.keys(SOURCES) as SourceId[]) {
		vi.spyOn(SOURCES[id], 'search').mockResolvedValue(rows[id] ?? []);
		vi.spyOn(SOURCES[id], 'resolve').mockImplementation(async (t: Track) => ({ ...playing(t), duration: qqLength[t.songid] ?? t.duration }));
	}
}
const searched = () => (Object.keys(SOURCES) as SourceId[]).some((id) => vi.mocked(SOURCES[id].search).mock.calls.length > 0);
const preview = () => playing(mk('qq', 'preview', TITLE, 60));

beforeAll(() => warmScript('zh-Hans'));
beforeEach(() => stub({}));
afterEach(() => {
	__clearSearchCache();
	vi.restoreAllMocks();
});

describe('PREVIEW-RESCUE-GATE findFullVersion', () => {
	it('the reported case: a 60 s qq preview becomes the 258 s cut on kuwo', async () => {
		stub({ kuwo: [mk('kuwo', 'full', '永不失联的爱', 258, 'Eric周兴哲')] });
		expect((await findFullVersion(preview()))?.uid).toBe('kuwo:full');
	});

	it('the full cut may sit on the same source under another id', async () => {
		stub({ qq: [mk('qq', 'preview'), mk('qq', 'full')] }, { preview: 60, full: 258 });
		expect((await findFullVersion(preview()))?.uid).toBe('qq:full');
	});

	it('another 60 s file found first does not hide the full cut', async () => {
		stub({ kuwo: [mk('kuwo', 'clip', TITLE, 60)], kugou: [mk('kugou', 'full', TITLE, 258)] });
		expect((await findFullVersion(preview()))?.uid).toBe('kugou:full');
	});

	it('a one-minute song stays: every source agrees on the length', async () => {
		stub({ kuwo: [mk('kuwo', 'a', TITLE, 62)], kugou: [mk('kugou', 'b', TITLE, 58)] });
		expect(await findFullVersion(preview())).toBeNull();
	});

	it('a cover by someone else is never the full version', async () => {
		stub({ kuwo: [mk('kuwo', 'cover', TITLE, 258, '單依純')] });
		expect(await findFullVersion(preview())).toBeNull();
	});

	it('a ringtone cut becomes the song, asked for by its plain title', async () => {
		stub({ kuwo: [mk('kuwo', 'full', TITLE, 258)] });
		const ring = playing(mk('kugou', 'ring', `${TITLE}（48秒鈴聲版）`));
		expect((await findFullVersion(ring))?.uid).toBe('kuwo:full');
		expect(vi.mocked(SOURCES.kuwo.search).mock.calls[0][0]).not.toMatch(/鈴聲|铃声/);
	});

	it('junk never replaces junk', async () => {
		stub({ kuwo: [mk('kuwo', 'surround', `${TITLE}（環繞版）`, 258)] });
		expect(await findFullVersion(playing(mk('kugou', 'ring', `${TITLE}（鈴聲版）`)))).toBeNull();
	});

	it('ordinary plays, picked versions and device files cost no search', async () => {
		const deviceFile = { ...preview(), uid: 'device:abc' };
		for (const t of [playing(mk('qq', 'x', TITLE, 258)), playing(mk('kuwo', 'x')), { ...preview(), explicitVersion: true }, deviceFile]) {
			expect(isCutSuspect(t)).toBe(false);
			expect(await findFullVersion(t)).toBeNull();
		}
		expect(searched()).toBe(false);
	});
});

describe('PREVIEW-RESCUE-GATE junk titles', () => {
	it.each(['晴天（48秒鈴聲版）', '晴天 片段', '晴天（试听版）', '晴天 加速版', '晴天 (Sped Up)', '晴天 Nightcore'])('%s is a cut of 晴天', (t) => {
		expect(isJunkTitle(t)).toBe(true);
		expect(junklessTitle(t).replace(/版$/, '').trim()).toBe('晴天');
	});
	it.each(['晴天', '晴天 (Live)', '晴天（純音樂）', '片段', 'Live Forever'])('%s is not', (t) => {
		expect(isJunkTitle(t)).toBe(false);
	});
});
