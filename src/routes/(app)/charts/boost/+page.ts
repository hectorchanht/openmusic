// /charts/boost — the fan Boost Chart (粉絲推歌榜, openmusic-boost-chart v1).
// A PUBLIC SHAREABLE surface: LINK MEDIA CARD FROM DAY ONE (the item's build note — a bare link is
// a launch-blocking defect). Same per-route SSR opt-in as the album/song entity pages: the root
// layout stays ssr=false; this subtree renders server-side so PageOg's og:* / twitter:* tags reach
// non-JS crawlers. The card image is the static 1200×630 /og-boost.jpg on the REQUEST origin
// (https-gated by buildOg; a non-https dev origin falls back to the site card). The page module has
// no top-level window/document/localStorage access — all of it lives in onMount / handlers.
import { buildOg } from '$lib/services/share';
import type { PageLoad } from './$types';

export const ssr = true;
export const prerender = false;

export const load: PageLoad = ({ url }) => {
	const og = buildOg({ title: 'OpenMusic Fan Chart · 粉絲推歌榜', cover: `${url.origin}/og-boost.jpg`, type: 'website' });
	og.description = 'Songs pushed up by fans this week — one boost per fan. Free forever, rank never for sale.';
	return { og };
};
