import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { render } from 'svelte/server';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import CircleAlert from '@lucide/svelte/icons/circle-alert';
import Download from '@lucide/svelte/icons/download';
import Sparkles from '@lucide/svelte/icons/sparkles';
import Wrench from '@lucide/svelte/icons/wrench';
import StatusCard from './StatusCard.svelte';

// STATUS-CARD-LAYOUT (Hector 2026-11-23, quick-261201-canoncard) — NO SILENT BREAKAGE gate for
// the Library → Downloads status cards. Hector's phone showed the upgrade card with its title
// squeezed into a one-word-per-line column and the action pill laid ON TOP of the text.
// This renders the REAL StatusCard (SSR markup + its injected CSS) in real headless Chrome at
// 320 and 360px and measures it. FAILS if, at any of those widths, for any card state:
//   - the action button's box intersects the title's (or the readout's) box,
//   - the title column is narrower than 50% of the card,
//   - the button is under 44px tall or does not span the card's content width,
//   - the page scrolls horizontally,
//   - a disabled/busy button is see-through (opacity < 1).
// Needs Chrome/Chromium: CHROME_PATH, or the standard macOS / Linux install paths. Missing
// Chrome FAILS the test (set OPENMUSIC_SKIP_BROWSER_GATES=1 to skip deliberately, never silently).

const CHROME_CANDIDATES = [
	process.env.CHROME_PATH,
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Chromium.app/Contents/MacOS/Chromium',
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser'
].filter(Boolean) as string[];
const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
const skip = process.env.OPENMUSIC_SKIP_BROWSER_GATES === '1';

type Rect = { x: number; y: number; w: number; h: number };
type Measure = {
	card: Rect; title: Rect; detail: Rect | null; btn: Rect;
	cardPadL: number; cardPadR: number; scrollW: number; innerW: number;
	btnOpacity: number; btnBg: string; btnDisabled: boolean;
};

const noop = () => {};
// The real worst cases: the screenshot's numbers, the longest locale strings we ship.
const CASES = [
	{ name: 'upgrade busy (screenshot state)', props: { icon: Sparkles, actionIcon: Download, title: 'Upgrading to original versions', detail: '1 of 1,576 songs', actionLabel: 'Re-download original versions', busy: true, onaction: noop } },
	{ name: 'upgrade idle', props: { icon: Sparkles, actionIcon: Download, title: 'Upgrade to original versions', detail: '1,576 songs · 6.2 GB', actionLabel: 'Re-download original versions', busy: false, onaction: noop } },
	{ name: 'upgrade busy, long locale (ru)', props: { icon: Sparkles, actionIcon: Download, title: 'Обновление до оригинальных версий', detail: '1 576 из 1 576 песен', actionLabel: 'Перезагрузить оригинальные версии', busy: true, onaction: noop } },
	{ name: 'upgrade idle, long locale (de)', props: { icon: Sparkles, actionIcon: Download, title: 'Auf Originalversionen upgraden', detail: '1.576 Songs · 6,2 GB', actionLabel: 'Originalversionen erneut laden', busy: false, onaction: noop } },
	{ name: 'heal idle', props: { icon: CircleAlert, actionIcon: Wrench, title: '27 failed downloads', actionLabel: 'Heal all', busy: false, onaction: noop } },
	{ name: 'missing busy, stoppable (ru)', props: { icon: CircleAlert, actionIcon: Download, title: 'Повторно загрузить недостающие песни (1 576)', detail: '3 / 1 576', actionLabel: 'x', busy: true, onaction: noop, onstop: noop, stopLabel: 'Stop' } },
	{ name: 'heal busy', props: { icon: CircleAlert, actionIcon: Wrench, title: 'Healing 3/27', actionLabel: 'Heal all', busy: true, onaction: noop } }
];
const WIDTHS = [320, 360];

