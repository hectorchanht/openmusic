// conv-697 live check: on a deployed origin, the AI engine picker offers what the provider lists right now, and
// a refused key shows the provider's own words, never the key.
//   API   /api/ai-models for Cloudflare = the chat models of Cloudflare's own catalog; a wrong OpenAI / Groq key
//         comes back with that provider's sentence; a picked Cloudflare model answers a question
//   page  at 320 px: voice button → AI engine → GPT-OSS / Cloudflare list, then a wrong Groq key; the same
//         list and error in the lyrics settings of a playing song
// Usage: node scripts/provider-models-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { writeFileSync } from 'node:fs';
import { listModels } from '@dawn-studio/ai-cache';
import { launchChrome, sleep } from './headless-chrome.mjs';

const origin = process.argv[2];
const shots = process.argv[3];
const WRONG = 'gsk_live_check_wrong_key_0000000000';
const out = { origin, checks: {} };
const check = (name, ok, saw) => (out.checks[name] = { ok: !!ok, saw });
const post = async (path, body) => (await fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

const { send, ev, connectFirstPage, finish } = launchChrome('provider-models', { flags: ['--lang=en-US', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const until = async (expression, ms = 12_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
		const v = await ev(expression);
		if (v) return v;
	}
	throw new Error(`not on the page: ${expression}`);
};
const tap = (label) => until(`(() => { const b = [...document.querySelectorAll('.ai-engine button, .ai button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); b?.click(); return !!b; })()`);
const options = () => until(`(() => { const s = document.querySelector('.ai-engine select'); return s && [...s.options].map((o) => o.value); })()`);
const fits = () => ev(`document.querySelector('.ai-engine').scrollWidth <= document.querySelector('.ai-engine').clientWidth && document.querySelector('.ai-engine').getBoundingClientRect().right <= 320 && document.documentElement.scrollWidth <= 320`);
const shot = async (name) => {
	if (!shots) return;
	await ev(`document.querySelector('.ai-engine').scrollIntoView({ block: 'end' })`);
	await sleep(300);
	writeFileSync(`${shots}/${name}.png`, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
};

const click = (find) => until(`(() => { const b = ${find}; b?.click(); return !!b; })()`, 20_000);
const saveWrongKey = async () => {
	await tap('Groq');
	await until(`(() => { const i = document.querySelector('.ai-engine input'); if (!i) return false; i.value = ${JSON.stringify(WRONG)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
	await tap('Save key');
	return until(`document.querySelector('.ai-engine [role=alert]')?.textContent`);
};

try {
	const today = (await listModels('workers-ai')).map((m) => m.id);
	const [cf, voice, openai, groq] = await Promise.all([
		post('/api/ai-models', { engine: 'workers-ai' }),
		post('/api/ai-models', { engine: 'workers-ai', feature: 'voice' }),
		post('/api/ai-models', { engine: 'openai', apiKey: WRONG }),
		post('/api/ai-models', { engine: 'groq', apiKey: WRONG })
	]);
	check('api: Cloudflare list = its catalog', JSON.stringify(cf.models) === JSON.stringify(today), cf.detail ?? `${cf.models.length} models`);
	check('api: speech models', voice.speech?.length > 0, voice.speech);
	for (const [name, r] of Object.entries({ openai, groq }))
		check(`api: ${name} refuses a wrong key in its own words`, r.error === 'key' && /api key/i.test(r.detail) && !JSON.stringify(r).includes(WRONG.slice(0, 12)), r.detail);
	// Not every listed model can write JSON, so one of the first few big ones has to.
	const said = await Promise.all(
		today.filter((id) => /gpt-oss|glm|qwen|gemma-4/.test(id)).slice(0, 3).map(async (model) => {
			const r = await post('/api/translate', { lines: [`I miss you ${Date.now()} times`], to: 'fr', engine: 'workers-ai', model });
			return { model, ok: r.flags?.[0] === true, saw: r.detail ?? r.translated?.[0] };
		})
	);
	check('api: a picked model translates', said.some((r) => r.ok), said);

	await connectFirstPage();
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
	await send('Page.navigate', { url: origin + '/' });
	await until(`(() => { const b = document.querySelector('.voice-fab, button.voice, [data-voice-button]') ?? [...document.querySelectorAll('button')].find((x) => /voice|speak|talk/i.test(x.getAttribute('aria-label') ?? '')); b?.click(); return !!b; })()`, 20_000);
	await tap('AI engine');
	await tap('GPT-OSS');
	check('page: GPT-OSS models', (await options()).length > 1, await options());
	await tap('Cloudflare');
	await until(`document.querySelector('.ai-engine select')?.options.length > 10`);
	const shown = await options();
	check('page: every model Cloudflare lists is offered', today.every((id) => shown.includes(id) || id === voice.default), `${shown.length} options`);
	check('page: long list fits 320 px', await fits(), true);
	await shot('list-320');
	const alert = await saveWrongKey();
	check('page: the wrong key shows the words of Groq', alert.includes(groq.detail) && !alert.includes(WRONG), alert);
	check('page: error fits 320 px', await fits(), true);
	await shot('error-320');

	// Lyrics settings: a fresh visitor with translation on, inside a playing song.
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.clear(); localStorage.setItem('openmusic:settings:v1', JSON.stringify({ appLang: 'en', lyricsLang: 'fr' }));` });
	await send('Page.navigate', { url: origin + '/academy/chorus' });
	await click(`document.querySelector('.lesson .hear')`);
	await sleep(4000);
	await click(`document.querySelector('.np-open')`);
	await until(`document.querySelector('.np .lyrics p')`, 20_000);
	await sleep(1000);
	await click(`[...document.querySelectorAll('.lyr-set')].find((b) => b.offsetParent)`);
	await tap('Cloudflare');
	await until(`document.querySelector('.ai-engine select')?.options.length > 10`);
	const forLyrics = await options();
	check('lyrics: every model Cloudflare lists is offered', today.every((id) => forLyrics.includes(id)), `${forLyrics.length} options`);
	check('lyrics: long list fits 320 px', await fits(), true);
	await shot('lyrics-list-320');
	const said2 = await saveWrongKey();
	check('lyrics: the wrong key shows the words of Groq', said2.includes(groq.detail) && !said2.includes(WRONG), said2);
	await shot('lyrics-error-320');
	out.verdict = Object.values(out.checks).every((c) => c.ok) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	await finish(out);
}
