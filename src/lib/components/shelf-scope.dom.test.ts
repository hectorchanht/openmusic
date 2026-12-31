// SHELF-SCOPE-GATE (Hector conv-744, conv-747), on the real pages:
//  - a shelf lists a song once;
//  - Play / Shuffle on a shelf fills Up Next from that shelf only, whatever the Up-next setting says;
//  - a "Download all" count is still there after leaving the page and coming back;
//  - pressing Download again fetches nothing that is already on the device.
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

const m = vi.hoisted(() => ({
	page: { params: {} as Record<string, string>, url: new URL('http://localhost/') },
	resolveStub: vi.fn(),
	searchAll: vi.fn(),
	tracklists: {} as Record<string, { artist: string; title: string }[]>,
	discography: [] as unknown[],
	blobs: new Set<string>()
}));
vi.mock('$app/state', () => ({ page: m.page }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), pushState: vi.fn(), afterNavigate: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$lib/config/sponsored', async (orig) => ({ ...(await orig<object>()), isSupporter: () => true }));
vi.mock('$lib/services/discovery', async (orig) => ({ ...(await orig<object>()), resolveStub: m.resolveStub }));
vi.mock('$lib/services/catalog', async (orig) => ({ ...(await orig<object>()), searchAll: m.searchAll }));
vi.mock('$lib/services/discography-source', async (orig) => ({ ...(await orig<object>()), loadDiscography: vi.fn(async () => ({ entries: m.discography, names: {}, canonical: null })) }));
vi.mock('$lib/services/lastfm', async (orig) => ({
	...(await orig<object>()),
	getAlbumTracklist: vi.fn(async (album: string) => m.tracklists[album] ?? [])
}));
vi.mock('$lib/services/download-save', async (orig) => ({ ...(await orig<object>()), saveBlobToDisk: vi.fn(() => true) }));
vi.mock('$lib/services/blob-store', async (orig) => {
	const real = await orig<{ blobStore: object }>();
	return {
		...real,
		blobStore: Object.assign(Object.create(real.blobStore), {
			has: async (uid: string) => m.blobs.has(uid),
			get: async (uid: string) => (m.blobs.has(uid) ? new Blob([uid]) : null),
			del: async () => {},
			getStoredName: () => null
		})
	};
});

import { t } from '$lib/i18n';
import { CANTOPOP_2026 } from '$lib/data/cantopop-2026';
import { downloads } from '$lib/stores/downloads.svelte';
import { history } from '$lib/stores/history.svelte';
import { library } from '$lib/stores/library.svelte';
import { player } from '$lib/stores/player.svelte';
import { settings } from '$lib/stores/settings.svelte';
import AlbumPage from '../../routes/(app)/album/[name]/+page.svelte';
import ArtistPage from '../../routes/(app)/artist/[name]/+page.svelte';
import DiscographyPage from '../../routes/(app)/artist/[name]/albums/+page.svelte';
import CantopopPage from '../../routes/(app)/charts/cantopop-2026/+page.svelte';
import TagPage from '../../routes/(app)/charts/tags/[tag]/+page.svelte';
import LibraryPage from '../../routes/(app)/library/+page.svelte';

const song = (uid: string, title: string, artist = 'Adele') =>
	({ uid, source: uid.split(':')[0], songid: uid.split(':')[1], title, artist, album: '', cover: null, audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 }) as Track;
const titles = (list: { title: string }[]) => list.map((x) => x.title).sort();
const settle = async () => {
	for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
	flushSync();
};

let app: ReturnType<typeof mount> | null = null;
let plays: { track: Track; opts: { sameList?: boolean } | undefined }[];
/** uid → finish that song's download. */
let running: Map<string, () => void>;
let enqueued: string[];

async function open(Page: Component<any>, params: Record<string, string> = {}, path = '/') {
	if (app) await unmount(app);
	m.page.params = params;
	m.page.url = new URL(path, 'http://localhost');
	app = mount(Page, { target: document.body, props: { data: { artist: params.artist } } });
	await settle();
}
const leave = async () => {
	await unmount(app!);
	app = null;
	expect(document.querySelector('[data-pack-progress]')).toBeNull();
};
const button = (label: string) => {
	const b = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
	if (!b) throw new Error(`no button "${label}"`);
	return b;
};
const press = async (label: string) => {
	button(label).click();
	await settle();
};
const finishDownloads = async (n: number) => {
	for (const [uid, done] of [...running].slice(0, n)) {
		running.delete(uid);
		done();
	}
	await settle();
};
const count = () => document.querySelector('[data-pack-progress]')?.textContent?.trim() ?? null;

beforeEach(() => {
	vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
	vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation);
	plays = [];
	running = new Map();
	enqueued = [];
	m.blobs.clear();
	m.tracklists = {};
	m.discography = [];
	m.resolveStub.mockReset().mockImplementation(async (artist: string, title: string) => song(`kuwo:${artist}-${title}`, title, artist));
	m.searchAll.mockReset().mockResolvedValue({ interleaved: [], perSource: [] });
	vi.spyOn(player, 'play').mockImplementation(async (track, opts) => {
		plays.push({ track, opts });
		player.current = track;
	});
	vi.spyOn(downloads, 'enqueue').mockImplementation((track) => {
		enqueued.push(track.uid);
		return new Promise((done) =>
			running.set(track.uid, () => {
				library.downloads = [...library.downloads, track];
				m.blobs.add(track.uid);
				done('saved');
			})
		);
	});
	player.current = null;
	player.queue = [];
	settings.reduceMotion = true;
	// The setting that would replace a shelf's queue with similar songs: a shelf button must win over it.
	settings.upnextPerContext = { album: 'generated', artist: 'generated', pack: 'generated', liked: 'generated', downloads: 'generated' };
	library.liked = [];
	library.downloads = [];
	library.resolvedStubs = {};
	history.entries = [];
});
afterEach(async () => {
	if (app) await unmount(app);
	app = null;
	await finishDownloads(999);
	document.body.innerHTML = '';
	vi.restoreAllMocks();
});

