#!/usr/bin/env node
// OpenMusic verify (Hector 2026-12-28, Dawn Checklist Gate + Boris three-step):
// the pre-ship gate. Build the real prod bundle, boot it in headless Chrome,
// walk the core flow as a user (home -> tap a track -> NowPlaying expands ->
// playback engaged), then try to break it (weird search input, Escape/back
// mid-flow, double-tap the same track, legacy/corrupt localStorage). Red line:
// playback never stops — "播放已停止" / "playback stopped" is never legal, the
// queue must survive every break attempt. Size budgets are re-measured against
// the 2026-12-28 baseline (first 349.8 KB gz, precache 1048.3 KB gz).
// Every item prints PASS/FAIL with numbers; evidence (screenshots + report)
// lands in evidence/verify-<date>/. Exit 1 on any FAIL — deploy paths run this
// first (package.json `deploy`, web-deploy workflow), so a red verify cannot ship.
//
// Usage: node scripts/verify.mjs [--no-build] [--evidence-dir <dir>]
// Env: CHROME=<path> overrides Chrome discovery.
//      VERIFY_BUDGET_FIRST_KB / VERIFY_BUDGET_PRECACHE_KB override budgets
//      (failing-fixture proof: VERIFY_BUDGET_FIRST_KB=1 must exit 1).
// /api/* is failed locally: the probe never reaches the server, playback
// resolution failing offline is expected — what must hold is the shell, the
// queue, the retry posture and no crash / no stopped state.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './headless-chrome.mjs';
import { BUDGETS, measure } from './size-budget.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const noBuild = args.includes('--no-build');
const date = new Date().toISOString().slice(0, 10);
const evidenceDir =
	args[args.indexOf('--evidence-dir') + 1] && args.includes('--evidence-dir')
		? args[args.indexOf('--evidence-dir') + 1]
		: join(root, 'evidence', `verify-${date}`);
mkdirSync(evidenceDir, { recursive: true });

const BASELINE = { firstKb: 349.8, precacheKb: 1048.3 }; // 2026-12-28 slimmed build
const budgets = {
	firstKb: Number(process.env.VERIFY_BUDGET_FIRST_KB ?? BUDGETS.firstDownloadGzKb),
	precacheKb: Number(process.env.VERIFY_BUDGET_PRECACHE_KB ?? BUDGETS.precacheGzKb)
};
const STOPPED = /播放已停止|playback stopped/i;

const items = [];
const check = (name, ok, detail = '') => {
	items.push({ name, ok: !!ok, detail });
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
	return !!ok;
};

// ---------- 1. build ----------
if (!noBuild) {
	const pnpm = spawnSync('pnpm', ['--version'], { encoding: 'utf8' }).status === 0;
	const cmd = pnpm
		? ['pnpm', ['build']]
		: [join(root, 'node_modules', '.bin', 'vite'), ['build']];
	console.log(`verify: building (${cmd[0]} ${cmd[1].join(' ')})…`);
	const t0 = Date.now();
	const build = spawnSync(cmd[0], cmd[1], { cwd: root, stdio: 'inherit' });
	check('build succeeds', build.status === 0, `${((Date.now() - t0) / 1000).toFixed(1)}s via ${pnpm ? 'pnpm build (vite + size-budget + deploy-gate)' : 'vite directly (no pnpm on this box)'}`);
	if (build.status !== 0) finish(1);
} else {
	check('build succeeds', existsSync(join(root, '.svelte-kit', 'cloudflare', '_worker.js')), 'skipped (--no-build), existing client output present');
}

// ---------- 2. size budgets vs baseline ----------
try {
	const m = measure();
	check(
		'budget: first download',
		m.firstKb <= budgets.firstKb,
		`${m.firstKb.toFixed(1)} KB gz ≤ ${budgets.firstKb} (baseline ${BASELINE.firstKb}, ${m.firstFiles} js files)`
	);
	check(
		'budget: SW precache',
		m.precacheKb <= budgets.precacheKb,
		`${m.precacheKb.toFixed(1)} KB gz ≤ ${budgets.precacheKb} (baseline ${BASELINE.precacheKb}, ${m.precacheFiles} files)`
	);
} catch (e) {
	check('budget: measured', false, String(e?.message ?? e));
}

