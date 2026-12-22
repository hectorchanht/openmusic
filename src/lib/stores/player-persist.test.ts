// PURE node tests for the persistence codec (quick-260704-3ov). No localStorage mock, no
// player import, no runes — just call the exported functions with plain objects. Covers the
// whitelist strip, the serialize→parse round-trip, a hand-written legacy-shape blob, the
// null/corrupt/no-uid → null sentinels, reshape defaults, seek clamping, and repeatMode
// migration. These are the invariant that proves the localStorage shape stays byte-identical.
import { describe, it, expect } from 'vitest';
import { makeUid, sourceFromUid, type Track } from '$lib/sources/types';
import {
	STATE_KEY,
	serializeTrack,
	serializePlayerState,
	parsePlayerState,
	stampUpdatedAt
} from '$lib/stores/player-persist';

// A FULLY-populated Track — every field present, incl. the volatile ones set to
// non-default values (audioUrl / lrc / lrcUrl real, detailsLoaded true) so the
// whitelist-strip and reshape-null assertions are meaningful.
function mk(overrides: Partial<Track> = {}): Track {
	return {
		uid: 'netease:123',
		source: 'netease',
		songid: '123',
		title: 'Title',
		artist: 'Artist',
		album: 'Album',
		cover: 'https://cdn/cover.jpg',
		audioUrl: 'https://cdn/audio.mp3',
		lrc: '[00:00.00] hi',
		lrcUrl: 'https://cdn/lyrics.lrc',
		detailsLoaded: true,
		quality: 'lossless',
		qualityLabel: 'FLAC',
		keyword: 'search term',
		displayIndex: 7,
		...overrides
	};
}

describe('STATE_KEY', () => {
	it('is the load-bearing localStorage key (must not change)', () => {
		expect(STATE_KEY).toBe('openmusic:player:v1');
	});
});

describe('serializeTrack — whitelist', () => {
	it('keeps ONLY the 11 whitelist fields', () => {
		const out = serializeTrack(mk());
		expect(Object.keys(out).sort()).toEqual(
			[
				'album',
				'artist',
				'cover',
				'displayIndex',
				'keyword',
				'quality',
				'qualityLabel',
				'songid',
				'source',
				'title',
				'uid'
			].sort()
		);
	});

	it('preserves the whitelist values verbatim', () => {
		const out = serializeTrack(mk());
		expect(out.uid).toBe('netease:123');
		expect(out.source).toBe('netease');
		expect(out.songid).toBe('123');
		expect(out.title).toBe('Title');
		expect(out.artist).toBe('Artist');
		expect(out.album).toBe('Album');
		expect(out.cover).toBe('https://cdn/cover.jpg');
		expect(out.quality).toBe('lossless');
		expect(out.qualityLabel).toBe('FLAC');
		expect(out.keyword).toBe('search term');
		expect(out.displayIndex).toBe(7);
	});

	it('strips the volatile fields (audioUrl / lrc / lrcUrl / detailsLoaded)', () => {
		const out = serializeTrack(mk());
		expect('audioUrl' in out).toBe(false);
		expect('lrc' in out).toBe(false);
		expect('lrcUrl' in out).toBe(false);
		expect('detailsLoaded' in out).toBe(false);
	});

	it('strips Last.fm / source-specific extras', () => {
		const out = serializeTrack(mk({ tags: ['rock'], bio: 'x' } as Partial<Track>));
		expect('tags' in out).toBe(false);
		expect('bio' in out).toBe(false);
	});

	// quick-261008-audit: an inline `data:` cover (cov1's downscaled embedded art) is stripped —
	// persisting ~10 KB data: URLs bloats openmusic:player:v1 and the Settings backup.
	it('strips an inline data: cover to null, keeps https covers', () => {
		expect(serializeTrack(mk({ cover: 'data:image/jpeg;base64,/9j/AAAA' })).cover).toBeNull();
		expect(serializeTrack(mk({ cover: 'https://cdn/cover.jpg' })).cover).toBe(
			'https://cdn/cover.jpg'
		);
	});
});

