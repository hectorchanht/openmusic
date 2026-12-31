// Artist biography, genres and proper name: /api/artist-about?deezer=<id>&lang=  (or ?mbid=)
//
// Replaces Last.fm artist.getInfo, which refuses our key since 2026-12-01. It follows ids, never a
// name search, so the text is about this artist and not a namesake: Wikidata stores the Deezer and
// MusicBrainz ids of an artist, and links to the article in each language.
//   1. Wikidata search by that id  2. the entity  3. genre names + the Wikipedia intro, together
// MusicBrainz itself is not asked: it answers the shared Workers address with 503 about half the time.
// The text is CC BY-SA, so the page must show `bioUrl` and the licence with it.
//
// Security: `deezer` must be digits and `mbid` a UUID before either goes upstream. The Wikipedia host
// is built from `lang`, which is checked to be 2-3 letters. No secret.
import type { RequestHandler } from './$types';
import { jsonResponse, corsPreflight, fetchWithRetry } from '$lib/proxy/http';
import { edgeCache } from '$lib/proxy/edge-cache';
import { isMbid } from '$lib/proxy/musicbrainz-shared';

const TTL = 86400;
const MAX_TAGS = 5;
/** Longest intro, in characters. A Han or kana character says about twice as much. */
const MAX_BIO = 420;
const MAX_BIO_CJK = 220;
/** The names a page can be opened with. */
const NAME_LANGS = ['en', 'zh', 'zh-hant', 'zh-hans', 'zh-hk', 'zh-tw', 'ja', 'ko'];
const WIKIDATA = 'https://www.wikidata.org/w/api.php?format=json&';
/** Wikimedia asks every client to name itself with a contact address. */
const UA = 'openmusic/1.0 ( https://openmusic.lol )';

export interface ArtistAbout {
	/** English label, spelled the way the artist does ("Jay-Z", "Post Malone"). */
	name: string | null;
	/** Every label and alias, for the caller's check that this is the artist it asked for. */
	names: string[];
	tags: string[];
	bio: string | null;
	bioUrl: string | null;
}
const EMPTY: ArtistAbout = { name: null, names: [], tags: [], bio: null, bioUrl: null };

interface Labels {
	labels?: Record<string, { value?: string }>;
}
interface Entity extends Labels {
	aliases?: Record<string, { value?: string }[]>;
	sitelinks?: Record<string, { title?: string }>;
	claims?: Record<string, { rank?: string; mainsnak?: { datavalue?: { value?: { id?: string } } } }[]>;
}

async function wikiJson<T>(url: string): Promise<T> {
	const res = await fetchWithRetry(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) }, 1);
	if (!res.ok) throw new Error(String(res.status));
	const data = (await res.json()) as T & { error?: unknown };
	if (data.error) throw new Error('wikimedia error'); // sent with a 200
	return data;
}

/** The intro's opening, cut at the end of a sentence. */
function shortBio(extract: string): string | null {
	const text = extract
		.replace(/\s+/g, ' ')
		.replace(/([(（])[\s;,；，]+/g, '$1') // what a stripped pronunciation leaves behind: "( ; born"
		.trim();
	const max = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]{4}/u.test(text) ? MAX_BIO_CJK : MAX_BIO;
	if (text.length <= max) return text || null;
	const head = text.slice(0, max);
	const end = Math.max(...['. ', '。', '！', '？'].map((c) => head.lastIndexOf(c)));
	return end > 80 ? head.slice(0, end + 1) : `${head.trimEnd()}…`;
}

/** Up to five genre names. English: TagChips translates them like it did Last.fm's tags. */
async function genres(entity: Entity): Promise<string[]> {
	const ids = (entity.claims?.P136 ?? [])
		.filter((c) => c.rank !== 'deprecated')
		.map((c) => c.mainsnak?.datavalue?.value?.id)
		.filter((id): id is string => /^Q\d+$/.test(id ?? ''))
		.slice(0, MAX_TAGS);
	if (!ids.length) return [];
	const data = await wikiJson<{ entities?: Record<string, Labels> }>(
		`${WIKIDATA}action=wbgetentities&props=labels&languages=en&ids=${ids.join('%7C')}`
	);
	return ids.map((id) => data.entities?.[id]?.labels?.en?.value ?? '').filter(Boolean);
}