const shelf = () => [song('kuwo:1', 'Hello'), song('qq:9', 'Hello'), song('kuwo:2', 'Skyfall'), song('kuwo:3', 'Easy On Me')];
const other = [song('kuwo:80', 'Yellow', 'Coldplay'), song('kuwo:81', 'Clocks', 'Coldplay')];
const rowsNamed = (title: string) => [...document.querySelectorAll('main *, body *')].filter((e) => !e.children.length && e.textContent?.trim() === title).length;

describe('SHELF-SCOPE-GATE a shelf lists a song once', () => {
	for (const tab of ['liked', 'downloads'] as const)
		it(`library ${tab}`, async () => {
			library[tab] = shelf();
			await open(LibraryPage, {}, `/library?tab=${tab}`);
			expect(rowsNamed('Hello')).toBe(1);
			expect(rowsNamed('Skyfall')).toBe(1);
		});

	it('a chart that names one song twice', async () => {
		const items = [{ artist: 'Adele', title: 'Hello', image: null }, { artist: 'Adele', title: 'Skyfall', image: null }, { artist: 'adele', title: 'Hello ', image: null }];
		vi.stubGlobal('fetch', vi.fn(async (u: unknown) => Response.json(String(u).includes('/api/lastfm/discovery') ? { items } : {})));
		await open(TagPage, { tag: 'pop' }, '/charts/tags/pop');
		await vi.waitFor(() => { flushSync(); expect(rowsNamed('Skyfall')).toBe(1); });
		expect(rowsNamed('Hello')).toBe(1);
	});
});