describe('serializePlayerState — byte shape', () => {
	it('produces the v:1 envelope with whitelisted current + queue', () => {
		const s = serializePlayerState({
			current: mk(),
			queue: [mk({ uid: 'qq:1', source: 'qq' }), mk({ uid: 'kuwo:2', source: 'kuwo' })],
			currentTime: 42.5,
			shuffle: true,
			repeatMode: 'one',
			anchorUid: 'netease:123',
			updatedAt: 1_700_000_000_123
		});
		const obj = JSON.parse(s);
		expect(obj).toEqual({
			v: 1,
			current: serializeTrack(mk()),
			queue: [
				serializeTrack(mk({ uid: 'qq:1', source: 'qq' })),
				serializeTrack(mk({ uid: 'kuwo:2', source: 'kuwo' }))
			],
			currentTime: 42.5,
			shuffle: true,
			repeatMode: 'one', // passed through unchanged (serializePlayerState does no migration)
			// quick-260712-hm9: the persisted Up-Next VIEW anchor rides in the envelope after repeatMode.
			upNextAnchorUid: 'netease:123',
			// quick-261118-xdresume: the cross-device resume LWW clock — additive, after the anchor.
			updatedAt: 1_700_000_000_123
		});
		expect(Object.keys(obj)).toEqual(['v', 'current', 'queue', 'currentTime', 'shuffle', 'repeatMode', 'upNextAnchorUid', 'updatedAt']);
	});

	it('a snapshot without updatedAt serializes updatedAt: 0 (quick-261118-xdresume)', () => {
		const obj = JSON.parse(
			serializePlayerState({ current: mk(), queue: [], currentTime: 0, shuffle: false, repeatMode: 'off', anchorUid: null })
		);
		expect(obj.updatedAt).toBe(0);
	});

	it('emits upNextAnchorUid: null when the snapshot anchor is null (quick-260712-hm9)', () => {
		const obj = JSON.parse(
			serializePlayerState({
				current: mk(),
				queue: [],
				currentTime: 0,
				shuffle: false,
				repeatMode: 'off',
				anchorUid: null
			})
		);
		// The key is present (so the envelope shape is stable) but the value is null.
		expect('upNextAnchorUid' in obj).toBe(true);
		expect(obj.upNextAnchorUid).toBeNull();
	});

	it('never emits volatile fields in the persisted string', () => {
		const s = serializePlayerState({
			current: mk(),
			queue: [mk({ uid: 'qq:1', source: 'qq' })],
			currentTime: 0,
			shuffle: false,
			repeatMode: 'off',
			anchorUid: null
		});
		expect(s).not.toContain('audioUrl');
		expect(s).not.toContain('detailsLoaded');
		expect(s).not.toContain('cdn/audio.mp3');
		expect(s).not.toContain('cdn/lyrics.lrc');
	});
});

