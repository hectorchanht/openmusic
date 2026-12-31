// GET /api/kuwo/stream/<songid>?level=<tier>: the bytes of one kuwo song through our edge, for a listener whose
// own path to kuwo's CDN has stalled ($lib/proxy/audio-relay). Normal playback goes straight to the CDN.
// The upstream url comes from our resolver (which refuses kuwo's "not licensed" clip) and must be a
// *.kuwo.cn one; the request can name neither.
import type { RequestHandler } from './$types';
import { relayAudio } from '$lib/proxy/audio-relay';
import { corsHeaders, corsPreflight } from '$lib/proxy/http';
import { fetchKuwoDetail, isAllowedKuwoAudioUrl } from '$lib/proxy/kuwo';

const LEVELS = ['128k', '320k', 'zp'];

export const GET: RequestHandler = async ({ params, url, request, platform }) => {
	const headers = corsHeaders(request.headers.get('origin'));
	const id = params.songid;
	const level = url.searchParams.get('level') ?? '';
	if (!/^\d{1,12}$/.test(id) || !LEVELS.includes(level)) return new Response('bad id or level', { status: 400, headers });
	return relayAudio(request, {
		cacheKey: `${url.origin}/api/kuwo/stream/${id}?level=${level}`,
		headers,
		waitUntil: (p) => platform?.ctx?.waitUntil(p),
		resolveUrl: async () => {
			const { body } = await fetchKuwoDetail(id, level);
			const audio = (body as { data?: { url?: unknown } } | null)?.data?.url;
			return isAllowedKuwoAudioUrl(audio) ? audio : null;
		}
	});
};

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