function pageFor(props: (typeof CASES)[number]['props']): string {
	const out = render(StatusCard, { props });
	// App shell approximation: 16px page gutters, the app's surface tokens.
	return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{--color-surface-2:#1c1c1f;--color-text:#fff;--color-text-muted:#9a9aa0;--color-primary:#e5484d;--color-background-muted:#2a2a2e;--color-danger-text:#ff6b6b}
html,body{margin:0;background:#111;color:#fff;font-family:system-ui,-apple-system,Roboto,sans-serif}main{padding:16px}</style>
${out.head}</head><body><main>${out.body}</main></body></html>`;
}

// ---- minimal CDP client (Node's global WebSocket; no new dependencies) ----
let chrome: ChildProcess | null = null;
let profile = '';
let ws: WebSocket | null = null;
let seq = 0;
const pending = new Map<number, (v: { result?: unknown; error?: unknown }) => void>();
function send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
	const id = ++seq;
	return new Promise((resolve, reject) => {
		pending.set(id, (m) => (m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result as T)));
		ws!.send(JSON.stringify({ id, method, params }));
	});
}

async function measure(html: string, width: number): Promise<Measure> {
	await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 2, mobile: true });
	const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
	await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
	const { result } = await send<{ result: { value: Measure } }>('Runtime.evaluate', {
		returnByValue: true,
		expression: `(() => {
			const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
			const card = document.querySelector('[data-status-card]');
			const btn = document.querySelector('[data-sc-btn]');
			const cs = getComputedStyle(card), bs = getComputedStyle(btn);
			return { card: r(card), title: r(document.querySelector('[data-sc-title]')), detail: r(document.querySelector('[data-sc-detail]')), btn: r(btn),
				cardPadL: parseFloat(cs.paddingLeft), cardPadR: parseFloat(cs.paddingRight),
				scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
				btnOpacity: parseFloat(bs.opacity), btnBg: bs.backgroundColor, btnDisabled: btn.disabled };
		})()`
	});
	return result.value;
}

const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe.skipIf(skip)('STATUS-CARD-LAYOUT: stacked status cards never overlap at phone widths', () => {
	beforeAll(async () => {
		expect(chromePath, 'Chrome/Chromium not found — set CHROME_PATH (or OPENMUSIC_SKIP_BROWSER_GATES=1 to skip on purpose)').toBeTruthy();
		profile = mkdtempSync(join(tmpdir(), 'om-statuscard-'));
		chrome = spawn(chromePath!, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--no-sandbox', 'about:blank'], { stdio: 'ignore' });
		let port = '';
		for (let i = 0; i < 300 && !port; i++) {
			await new Promise((r) => setTimeout(r, 100));
			try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* not up yet */ }
		}
		expect(port, 'Chrome DevTools port').toBeTruthy();
		const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
		const page = targets.find((t) => t.type === 'page');
		expect(page, 'a page target').toBeTruthy();
		ws = new WebSocket(page!.webSocketDebuggerUrl);
		await new Promise((res, rej) => { ws!.onopen = res; ws!.onerror = rej; });
		ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); } };
		await send('Page.enable');
		await send('Runtime.enable');
	}, 60_000);

	afterAll(() => {
		try { ws?.close(); } catch { /* closing */ }
		try { chrome?.kill('SIGKILL'); } catch { /* gone */ }
		if (profile) try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
	});

	for (const c of CASES) {
		for (const width of WIDTHS) {
			it(`${c.name} @ ${width}px: button below title, no overlap, title ≥ 50% card, ≥44px, no h-scroll`, async () => {
				const m = await measure(pageFor(c.props), width);
				expect(intersects(m.btn, m.title), `button overlaps title ${JSON.stringify(m)}`).toBe(false);
				if (m.detail) {
					expect(intersects(m.btn, m.detail), 'button overlaps readout').toBe(false);
					expect(intersects(m.title, m.detail), 'title overlaps readout').toBe(false);
				}
				expect(m.btn.y, 'button sits below the title (stacked)').toBeGreaterThanOrEqual(m.title.y + m.title.h);
				expect(m.title.w / m.card.w, 'title column ≥ 50% of the card').toBeGreaterThanOrEqual(0.5);
				expect(m.btn.h, 'tap target ≥ 44px').toBeGreaterThanOrEqual(44);
				expect(Math.abs(m.btn.w - (m.card.w - m.cardPadL - m.cardPadR)), 'button spans the card').toBeLessThanOrEqual(1);
				expect(m.scrollW, 'no horizontal overflow').toBeLessThanOrEqual(m.innerW);
				expect(m.card.x + m.card.w, 'card inside the viewport').toBeLessThanOrEqual(m.innerW);
				expect(m.title.h, 'title clamps at 2 lines').toBeLessThanOrEqual(2 * 0.875 * 16 * 1.3 + 1);
				if (c.props.busy) {
					// a cancellable run keeps its button live: it IS the Stop control
					expect(m.btnDisabled, 'busy disables the action unless it is Stop').toBe(!('onstop' in c.props));
					expect(m.btnOpacity, 'busy button is opaque, never see-through').toBe(1);
					expect(m.btnBg).not.toMatch(/rgba\(.*,\s*0(\.\d+)?\)$|transparent/);
				}
			});
		}
	}
});
