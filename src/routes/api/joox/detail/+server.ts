// GET /api/joox/detail?msg=<words>&n=<position in that search> → one song with lyrics and play urls.
import type { RequestHandler } from './$types';
import type { Env } from '$lib/proxy/proxy-types';
import { corsPreflight } from '$lib/proxy/http';
import { jooxResponse } from '$lib/proxy/joox-response';
import { fetchJooxDetail } from '$lib/proxy/joox';

export const GET: RequestHandler = ({ url, request, platform }) =>
	jooxResponse(url, request, 600, () => fetchJooxDetail(url.searchParams, platform?.env as Env | undefined));

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
