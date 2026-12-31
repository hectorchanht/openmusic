// GET /api/joox/search?msg=<words> → { code: 200, data: { songs: [...] } } in apicx field names.
import type { RequestHandler } from './$types';
import type { Env } from '$lib/proxy/proxy-types';
import { corsPreflight } from '$lib/proxy/http';
import { jooxResponse } from '$lib/proxy/joox-response';
import { searchJoox } from '$lib/proxy/joox';

export const GET: RequestHandler = ({ url, request, platform }) =>
	jooxResponse(url, request, 300, () => searchJoox(url.searchParams, platform?.env as Env | undefined));

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