/** The intro in `lang`, else in English. */
async function biography(entity: Entity, lang: string): Promise<Pick<ArtistAbout, 'bio' | 'bioUrl'>> {
	const wiki = [lang.split('-')[0], 'en'].find((w) => entity.sitelinks?.[`${w}wiki`]?.title);
	if (!wiki) return { bio: null, bioUrl: null };
	const title = entity.sitelinks![`${wiki}wiki`].title!;
	const variant = wiki === 'zh' ? `&variant=${lang === 'zh-Hans' ? 'zh-cn' : 'zh-hk'}` : '';
	const page = await wikiJson<{ query?: { pages?: { extract?: string }[] } }>(
		`https://${wiki}.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1` +
			`&redirects=1&format=json&formatversion=2${variant}&titles=${encodeURIComponent(title)}`
	);
	const bio = shortBio(page.query?.pages?.[0]?.extract ?? '');
	const path = encodeURIComponent(title.replace(/ /g, '_'));
	return { bio, bioUrl: bio ? `https://${wiki}.wikipedia.org/wiki/${path}` : null };
}

async function about(idClaim: string, lang: string): Promise<ArtistAbout> {
	const found = await wikiJson<{ query?: { search?: { title?: string }[] } }>(
		`${WIKIDATA}action=query&list=search&srlimit=1&srsearch=${encodeURIComponent(`haswbstatement:${idClaim}`)}`
	);
	const qid = found.query?.search?.[0]?.title ?? '';
	if (!/^Q\d+$/.test(qid)) return EMPTY;
	const sites = [...new Set([lang.split('-')[0], 'en'])].map((w) => `${w}wiki`).join('%7C');
	const data = await wikiJson<{ entities?: Record<string, Entity> }>(
		`${WIKIDATA}action=wbgetentities&props=sitelinks%7Cclaims%7Clabels%7Caliases&languages=${NAME_LANGS.join('%7C')}&sitefilter=${sites}&ids=${qid}`
	);
	const entity = data.entities?.[qid] ?? {};
	const [tags, text] = await Promise.all([genres(entity), biography(entity, lang)]);
	const names = [...Object.values(entity.labels ?? {}), ...Object.values(entity.aliases ?? {}).flat()]
		.map((n) => n.value ?? '')
		.filter(Boolean);
	return { name: entity.labels?.en?.value ?? null, names: [...new Set(names)], tags, ...text };
}

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);

export const GET: RequestHandler = async ({ url, request }) => {
	const origin = request.headers.get('origin');
	const deezer = url.searchParams.get('deezer') ?? '';
	const mbid = url.searchParams.get('mbid') ?? '';
	const asked = url.searchParams.get('lang') ?? '';
	const lang = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(asked) ? asked : 'en';
	const idClaim = /^\d{1,15}$/.test(deezer) ? `P2722=${deezer}` : isMbid(mbid) ? `P434=${mbid}` : null;
	if (!idClaim) return jsonResponse(EMPTY, origin);

	const cache = edgeCache();
	const cacheReq = new Request(url.toString());
	const hit = await cache?.match(cacheReq);
	if (hit) return jsonResponse(await hit.json(), origin, { ttl: TTL });

	try {
		const body = await about(idClaim, lang);
		await cache?.put(
			cacheReq,
			new Response(JSON.stringify(body), {
				status: 200,
				headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${TTL}` }
			})
		);
		return jsonResponse(body, origin, { ttl: TTL });
	} catch {
		return jsonResponse(EMPTY, origin); // an upstream failed: not cached, so the next visit retries
	}
};