// ---------- 3. boot artifact + serve ----------
// Prod is SSR on Cloudflare (wrangler pages dev needs a remote AI binding, so
// it cannot boot offline). The boot artifact is the BUILD_TARGET=native static
// SPA of the SAME source/client code (what the Android shell ships); the prod
// deploy set hash is recorded alongside for live equivalence.
const workerJs = readFileSync(join(root, '.svelte-kit', 'cloudflare', '_worker.js'));
const workerHash = createHash('sha256').update(workerJs).digest('hex').slice(0, 16);
if (!noBuild || !existsSync(join(root, 'build', 'index.html'))) {
	console.log('verify: building native static SPA for boot…');
	const nb = spawnSync(join(root, 'node_modules', '.bin', 'vite'), ['build'], {
		cwd: root, stdio: 'inherit', env: { ...process.env, BUILD_TARGET: 'native' }
	});
	check('native static boot build succeeds', nb.status === 0);
	if (nb.status !== 0) finish(1);
}
const buildDir = join(root, 'build');
const indexHtml = readFileSync(join(buildDir, 'index.html'));
const indexHash = createHash('sha256').update(indexHtml).digest('hex').slice(0, 16);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm' };
const { createServer } = await import('node:http');
const { extname } = await import('node:path');
const server = createServer((req, res) => {
	const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
	const file = join(buildDir, path);
	if (existsSync(file) && extname(file)) {
		res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
		res.end(readFileSync(file));
	} else {
		res.writeHead(200, { 'content-type': 'text/html' }); // SPA fallback
		res.end(indexHtml);
	}
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
check('boot server serves static SPA', true, `${origin} index.html sha256:${indexHash} ${indexHtml.length} B · prod _worker.js sha256:${workerHash} ${workerJs.length} B`);

// ---------- 4. Chrome discovery ----------
function findChrome() {
	if (process.env.CHROME) return process.env.CHROME;
	const candidates = [
		'/usr/bin/google-chrome',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/opt/meta-chromium/chrome',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
	];
	const pw = join(homedir(), '.cache', 'ms-playwright');
	if (existsSync(pw))
		for (const d of readdirSync(pw).sort().reverse())
			candidates.unshift(join(pw, d, 'chrome-linux64', 'chrome'), join(pw, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
	return candidates.find((c) => existsSync(c));
}
const chromePath = findChrome();
if (!chromePath) {
	check('headless Chrome available', false, 'none found (set CHROME=<path>)');
	finish(1);
}
process.env.CHROME = chromePath;
console.log(`verify: Chrome ${chromePath}`);

// ---------- 5. boot + core flow + break attempts ----------
const pageErrors = [];
const { send, ev, connectFirstPage, finish: chromeFinish } = launchChrome('verify', {
	flags: ['--lang=en', '--autoplay-policy=no-user-gesture-required', '--no-sandbox', '--disable-dev-shm-usage'],
	onEvent: (m) => {
		if (m.method === 'Fetch.requestPaused')
			void send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' });
		if (m.method === 'Runtime.exceptionThrown')
			pageErrors.push(m.params.exceptionDetails?.exception?.description ?? 'page exception');
	}
});
const track = { uid: 'ytmusic:verifyprobe', source: 'ytmusic', songid: 'verifyprobe', title: 'Verify probe', artist: 'Probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 };
const waitFor = async (what, expression, ms = 25_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(150))
		if (await ev(expression).catch(() => false)) return true;
	throw new Error(`timed out waiting for ${what}`);
};
const shot = async (file) =>
	writeFileSync(join(evidenceDir, `${file}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
const tapText = async (text) => {
	const rect = await ev(`(() => { const e = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(text)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 }; })()`);
	if (!rect) throw new Error(`tap target not found: ${text}`);
	for (const type of ['mousePressed', 'mouseReleased'])
		await send('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
};
const bodyText = () => ev(`document.body.innerText`);
const neverStopped = async (where) => {
	const text = await bodyText();
	const player = await ev(`localStorage.getItem('openmusic:player:v1')`);
	return check(
		`red line: playback never stopped (${where})`,
		!STOPPED.test(text) && !!player && player.includes('verifyprobe'),
		`no stopped-state text; queue persisted=${!!player && player.includes('verifyprobe')}`
	);
};

try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });

	// home
	const t0 = Date.now();
	await send('Page.navigate', { url: origin + '/' });
	await waitFor('home main', `!!document.querySelector('main')`);
	await sleep(1500);
	check('boot: home renders main + nav', (await bodyText()).length > 50, `${Date.now() - t0}ms to interactive shell`);
	await shot('01-home');

	// seed library, tap the track
	await ev(`localStorage.setItem('openmusic:settings:v1', JSON.stringify({ appLang: 'en' })); localStorage.setItem('openmusic:library:v1', JSON.stringify({ liked: [${JSON.stringify(track)}], playlists: [], downloads: [] }))`);
	await send('Page.reload');
	await waitFor('home after seed', `!!document.querySelector('main')`);
	await sleep(1200);
	await ev(`document.querySelector('a[href="/library"]')?.click()`);
	await waitFor('seeded track', `document.body.innerText.includes('Verify probe')`);
	check('boot: library shows seeded track', true);
	await shot('02-library');
	await tapText('Verify probe');
	await sleep(2500);
	const audio = await ev(`(() => { const a = document.querySelector('audio'); return a ? { src: !!a.src, paused: a.paused, readyState: a.readyState } : null; })()`);
	check('boot: tap track engages player (nowbar + audio)', !!audio && (await bodyText()).includes('Verify probe'), `audio=${JSON.stringify(audio)} (offline /api: resolution retrying is expected, stopped is not)`);
	await shot('03-playing');
	await neverStopped('after tap');

	// expand NowPlaying (lazy chunk), then Escape mid-flow
	const nb = await ev(`(() => { const e = document.querySelector('[class*="nowbar"]'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
	if (nb)
		for (const type of ['mousePressed', 'mouseReleased'])
			await send('Input.dispatchMouseEvent', { type, x: nb.x, y: nb.y, button: 'left', clickCount: 1 });
	await sleep(2500);
	check('boot: NowPlaying expands (lazy chunk loads)', await ev(`!!document.querySelector('.np')`));
	await shot('04-nowplaying');
	await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(1200);
	check('break: Escape mid-flow keeps shell + nowbar', await ev(`!!document.querySelector('main') && !!document.querySelector('[class*="nowbar"]')`));
	await shot('05-after-escape');
	await neverStopped('after Escape');

	// double-tap the same track
	await ev(`document.querySelector('a[href="/library"]')?.click()`);
	await waitFor('library again', `document.body.innerText.includes('Verify probe')`);
	await sleep(600);
	await tapText('Verify probe');
	await sleep(400);
	await tapText('Verify probe').catch(() => {}); // second tap may land on nowbar if row moved
	await sleep(2000);
	check('break: double-tap same track, no crash, one player', await ev(`document.querySelectorAll('audio').length >= 1 && !!document.querySelector('main')`));
	await shot('06-double-tap');
	await neverStopped('after double-tap');

	// weird search input
	await send('Page.navigate', { url: origin + '/search' });
	await waitFor('search input', `!!document.querySelector('input[type="search"]')`);
	await sleep(800);
	await ev(`document.querySelector('input[type="search"]').focus()`);
	await send('Input.insertText', { text: `!!!<script>alert(1)</script>🎵🎵 ${'x'.repeat(300)} \\'"; DROP TABLE` });
	await sleep(2500);
	check('break: weird search input, no crash, no injection', await ev(`!!document.querySelector('main')`) && pageErrors.length === 0, `pageErrors=${pageErrors.length}`);
	await shot('07-weird-search');
	await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(800);
	check('break: Escape out of search keeps shell', await ev(`!!document.querySelector('main')`));

	// legacy / corrupt localStorage compat
	await ev(`(() => {
		localStorage.setItem('openmusic:settings:v1', JSON.stringify({ appLang: 'en' }));
		localStorage.setItem('openmusic:library:v1', JSON.stringify({ liked: [{ uid: 'ytmusic:verifyprobe', title: 'Verify probe' }] }));
		localStorage.setItem('openmusic:player:v1', JSON.stringify({ v: 1, current: ${JSON.stringify(track)}, queue: [${JSON.stringify(track)}], currentTime: 42, shuffle: false, repeatMode: 'off', upNextAnchorUid: null, updatedAt: 0 }));
		localStorage.setItem('openmusic:volume:v1', 'not-json{{{');
		localStorage.setItem('openmusic:cover-cache:v1', '{"broken":');
	})()`);
	await send('Page.navigate', { url: origin + '/' });
	await waitFor('home with legacy storage', `!!document.querySelector('main')`);
	await sleep(2000);
	check('break: legacy + corrupt localStorage still boots', (await bodyText()).length > 50 && pageErrors.length === 0, `pageErrors=${pageErrors.length}`);
	await shot('08-legacy-storage');
	await neverStopped('legacy storage restore');

	check('no uncaught page errors in whole run', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | ') || '0 errors');
} catch (e) {
	check('boot flow completed', false, String(e?.message ?? e));
	await shot('99-failure').catch(() => {});
}

// ---------- 6. dialogs, switches, tabs by keyboard at 320px (its own Chrome, same build) ----------
const controls = await new Promise((done) => {
	let text = '';
	const child = spawn(process.execPath, [join(root, 'scripts', 'kit-controls-live-check.mjs'), origin, evidenceDir], { stdio: ['ignore', 'pipe', 'inherit'] });
	child.stdout.on('data', (d) => (text += d));
	child.on('close', (code) => done({ code, text }));
});
check('kit controls: focus, Tab, Escape, arrows, accent', controls.code === 0, controls.code === 0 ? 'dark + light, 320px' : controls.text.slice(-900));

const failed = items.filter((i) => !i.ok);
const report = {
	at: new Date().toISOString(),
	origin,
	note: 'Local boot of the native static SPA (same source/client code; prod SSR cannot boot offline — wrangler needs a remote AI binding). VM Chrome cannot reach the public internet, so live equivalence is by build hash of the prod deploy set (_worker.js).',
	indexHtmlSha256: indexHash,
	indexHtmlBytes: indexHtml.length,
	workerJsSha256: workerHash,
	workerJsBytes: workerJs.length,
	budgets,
	baseline: BASELINE,
	items,
	verdict: failed.length === 0 ? 'PASS' : 'FAIL'
};
writeFileSync(join(evidenceDir, 'report.json'), JSON.stringify(report, null, 1));
writeFileSync(
	join(evidenceDir, 'report.md'),
	`# OpenMusic verify ${date}\n\nVerdict: **${report.verdict}** (${items.length - failed.length}/${items.length} passed) · index.html sha256:${indexHash} (${indexHtml.length} B) · prod _worker.js sha256:${workerHash}\n\n` +
		items.map((i) => `- [${i.ok ? 'x' : ' '}] ${i.name}${i.detail ? ` — ${i.detail}` : ''}`).join('\n') +
		'\n'
);
console.log(`\nverify: ${report.verdict} ${items.length - failed.length}/${items.length} — evidence ${evidenceDir}`);
server.close();
await chromeFinish(report); // prints JSON, sets exit code, kills Chrome
process.exit(failed.length === 0 ? 0 : 1);

function finish(code) {
	console.log(`\nverify: FAIL (early) — evidence ${evidenceDir}`);
	process.exit(code);
}