describe('parsePlayerState — round trip', () => {
	it('round-trips a serialized snapshot: uid, queue length, seek, shuffle, repeatMode, anchorUid', () => {
		const snapshot = {
			current: mk(),
			queue: [mk({ uid: 'qq:1', source: 'qq' as const }), mk({ uid: 'kuwo:2', source: 'kuwo' as const })],
			currentTime: 42.5,
			shuffle: true,
			repeatMode: 'one' as const,
			anchorUid: 'kuwo:2'
		};
		const parsed = parsePlayerState(serializePlayerState(snapshot));
		expect(parsed).not.toBeNull();
		expect(parsed!.current.uid).toBe(snapshot.current.uid);
		expect(parsed!.queue).toHaveLength(2);
		expect(parsed!.seek).toBe(42.5);
		expect(parsed!.shuffle).toBe(true);
		expect(parsed!.repeatMode).toBe('one');
		// quick-260712-hm9: the Up-Next VIEW anchor survives the serialize→parse round-trip verbatim
		// (a reloaded fresh-click session restores its exact played-history slice start).
		expect(parsed!.anchorUid).toBe('kuwo:2');
	});

	it('brings volatile fields back nulled / false (reshape defaults)', () => {
		const parsed = parsePlayerState(
			serializePlayerState({
				current: mk(),
				queue: [mk({ uid: 'qq:1', source: 'qq' })],
				currentTime: 10,
				shuffle: false,
				repeatMode: 'off',
				anchorUid: null
			})
		);
		expect(parsed!.current.audioUrl).toBeNull();
		expect(parsed!.current.lrc).toBeNull();
		expect(parsed!.current.lrcUrl).toBeNull();
		expect(parsed!.current.detailsLoaded).toBe(false);
		expect(parsed!.queue[0].audioUrl).toBeNull();
		expect(parsed!.queue[0].detailsLoaded).toBe(false);
	});

	it('preserves the whitelist values through a round-trip', () => {
		const parsed = parsePlayerState(
			serializePlayerState({
				current: mk(),
				queue: [],
				currentTime: 0,
				shuffle: false,
				repeatMode: 'off',
				anchorUid: null
			})
		);
		expect(parsed!.current.title).toBe('Title');
		expect(parsed!.current.artist).toBe('Artist');
		expect(parsed!.current.album).toBe('Album');
		expect(parsed!.current.cover).toBe('https://cdn/cover.jpg');
		expect(parsed!.current.quality).toBe('lossless');
		expect(parsed!.current.qualityLabel).toBe('FLAC');
		expect(parsed!.current.keyword).toBe('search term');
		expect(parsed!.current.displayIndex).toBe(7);
		expect(parsed!.current.songid).toBe('123');
	});

	it('parses a HAND-WRITTEN legacy-shape blob (the exact seedState payload)', () => {
		// Mirrors player.svelte.test.ts L1160 seedState — the exact on-disk shape today.
		const raw = JSON.stringify({
			v: 1,
			current: {
				uid: 'netease:r1',
				source: 'netease',
				songid: 'r1',
				title: 'Title',
				artist: 'Artist',
				album: 'Album',
				cover: null,
				quality: null,
				qualityLabel: null,
				keyword: '',
				displayIndex: 1
			},
			queue: [],
			currentTime: 0,
			shuffle: false,
			repeatMode: 'one'
		});
		const parsed = parsePlayerState(raw);
		expect(parsed).not.toBeNull();
		expect(parsed!.current.uid).toBe('netease:r1');
		expect(parsed!.repeatMode).toBe('one');
		expect(parsed!.seek).toBe(0);
		// quick-260712-hm9: this legacy blob predates the anchor field, so it must parse to null
		// (the store then re-anchors at the restored current — never throws, never undefined).
		expect(parsed!.anchorUid).toBeNull();
	});
});

describe('parsePlayerState — anchorUid back-compat (quick-260712-hm9)', () => {
	it('a real string upNextAnchorUid survives verbatim', () => {
		const parsed = parsePlayerState(
			JSON.stringify({ v: 1, current: { uid: 'netease:1' }, upNextAnchorUid: 'kuwo:9' })
		);
		expect(parsed!.anchorUid).toBe('kuwo:9');
	});

	it('a legacy blob with NO upNextAnchorUid parses to anchorUid: null (never throws)', () => {
		const raw = JSON.stringify({ v: 1, current: { uid: 'netease:1' } });
		expect(() => parsePlayerState(raw)).not.toThrow();
		expect(parsePlayerState(raw)!.anchorUid).toBeNull();
	});

	it('a garbage (non-string) upNextAnchorUid coerces to null', () => {
		expect(
			parsePlayerState(JSON.stringify({ v: 1, current: { uid: 'kuwo:1' }, upNextAnchorUid: 42 }))!
				.anchorUid
		).toBeNull();
		expect(
			parsePlayerState(JSON.stringify({ v: 1, current: { uid: 'kuwo:1' }, upNextAnchorUid: null }))!
				.anchorUid
		).toBeNull();
	});
});

describe('parsePlayerState — null sentinels (never throws)', () => {
	it('null input → null', () => {
		expect(parsePlayerState(null)).toBeNull();
	});

	it('empty string → null', () => {
		expect(parsePlayerState('')).toBeNull();
	});

	it('corrupt JSON → null (does not throw)', () => {
		expect(() => parsePlayerState('not json{')).not.toThrow();
		expect(parsePlayerState('not json{')).toBeNull();
	});

	it('payload with no current.uid → null', () => {
		expect(parsePlayerState('{"v":1,"current":{}}')).toBeNull();
	});

	it('payload with null current → null', () => {
		expect(parsePlayerState('{"v":1,"current":null}')).toBeNull();
	});

	it('payload missing current → null', () => {
		expect(parsePlayerState('{"v":1}')).toBeNull();
	});
});

