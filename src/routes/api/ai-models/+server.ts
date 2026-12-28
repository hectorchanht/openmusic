// The live model list of an AI engine (conv-697).
// POST { engine, apiKey?, feature } → { models, speech, default, speechDefault } or, when the provider
// did not give a list, { models: [], speech: [], default, speechDefault, error, detail } with its own
// words in `detail`. POST because the listener's key travels in the body. Always 200, never cached.
import type { RequestHandler } from './$types';
import { jsonResponse } from '$lib/proxy/http';
import { engineError, parsePick } from '$lib/proxy/ai-engine';
import { DEFAULT_MODELS, engineModels } from '$lib/proxy/ai-models';

export const POST: RequestHandler = async ({ request }) => {
	const origin = request.headers.get('origin');
	const reply = (body: object, status = 200) => jsonResponse(body, origin, { status, cacheControl: 'no-store' });
	const body = (await request.json().catch(() => null)) as { engine?: unknown; apiKey?: unknown; feature?: unknown } | null;
	const feature = body?.feature === 'voice' ? 'voice' : 'translate';
	const pick = parsePick({ engine: body?.engine, apiKey: body?.apiKey }, feature);
	if (typeof pick === 'string') return reply({ models: [], speech: [], error: pick });
	const defaults = DEFAULT_MODELS[pick.engine];
	if (!defaults) return reply({ models: [], speech: [], error: 'failed' }, 400);
	const today = { default: defaults[feature], speechDefault: defaults.speech };
	try {
		const { chat, speech } = await engineModels(pick.engine, pick.apiKey);
		const ids = (list: { id: string }[]) => list.map((m) => m.id);
		return reply({ models: ids(chat), speech: feature === 'voice' ? ids(speech) : [], ...today });
	} catch (e) {
		const { code, detail } = engineError(e);
		return reply({ models: [], speech: [], ...today, error: code, detail });
	}
};
