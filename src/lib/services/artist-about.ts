// An artist's biography and genres from Wikipedia / Wikidata (/api/artist-about), with Last.fm as the
// last resort. The artist is found by id: the Deezer profile, or the MusicBrainz identity for a CJK
// name, whose Deezer profile is often a namesake's. Never throws.
import { cached } from './ttl-cache';
import { apiFetch } from './api-base';
import { combinedSignal } from './abort-signal';
import { deezerArtist } from './deezer';
import { mbArtist } from './musicbrainz';
import { isCjkName } from './discography-source';
import { enrichArtist, type EnrichResult } from './lastfm';
import { normField } from './dedupe';
import { ensureFoldReady } from './zh-convert';

interface About {
	name: string | null;
	names: string[];
	tags: string[];
	bio: string | null;
	bioUrl: string | null;
}
const NONE: About = { name: null, names: [], tags: [], bio: null, bioUrl: null };
/** The edge asks Wikidata and Wikipedia one after the other. */
const TIMEOUT_MS = 12_000;
const TTL_MS = 24 * 60 * 60 * 1000;

async function aboutById(id: Record<string, string>, lang: string): Promise<About> {
	const qs = new URLSearchParams({ ...id, lang }).toString();
	return cached(
		`about:${qs}`,
		TTL_MS,
		async () => {
			const res = await apiFetch(`/api/artist-about?${qs}`, { signal: combinedSignal(TIMEOUT_MS) });
			if (!res.ok) throw new Error(String(res.status));
			return { ...NONE, ...((await res.json()) as Partial<About>) };
		},
		(a) => a.name !== null
	).catch(() => NONE);
}

/** Only an artist who goes by the asked name: no biography beats someone else's. */
const sameName = (asked: string, names: (string | null | undefined)[]) =>
	names.some((n) => !!n && normField(n) === normField(asked));

async function byDeezer(name: string, lang: string): Promise<About> {
	const dz = await deezerArtist(name);
	if (!dz?.id) return NONE;
	// Deezer files CJK artists under a romanised name, so Wikidata's other names count too.
	const about = await aboutById({ deezer: String(dz.id) }, lang);
	return sameName(name, [dz.name, ...about.names]) ? about : NONE;
}

async function byMusicBrainz(name: string, lang: string): Promise<About> {
	const who = await mbArtist(name);
	if (!who.mbid) return NONE;
	const about = await aboutById({ mbid: who.mbid }, lang);
	return sameName(name, [who.name, ...Object.values(who.names), ...about.names]) ? about : NONE;
}

/** Biography in `lang` (else English) and genres. */
export async function artistAbout(name: string, lang: string): Promise<EnrichResult> {
	await ensureFoldReady(); // 周杰倫 and 周杰伦 are one name only once the script table is loaded
	for (const find of isCjkName(name) ? [byMusicBrainz, byDeezer] : [byDeezer, byMusicBrainz]) {
		const { tags, bio, bioUrl } = await find(name, lang);
		if (bio || tags.length) return { tags, bio, bioUrl, lastfmArt: null };
	}
	return enrichArtist(name);
}

/** The artist's own spelling of a name, for artist-lookup-key.ts. */
export async function artistProperName(name: string, lang: string): Promise<string | null> {
	return (await byDeezer(name, lang)).name;
}