// PLATFORM-SEPARATION PS2 (openmusic-player-restore-source-default-2026-12-19, canon
// Dawn-App-Playbook §A): a restored track's platform is NEVER defaulted. Fails if reshape() ever
// files a sourceless track under a fallback platform again.
describe('parsePlayerState — source is never defaulted (PS2)', () => {
	it('a sourceless current takes its source from the uid prefix', () => {
		const parsed = parsePlayerState(JSON.stringify({ v: 1, current: { uid: 'qq:abc' } }));
		expect(parsed!.current.source).toBe('qq');
	});

	it('a device uid restores under the device namespace, not netease', () => {
		const parsed = parsePlayerState(JSON.stringify({ v: 1, current: { uid: 'device:f1' } }));
		expect(parsed!.current.source).toBe('device');
	});

	it('an explicit source wins over the uid prefix', () => {
		const parsed = parsePlayerState(
			JSON.stringify({ v: 1, current: { uid: 'qq:abc', source: 'joox' } })
		);
		expect(parsed!.current.source).toBe('joox');
	});

	it('a current with neither source nor a uid prefix is not restored (null)', () => {
		expect(parsePlayerState(JSON.stringify({ v: 1, current: { uid: 'legacy-123' } }))).toBeNull();
		expect(parsePlayerState(JSON.stringify({ v: 1, current: { uid: ':123' } }))).toBeNull();
	});

	it('queue tracks with neither are dropped; the rest keep their own platform', () => {
		const parsed = parsePlayerState(
			JSON.stringify({
				v: 1,
				current: { uid: 'kuwo:1', source: 'kuwo' },
				queue: [{ uid: 'legacy-9' }, { uid: 'migu:7' }, { uid: 'qq:2', source: 'qq' }, {}]
			})
		);
		expect(parsed!.queue.map((t) => [t.uid, t.source])).toEqual([
			['migu:7', 'migu'],
			['qq:2', 'qq']
		]);
		expect(parsed!.queue.some((t) => t.source === 'netease')).toBe(false);
	});

	it('a non-array queue restores as empty instead of throwing', () => {
		const parsed = parsePlayerState(
			JSON.stringify({ v: 1, current: { uid: 'kuwo:1' }, queue: 'junk' })
		);
		expect(parsed!.queue).toEqual([]);
	});
});

describe('sourceFromUid (makeUid inverse)', () => {
	it('round-trips makeUid and rejects uids without a source prefix', () => {
		expect(sourceFromUid(makeUid('bandcamp', 'a:b'))).toBe('bandcamp');
		expect(sourceFromUid('netease-123')).toBeNull();
		expect(sourceFromUid('')).toBeNull();
		expect(sourceFromUid(undefined)).toBeNull();
		expect(sourceFromUid('Bad Prefix:1')).toBeNull();
	});
});

describe('parsePlayerState — reshape defaults', () => {
	it('a current with a uid but nothing else gets reshape defaults', () => {
		const parsed = parsePlayerState('{"v":1,"current":{"uid":"kuwo:1"}}');
		expect(parsed).not.toBeNull();
		expect(parsed!.current.uid).toBe('kuwo:1');
		// PS2: source comes from the uid prefix, never a 'netease' default.
		expect(parsed!.current.source).toBe('kuwo');
		expect(parsed!.current.songid).toBe('');
		expect(parsed!.current.title).toBe('');
		expect(parsed!.current.artist).toBe('');
		expect(parsed!.current.album).toBe('');
		expect(parsed!.current.cover).toBeNull();
		expect(parsed!.current.quality).toBeNull();
		expect(parsed!.current.qualityLabel).toBeNull();
		expect(parsed!.current.keyword).toBe('');
		expect(parsed!.current.displayIndex).toBe(1);
		expect(parsed!.current.audioUrl).toBeNull();
		expect(parsed!.current.detailsLoaded).toBe(false);
	});

	it('missing queue defaults to []', () => {
		const parsed = parsePlayerState('{"v":1,"current":{"uid":"kuwo:1"}}');
		expect(parsed!.queue).toEqual([]);
	});
});