describe('SHELF-SCOPE-GATE a shelf button plays that shelf', () => {
	for (const tab of ['liked', 'downloads'] as const)
		it(`library ${tab}: Shuffle queues the ${tab} songs and nothing else`, async () => {
			library.liked = library.downloads = other;
			library[tab] = shelf();
			await open(LibraryPage, {}, `/library?tab=${tab}`);
			await press(t('nowplaying.shuffle'));
			expect(titles(player.queue)).toEqual(['Easy On Me', 'Hello', 'Skyfall']);
			expect(plays).toHaveLength(1);
			expect(plays[0].opts?.sameList).toBe(true);
		});

	it('album: Shuffle queues the album', async () => {
		m.tracklists = { '25': [{ artist: 'Adele', title: 'Hello' }, { artist: 'Adele', title: 'Million Years Ago' }, { artist: 'Adele', title: 'River Lea' }] };
		await open(AlbumPage, { name: '25', artist: 'Adele' }, '/album/Adele/25');
		await vi.waitFor(() => { flushSync(); button(t('nowplaying.shuffle')); });
		await press(t('nowplaying.shuffle'));
		expect(titles(player.queue)).toEqual(['Hello', 'Million Years Ago', 'River Lea']);
		expect(plays[0].opts?.sameList).toBe(true);
	});

	it('artist: Play queues the songs of the artist page', async () => {
		m.searchAll.mockResolvedValue({ interleaved: [song('kuwo:1', 'Hello'), song('kuwo:2', 'Skyfall')], perSource: [] });
		await open(ArtistPage, { name: 'Adele' }, '/artist/Adele');
		await vi.waitFor(() => { flushSync(); expect(button(t('artist.playArtist')).disabled).toBe(false); });
		await press(t('artist.playArtist'));
		expect(titles(player.queue)).toEqual(['Hello', 'Skyfall']);
		expect(plays[0].opts?.sameList).toBe(true);
	});

	const twoAlbums = () => {
		m.discography = ['25', '25 Deluxe'].map((name) => ({ id: null, mbid: null, name, image: null, releaseDate: '2015-11-20', type: 'album' }));
		m.tracklists = {
			'25': [{ artist: 'Adele', title: 'Hello' }, { artist: 'Adele', title: 'River Lea' }],
			'25 Deluxe': [{ artist: 'Adele', title: 'Hello' }, { artist: 'Adele', title: 'Lay Me Down' }]
		};
	};
	it('all albums of an artist: Shuffle queues each of their songs once', async () => {
		twoAlbums();
		await open(DiscographyPage, { name: 'Adele' }, '/artist/Adele/albums');
		await press(t('pack.shuffle'));
		await vi.waitFor(() => expect(titles(player.queue)).toEqual(['Hello', 'Lay Me Down', 'River Lea']));
		expect(plays[0].opts?.sameList).toBe(true);
	});

	it('all albums of an artist: a song chosen after Shuffle keeps its own queue', async () => {
		twoAlbums();
		let release = () => {};
		const slow = new Promise<void>((r) => (release = r));
		let calls = 0;
		m.resolveStub.mockImplementation(async (artist: string, title: string) => {
			if (++calls > 1) await slow;
			return song(`kuwo:${title}`, title, artist);
		});
		await open(DiscographyPage, { name: 'Adele' }, '/artist/Adele/albums');
		await press(t('pack.shuffle'));
		player.setQueue(other, 'liked');
		release();
		await settle();
		expect(titles(player.queue)).toEqual(['Clocks', 'Yellow']);
	});
});

describe('SHELF-SCOPE-GATE a chart pack button', () => {
	it('Shuffle shows it is working, starts once, and queues that pack', async () => {
		player.queue = other;
		const real = player.playFirstPlayable.bind(player);
		let go!: () => void;
		const held = new Promise<void>((r) => (go = r));
		const first = vi.spyOn(player, 'playFirstPlayable').mockImplementation(async (...a) => { await held; return real(...a); });
		await open(CantopopPage);
		await press(t('pack.shuffle'));
		expect(button(t('pack.shuffle')).getAttribute('aria-busy')).toBe('true');
		expect(button(t('pack.shuffle')).querySelector('[data-busy-icon]')).not.toBeNull();
		await press(t('pack.shuffle'));
		expect(first).toHaveBeenCalledTimes(1);
		go();
		await vi.waitFor(() => { flushSync(); expect(button(t('pack.shuffle')).getAttribute('aria-busy')).toBe('false'); });
		expect(plays[0].opts?.sameList).toBe(true);
		expect(titles(player.queue)).toEqual(titles(CANTOPOP_2026));
	});
});

