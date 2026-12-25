// GET /api/glossary — the glossary for sibling products (openmusic-academy-tap-to-define).
//
// "One source" across products: a sibling reads this, it never keeps a copy. Public, static data;
// the text is the same dictionary keys the app's sheet and Academy render.
import type { RequestHandler } from './$types';
import { loadAllLocales } from '$lib/i18n';
import { GLOSSARY, KNOWN_SONGS, academyHref, termKey } from '$lib/data/glossary';

// Any origin may read it: public text, no user data, plain GET (no preflight).
export const GET: RequestHandler = async ({ url }) => {
	const dicts = Object.entries(await loadAllLocales());
	const terms = GLOSSARY.map((g) => {
		const { artist, title } = KNOWN_SONGS[g.example.song];
		return {
			id: g.id,
			kind: g.kind,
			lesson: new URL(academyHref(g.id), url).href,
			example: { artist, title },
			text: Object.fromEntries(
				dicts.map(([lang, d]) => [lang, { name: d[termKey(g.id, 'name')], def: d[termKey(g.id, 'def')], listen: d[termKey(g.id, 'listen')] }])
			)
		};
	});
	return new Response(JSON.stringify({ v: 1, terms }), {
		headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600' }
	});
};
