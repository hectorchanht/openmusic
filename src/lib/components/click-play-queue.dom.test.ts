// CLICK-PLAY-QUEUE-GATE (Hector 2026-11-03, conv-752), on the real pages with the real player:
// clicking a song anywhere does what a tap in the Related list does. The song lands right after the one
// that was playing, what was lined up stays, and every song already played stays visible in Up Next.
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

const m = vi.hoisted(() => ({
	page: { params: {} as Record<string, string>, url: new URL('http://localhost/') },
	resolveStub: vi.fn(),
	searchAll: vi.fn(),
	similar: vi.fn(),
	picks: vi.fn(),
	ready: 4,
	dead: '',
	swap: vi.fn(),
	tracklist: [] as { artist: string; title: string }[]
}));
vi.mock('$app/state', () => ({ page: m.page }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), pushState: vi.fn(), afterNavigate: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$lib/config/sponsored', async (orig) => ({ ...(await orig<object>()), isSupporter: () => true }));
vi.mock('$lib/services/discovery', async (orig) => ({ ...(await orig<object>()), resolveStub: m.resolveStub }));
vi.mock('$lib/services/catalog', async (orig) => ({ ...(await orig<object>()), searchAll: m.searchAll, ensureTrackDetails: async (x: Track) => (x.uid === m.dead ? { ...x, audioUrl: null } : x) }));
vi.mock('$lib/services/fallback', async (orig) => ({ ...(await orig<object>()), tryFallback: m.swap }));
vi.mock('$lib/services/similar', async (orig) => ({ ...(await orig<object>()), buildSimilarQueue: m.similar }));
vi.mock('$lib/services/picks', async (orig) => ({ ...(await orig<object>()), buildDiversePicks: m.picks }));
vi.mock('$lib/services/charts', async (orig) => ({ ...(await orig<object>()), genreChart: vi.fn(async () => []) }));
vi.mock('$lib/services/lastfm', async (orig) => ({ ...(await orig<object>()), getAlbumTracklist: vi.fn(async () => m.tracklist), enrichTrack: vi.fn(async () => ({ tags: [] })), enrichArtist: vi.fn(async () => ({ tags: [] })) }));

import { t } from '$lib/i18n';
import { CANTOPOP_2026 } from '$lib/data/cantopop-2026';
import { playRandomDiscovery } from '$lib/services/random-discovery';
import { upNextWindowStart } from '$lib/services/upnext-scroll';
import { history } from '$lib/stores/history.svelte';
import { library } from '$lib/stores/library.svelte';
import { player } from '$lib/stores/player.svelte';
import { settings } from '$lib/stores/settings.svelte';
import AlbumPage from '../../routes/(app)/album/[name]/+page.svelte';
import ArtistPage from '../../routes/(app)/artist/[name]/+page.svelte';
import CantopopPage from '../../routes/(app)/charts/cantopop-2026/+page.svelte';
import TagPage from '../../routes/(app)/charts/tags/[tag]/+page.svelte';
import LibraryPage from '../../routes/(app)/library/+page.svelte';
import SearchPage from '../../routes/(app)/search/+page.svelte';
import TvPage from '../../routes/tv/+page.svelte';

const song = (uid: string, title: string, artist = 'Adele') =>
	({ uid, source: uid.split(':')[0], songid: uid.split(':')[1], title, artist, album: '', cover: 'https://img/c.jpg', audioUrl: `https://cdn/${uid}.mp3`, lrc: null, lrcUrl: null, detailsLoaded: true, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 }) as Track;
const settle = async () => {
	for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
	flushSync();
};

const PLAYED = ['Yellow', 'Clocks'];
const NOW = 'Fix You';
const LINED_UP = ['Sparks', 'Trouble'];
let app: ReturnType<typeof mount> | null = null;

async function open(Page: Component<any>, path: string, params: Record<string, string> = {}) {
	m.page.params = params;
	m.page.url = new URL(path, 'http://localhost');
	window.history.replaceState(null, '', path);
	app = mount(Page, { target: document.body, props: { data: { artist: params.artist } } });
	await settle();
}
/** Click the row that shows `title`, as a listener would. */
async function click(title: string, within = 'body') {
	let row: HTMLElement | null | undefined;
	await vi.waitFor(() => {
		flushSync();
		const label = [...document.querySelectorAll(`${within} *`)].find((e) => !e.children.length && e.textContent?.trim() === title);
		row = label?.closest<HTMLElement>('button') ?? label?.closest('li, .row-wrap, .song-row')?.querySelector<HTMLElement>('button');
		expect(row, `a row named "${title}"`).toBeTruthy();
	});
	row!.click();
	await vi.waitFor(() => expect(player.current?.title).toBe(title));
	await settle();
}
/** What the Up Next pane lists (NowPlaying's own slice). */
const upNext = () => player.queue.slice(upNextWindowStart(player.queue, player.current?.uid, player.upNextAnchorUid)).map((x) => x.title);

beforeEach(() => {
	vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
	vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation);
	m.tracklist = [];
	m.resolveStub.mockReset().mockImplementation(async (artist: string, title: string) => song(`kuwo:${artist}-${title}`, title, artist));
	m.searchAll.mockReset().mockResolvedValue({ interleaved: [], perSource: [] });
	m.similar.mockReset().mockResolvedValue([]);
	m.picks.mockReset().mockResolvedValue([]);
	m.swap.mockReset().mockResolvedValue(null);
	m.dead = '';
	const audio = document.createElement('audio');
	audio.play = vi.fn(async () => {});
	audio.pause = vi.fn();
	audio.load = vi.fn();
	// A full buffer: no wait before the song starts. The last test takes it away.
	Object.defineProperty(audio, 'readyState', { configurable: true, get: () => m.ready });
	m.ready = 4;
	player.attach(audio);
	settings.reduceMotion = true;
	settings.tapUpnext = 'preserve';
	library.liked = [];
	library.downloads = [];
	history.entries = [];
	// Two songs were played, one is playing, two are lined up.
	const mine = [...PLAYED, NOW, ...LINED_UP].map((x, i) => song(`qq:${i}`, x, 'Coldplay'));
	player.pendingTrack = null;
	player.queueContext = null;
	player.queue = mine;
	player.current = mine[2];
	player.upNextAnchorUid = mine[0].uid;
});
afterEach(async () => {
	if (app) await unmount(app);
	app = null;
	settings.tapUpnext = 'preserve';
	document.body.innerHTML = '';
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const hits = () => [song('kuwo:1', 'Hello'), song('kuwo:2', 'Skyfall')];
/** Every surface: open it, and name two songs it lists. */
const surfaces: Record<string, { open: () => Promise<unknown>; songs: [string, string]; within?: string }> = {
	library: {
		open: () => {
			library.liked = hits();
			return open(LibraryPage, '/library?tab=liked');
		},
		songs: ['Hello', 'Skyfall']
	},
	search: {
		open: () => {
			m.searchAll.mockResolvedValue({ interleaved: hits(), perSource: [] });
			return open(SearchPage, '/search?q=adele');
		},
		songs: ['Hello', 'Skyfall']
	},
	artist: {
		open: () => {
			m.searchAll.mockResolvedValue({ interleaved: hits(), perSource: [] });
			return open(ArtistPage, '/artist/Adele', { name: 'Adele' });
		},
		songs: ['Hello', 'Skyfall']
	},
	album: {
		open: () => {
			m.tracklist = hits();
			return open(AlbumPage, '/album/Adele/25', { name: '25', artist: 'Adele' });
		},
		songs: ['Hello', 'Skyfall']
	},
	'tag chart': {
		open: () => {
			vi.stubGlobal('fetch', vi.fn(async (u: unknown) => Response.json(String(u).includes('/api/lastfm/discovery') ? { items: hits().map((x) => ({ ...x, image: null })) } : {})));
			return open(TagPage, '/charts/tags/pop', { tag: 'pop' });
		},
		songs: ['Hello', 'Skyfall']
	},
	'chart pack': { open: () => open(CantopopPage, '/charts/cantopop-2026'), songs: [CANTOPOP_2026[3].title, CANTOPOP_2026[5].title] },
	'TV shelf': { open: () => open(TvPage, '/tv'), songs: [CANTOPOP_2026[3].title, CANTOPOP_2026[5].title], within: '[data-tv-row="cantopop-2026"]' },
	'TV search': {
		open: async () => {
			m.searchAll.mockResolvedValue({ interleaved: hits(), perSource: [] });
			await open(TvPage, '/tv');
			const box = document.querySelector<HTMLInputElement>('.tv-search input')!;
			box.value = 'adele';
			box.dispatchEvent(new Event('input', { bubbles: true }));
			flushSync();
			box.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
			await settle();
		},
		songs: ['Hello', 'Skyfall'],
		within: '[data-tv-row="results"]'
	}
};

describe('CLICK-PLAY-QUEUE-GATE a click on a song', () => {
	for (const [name, s] of Object.entries(surfaces)) {
		it(`${name}: two clicks, and Up Next still shows all that was played and all that was lined up`, async () => {
			await s.open();
			await click(s.songs[0], s.within);
			expect(upNext()).toEqual([...PLAYED, NOW, s.songs[0], ...LINED_UP]);
			await click(s.songs[1], s.within);
			expect(upNext()).toEqual([...PLAYED, NOW, s.songs[0], s.songs[1], ...LINED_UP]);
		});

		it(`${name}: with "Generate" on, the songs to come are new and the played ones stay`, async () => {
			settings.tapUpnext = 'generate';
			m.similar.mockResolvedValue([song('kuwo:90', 'Someone Like You')]);
			await s.open();
			await click(s.songs[0], s.within);
			await vi.waitFor(() => expect(upNext()).toEqual([...PLAYED, NOW, s.songs[0], 'Someone Like You']));
		});
	}

	it('a song whose first source is dead plays from another one, and the played songs stay', async () => {
		settings.tapUpnext = 'generate';
		m.dead = 'kuwo:1';
		m.swap.mockResolvedValue(song('joox:5', 'Hello'));
		m.similar.mockResolvedValue([song('kuwo:90', 'Someone Like You')]);
		await surfaces.library.open();
		await click('Hello');
		await vi.waitFor(() => expect(player.current?.uid).toBe('joox:5'));
		await vi.waitFor(() => expect(upNext()).toEqual([...PLAYED, NOW, 'Hello', 'Someone Like You']));
	});

	it('the random pick of last resort keeps them too', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [] })));
		m.picks.mockResolvedValue([song('kuwo:7', 'Hometown Glory')]);
		expect(await playRandomDiscovery(() => 0)).toEqual({ kind: 'any' });
		await settle();
		expect(upNext()).toEqual([...PLAYED, NOW, 'Hometown Glory', ...LINED_UP]);
	});
});