describe('SHELF-SCOPE-GATE the Download all count outlives the page', () => {
	it('chart pack: the same count after leaving and coming back, and a second press starts nothing', async () => {
		const total = CANTOPOP_2026.length;
		await open(CantopopPage);
		await press(t('pack.downloadAll'));
		await vi.waitFor(() => expect(enqueued.length).toBeGreaterThan(9));
		await finishDownloads(9);
		await vi.waitFor(() => { flushSync(); expect(count()).toBe(`9/${total}`); });
		await leave();
		await open(CantopopPage);
		expect(count()).toBe(`9/${total}`);
		const before = enqueued.length;
		await press(t('pack.downloadAll'));
		expect(enqueued).toHaveLength(before);
		await finishDownloads(999);
		await vi.waitFor(() => { flushSync(); expect(count()).toBeNull(); });
	});

	it('album: the same count after leaving and coming back', async () => {
		m.tracklists = { '25': [{ artist: 'Adele', title: 'Hello' }, { artist: 'Adele', title: 'Million Years Ago' }, { artist: 'Adele', title: 'River Lea' }] };
		const album = () => open(AlbumPage, { name: '25', artist: 'Adele' }, '/album/Adele/25');
		await album();
		await vi.waitFor(() => { flushSync(); button(t('support.downloadAlbum')); });
		await press(t('support.downloadAlbum'));
		await vi.waitFor(() => expect(enqueued).toHaveLength(3));
		await finishDownloads(1);
		await vi.waitFor(() => { flushSync(); expect(count()).toBe('1/3'); });
		await leave();
		await album();
		await vi.waitFor(() => { flushSync(); expect(count()).toBe('1/3'); });
	});
});

describe('SHELF-SCOPE-GATE one album job, two pages', () => {
	it('an album started from the all-albums page shows its count on the album page, and cannot start twice', async () => {
		m.discography = [{ id: null, mbid: null, name: '25', image: null, releaseDate: '2015-11-20', type: 'album' }];
		m.tracklists = { '25': [{ artist: 'Adele', title: 'Hello' }, { artist: 'Adele', title: 'River Lea' }] };
		await open(DiscographyPage, { name: 'Adele' }, '/artist/Adele/albums');
		await press(t('pack.downloadAll'));
		await vi.waitFor(() => expect(enqueued).toHaveLength(2));
		await finishDownloads(1);
		await open(AlbumPage, { name: '25', artist: 'Adele' }, '/album/Adele/25');
		await vi.waitFor(() => { flushSync(); expect(count()).toBe('1/2'); });
		await press(t('support.downloadAlbum'));
		expect(enqueued).toHaveLength(2);
	});
});

describe('SHELF-SCOPE-GATE a second Download all fetches nothing', () => {
	it('chart pack with every file on the device', async () => {
		await open(CantopopPage);
		await press(t('pack.downloadAll'));
		await vi.waitFor(() => expect(enqueued).toHaveLength(CANTOPOP_2026.length));
		await finishDownloads(999);
		await vi.waitFor(() => { flushSync(); expect(button(t('pack.downloadAll')).getAttribute('aria-busy')).not.toBe('true'); expect(button(t('pack.downloadAll')).disabled).toBe(false); });
		enqueued = [];
		m.resolveStub.mockClear();
		await press(t('pack.downloadAll'));
		await settle();
		expect(enqueued).toEqual([]);
		expect(m.resolveStub).not.toHaveBeenCalled();
	});

	it('chart pack with one file gone: only that one', async () => {
		await open(CantopopPage);
		await press(t('pack.downloadAll'));
		await vi.waitFor(() => expect(enqueued).toHaveLength(CANTOPOP_2026.length));
		await finishDownloads(999);
		await settle();
		const gone = enqueued[4];
		m.blobs.delete(gone);
		enqueued = [];
		await press(t('pack.downloadAll'));
		await vi.waitFor(() => expect(enqueued).toEqual([gone]));
	});
});
