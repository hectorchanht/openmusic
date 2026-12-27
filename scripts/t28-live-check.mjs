// T28 live check: on a deployed origin, tap Settings → Activity → Upload while /api/diag is HELD,
// read the button 600ms later (must be disabled + aria-busy + in-place spinner, same size), then
// answer the held request with a fake 401 (never reaches the server) and read it again (must be
// enabled, icon back). Usage: node scripts/t28-live-check.mjs <origin>   (e.g. https://openmusic.lol)
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL. design-lint T28 / conv-558.
import { launchChrome, sleep } from './headless-chrome.mjs';

const origin = process.argv[2];
const listeners = [];
const { send, ev, connectFirstPage, finish } = launchChrome('t28', { onEvent: (msg) => listeners.forEach((f) => f(msg)) });

const out = { origin };
try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Page.navigate', { url: origin + '/' });
	await sleep(3000);
	await ev(`localStorage.setItem('openmusic:diag:v1','t28-live-check-not-a-token'); localStorage.setItem('openmusic:action-log:v1', JSON.stringify([{t:Date.now(),ev:'t28.live-check'}])); true`);
	let held = null;
	listeners.push((m) => { if (m.method === 'Fetch.requestPaused') held = m.params; });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/diag*', requestStage: 'Request' }] });
	await send('Page.navigate', { url: origin + '/settings/activity' });
	await sleep(3500);
	const READ = `(() => { const b = [...document.querySelectorAll('button.item')].find(x => /upload/i.test(x.getAttribute('aria-label')||'') || x.querySelector('.lucide-upload, [data-busy-icon]'));
		if (!b) return { found: false, buttons: [...document.querySelectorAll('button')].map(x=>x.getAttribute('aria-label')).slice(0,20) };
		const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); const spin = b.querySelector('[data-busy-icon]');
		return { found: true, label: b.getAttribute('aria-label'), disabled: b.disabled, ariaBusy: b.getAttribute('aria-busy'), spinner: !!spin,
			spinnerAnim: spin ? getComputedStyle(spin).animationName : null, uploadIcon: !!b.querySelector('.lucide-upload'), w: Math.round(r.width), h: Math.round(r.height), opacity: cs.opacity }; })()`;
	out.before = await ev(READ);
	await ev(`(() => { const b = [...document.querySelectorAll('button.item')].find(x => x.querySelector('.lucide-upload')); b.click(); return true })()`);
	await sleep(600);
	out.heldRequest = held ? held.request.method + ' ' + held.request.url : null;
	out.pending = await ev(READ);
	if (held) await send('Fetch.fulfillRequest', { requestId: held.requestId, responseCode: 401, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from('{"error":"t28 live check"}').toString('base64') });
	await sleep(800);
	out.settled = await ev(READ);
	const p = out.pending, b = out.before, s = out.settled;
	out.verdict = !!(held && p?.disabled && p?.ariaBusy === 'true' && p?.spinner && !p?.uploadIcon && p.w === b.w && p.h === b.h && p.opacity === '1' && s && !s.disabled && !s.spinner && s.uploadIcon) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	await finish(out);
}