describe('parsePlayerState — seek clamp', () => {
	function parseWithTime(currentTime: unknown) {
		return parsePlayerState(
			JSON.stringify({ v: 1, current: { uid: 'kuwo:1' }, currentTime })
		);
	}

	it('negative → 0', () => {
		expect(parseWithTime(-5)!.seek).toBe(0);
	});

	it('NaN-string → 0', () => {
		expect(parseWithTime('abc')!.seek).toBe(0);
	});

	it('undefined → 0', () => {
		expect(parseWithTime(undefined)!.seek).toBe(0);
	});

	it('positive number preserved', () => {
		expect(parseWithTime(61)!.seek).toBe(61);
	});
});

describe('parsePlayerState — repeatMode migration (D-11)', () => {
	function parseWithRepeat(repeatMode: unknown) {
		return parsePlayerState(
			JSON.stringify({ v: 1, current: { uid: 'kuwo:1' }, repeatMode })
		);
	}

	it("'one' → 'one'", () => {
		expect(parseWithRepeat('one')!.repeatMode).toBe('one');
	});

	it("'all' → 'off'", () => {
		expect(parseWithRepeat('all')!.repeatMode).toBe('off');
	});

	it("missing → 'off'", () => {
		expect(parseWithRepeat(undefined)!.repeatMode).toBe('off');
	});

	it("garbage → 'off'", () => {
		expect(parseWithRepeat('garbage')!.repeatMode).toBe('off');
	});
});

// quick-261118-xdresume — the cross-device resume LWW clock (35-D-02 superseded for player
// state, 2026-11-18). Additive to the v:1 envelope; legacy blobs parse EXACTLY as before.
describe('updatedAt back-compat (quick-261118-xdresume)', () => {
	const legacy = {
		v: 1,
		current: { uid: 'netease:r1', source: 'netease', songid: 'r1', title: 'T', artist: 'A', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 },
		queue: [{ uid: 'netease:r1' }],
		currentTime: 33,
		shuffle: true,
		repeatMode: 'one',
		upNextAnchorUid: 'netease:r1'
	};

	it('a legacy blob WITHOUT updatedAt parses identically to the same blob with one', () => {
		const a = parsePlayerState(JSON.stringify(legacy));
		const b = parsePlayerState(JSON.stringify({ ...legacy, updatedAt: 1_700_000_000_000 }));
		expect(a).not.toBeNull();
		expect(b).toEqual(a);
		// RestoredState carries no clock — the restore path is untouched by the new field.
		expect('updatedAt' in (a as object)).toBe(false);
	});

	it('serialize → parse round-trips with updatedAt present', () => {
		const raw = serializePlayerState({ current: mk(), queue: [mk()], currentTime: 5, shuffle: false, repeatMode: 'off', anchorUid: null, updatedAt: 42 });
		expect(JSON.parse(raw).updatedAt).toBe(42);
		expect(parsePlayerState(raw)!.current.uid).toBe('netease:123');
	});
});

describe('stampUpdatedAt (quick-261118-xdresume)', () => {
	const snap = { current: mk(), queue: [mk()], currentTime: 10, shuffle: false, repeatMode: 'off' as const, anchorUid: null };
	const prevRaw = serializePlayerState({ ...snap, updatedAt: 1000 });

	it('no / corrupt / clock-less previous blob → now', () => {
		expect(stampUpdatedAt(null, snap, 5000)).toBe(5000);
		expect(stampUpdatedAt('{nope', snap, 5000)).toBe(5000);
		expect(stampUpdatedAt(serializePlayerState(snap), snap, 5000)).toBe(5000);
	});

	it('an unchanged state (a flush, a restore re-seek within 1s) KEEPS the previous clock', () => {
		expect(stampUpdatedAt(prevRaw, snap, 5000)).toBe(1000);
		expect(stampUpdatedAt(prevRaw, { ...snap, currentTime: 10.4 }, 5000)).toBe(1000);
	});

	it('a meaningful change (position >= 1s, track, queue, mode) takes now', () => {
		expect(stampUpdatedAt(prevRaw, { ...snap, currentTime: 12 }, 5000)).toBe(5000);
		expect(stampUpdatedAt(prevRaw, { ...snap, current: mk({ uid: 'qq:9' }) }, 5000)).toBe(5000);
		expect(stampUpdatedAt(prevRaw, { ...snap, queue: [] }, 5000)).toBe(5000);
		expect(stampUpdatedAt(prevRaw, { ...snap, shuffle: true }, 5000)).toBe(5000);
	});
});