describe('CLICK-PLAY-QUEUE-GATE the Play button of a list', () => {
	it('chart pack: the pack replaces what was lined up, the played songs stay above it', async () => {
		await open(CantopopPage, '/charts/cantopop-2026');
		document.querySelector<HTMLButtonElement>(`button[aria-label="${t('pack.play')}"]`)!.click();
		await vi.waitFor(() => expect(player.current?.title).toBe(CANTOPOP_2026[0].title));
		await settle();
		expect(upNext()).toEqual([...PLAYED, NOW, ...CANTOPOP_2026.map((s) => s.title)]);
	});

	it('the played songs are there while the first song still loads, and Next does not lose them', async () => {
		m.ready = 0;
		await open(CantopopPage, '/charts/cantopop-2026');
		document.querySelector<HTMLButtonElement>(`button[aria-label="${t('pack.play')}"]`)!.click();
		await vi.waitFor(() => expect(player.current?.title).toBe(CANTOPOP_2026[0].title));
		await settle();
		expect(upNext()).toEqual([...PLAYED, NOW, ...CANTOPOP_2026.map((s) => s.title)]);
		player.next();
		await settle();
		expect(upNext().slice(0, 4)).toEqual([...PLAYED, NOW, CANTOPOP_2026[0].title]);
	});
});
