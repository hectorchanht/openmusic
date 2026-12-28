// FRICTION-GATE (2026-12-24 audit): what can be put back acts at once and offers Undo; the update
// banner can be closed; an update applies itself only when the reload interrupts nothing.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { warmModuleGraph } from '$lib/testing/warm-imports';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false }, registerPlugin: () => ({}) }));
const engine = vi.hoisted(() => ({ start: vi.fn(() => ({ stop: () => {}, syncNow: async () => {} })) }));
vi.mock('$lib/services/sync', () => ({
	checkFirstSync: vi.fn(async () => null),
	isReviewPending: vi.fn(() => false),
	resolveFirstSync: vi.fn(async () => {}),
	startSyncEngine: engine.start
}));
vi.mock('$service-worker', () => ({ build: [], files: [], version: 'v2', base: '' }));

// By variable: the worker has its own TS lib, so the app's type check must not follow this import.
const WORKER = '../../service-worker';
// Every test imports after vi.resetModules(); transform those graphs once, outside the 5 s test budget.
warmModuleGraph(() => Promise.all([import('./auth.svelte'), import('./searchHistory.svelte'), import('./swUpdate.svelte'), import('$lib/services/undo-toast')]),
	// Throws here (no worker `self` yet), which warmModuleGraph ignores; by then it is transformed.
	() => import(/* @vite-ignore */ WORKER));

const mem = new Map<string, string>();
const page = new EventTarget();
const doc = Object.assign(new EventTarget(), {
	visibilityState: 'visible',
	documentElement: { style: { setProperty: () => {} }, dataset: {} }
});
const USER = { id: 'u1', email: 'a@b.co' };
let calls: string[];
let serverSession: boolean;
let online: boolean;
let deployed: string;

beforeEach(() => {
	vi.useFakeTimers();
	vi.resetModules();
	mem.clear();
	calls = [];
	serverSession = true;
	online = true;
	deployed = 'v2';
	engine.start.mockClear();
	doc.visibilityState = 'visible';
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => mem.get(k) ?? null,
		setItem: (k: string, v: string) => void mem.set(k, String(v)),
		removeItem: (k: string) => void mem.delete(k)
	});
	vi.stubGlobal('document', doc);
	vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
	vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page));
	vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
		const path = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
		calls.push(path);
		if (!online) throw new TypeError('Failed to fetch');
		if (path === '/api/auth/logout') serverSession = false;
		if (path === '/api/auth/verify-code') {
			serverSession = true;
			return Response.json({ user: USER, token: null });
		}
		if (path === '/api/auth/session') return Response.json({ user: serverSession ? USER : null, supporter: null });
		if (path === '/_app/version.json') return Response.json({ version: deployed });
		return Response.json({});
	}));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('FRICTION-GATE sign-out acts at once and can be undone', () => {
	const boot = async () => {
		vi.resetModules();
		const { auth } = await import('./auth.svelte');
		await auth.load();
		await settle();
		return auth;
	};
	const logouts = () => calls.filter((c) => c === '/api/auth/logout').length;

	it('Undo within the window keeps the server session and restarts sync', async () => {
		const auth = await boot();
		const undo = auth.signOut(5000);
		expect(auth.user).toBeNull();
		await vi.advanceTimersByTimeAsync(4000);
		undo();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(auth.user).toEqual(USER);
		expect(logouts()).toBe(0);
		expect(engine.start).toHaveBeenCalledTimes(2);
		expect((await boot()).user).toEqual(USER);
	});

	it('without Undo the server session ends after the window, once; a late Undo does nothing', async () => {
		const auth = await boot();
		const undo = auth.signOut(5000);
		await vi.advanceTimersByTimeAsync(5000);
		expect(logouts()).toBe(1);
		undo();
		expect(auth.user).toBeNull();
		expect((await boot()).user).toBeNull();
	});

	it('closing the page inside the window ends the session right away', async () => {
		const auth = await boot();
		auth.signOut(5000);
		page.dispatchEvent(new Event('pagehide'));
		await settle();
		expect(logouts()).toBe(1);
		expect(serverSession).toBe(false);
	});

	it('a sign-out that never reached the server is finished on the next visit, never undone by it', async () => {
		const auth = await boot();
		online = false;
		auth.signOut(5000);
		await vi.advanceTimersByTimeAsync(60_000);
		expect((await boot()).user).toBeNull(); // still offline
		online = true;
		expect((await boot()).user).toBeNull();
		expect(serverSession).toBe(false);
	});

	it('signing in inside the window is not ended by the old timer', async () => {
		const auth = await boot();
		auth.signOut(5000);
		expect(await auth.verifyCode('a@b.co', '123456')).toBe('ok');
		await vi.advanceTimersByTimeAsync(60_000);
		expect(auth.user).toEqual(USER);
		expect(serverSession).toBe(true);
		expect(calls.indexOf('/api/auth/logout')).toBeLessThan(calls.indexOf('/api/auth/verify-code'));
	});
});

describe('FRICTION-GATE resets and recent searches can be undone', () => {
	it('Undo brings back every setting a reset changed, saved too', async () => {
		const { settings } = await import('./settings.svelte');
		const { toast } = await import('./toast.svelte');
		const { resetWithUndo } = await import('$lib/services/undo-toast');
		settings.load();
		settings.appLang = 'fr';
		settings.theme = 'light';
		settings.fontScaleTitle = 130;
		settings.homeHidden = ['x'] as unknown as typeof settings.homeHidden;
		settings.artistSkip = ['ja'] as unknown as typeof settings.artistSkip;
		settings.save();
		const before = mem.get('openmusic:settings:v1');
		resetWithUndo(() => {
			settings.resetGeneral();
			settings.resetAppearance();
			settings.resetHome();
			settings.resetTranslation();
			settings.resetPlayback();
		});
		expect(settings.fontScaleTitle).toBe(100);
		expect(mem.get('openmusic:settings:v1')).not.toBe(before);
		expect(toast.action).not.toBeNull();
		toast.act();
		expect(settings.fontScaleTitle).toBe(130);
		expect(settings.appLang).toBe('fr');
		expect(JSON.parse(mem.get('openmusic:settings:v1')!)).toEqual(JSON.parse(before!));
	});

	it('Undo restores removed searches, keeps newer ones, and lifts the delete marks', async () => {
		const { searchHistory } = await import('./searchHistory.svelte');
		const marks = () => (JSON.parse(mem.get('openmusic:library:v1') ?? '{}').deleted ?? []) as string[];
		for (const q of ['jay', 'eason', 'leehom']) {
			searchHistory.add(q);
			vi.advanceTimersByTime(1000);
		}
		const before = searchHistory.entries;
		searchHistory.clear();
		expect(marks()).toContain('q:jay');
		searchHistory.add('faye');
		searchHistory.restore(before);
		expect(searchHistory.entries.map((e) => e.query)).toEqual(['faye', 'leehom', 'eason', 'jay']);
		expect(marks().filter((k) => k.startsWith('q:'))).toEqual([]);
	});
});

describe('FRICTION-GATE update banner', () => {
	const MIN = 60_000;
	const boot = async (busy = false) => {
		vi.resetModules();
		const waiting = { postMessage: vi.fn() };
		const reg = { waiting, addEventListener: () => {}, update: async () => {} };
		vi.stubGlobal('navigator', {
			language: 'en-US',
			serviceWorker: { controller: {}, ready: Promise.resolve(reg), addEventListener: () => {}, removeEventListener: () => {} }
		});
		const { swUpdate } = await import('./swUpdate.svelte');
		const stop = swUpdate.init(() => busy);
		await settle();
		const away = (ms: number) => {
			doc.visibilityState = 'hidden';
			doc.dispatchEvent(new Event('visibilitychange'));
			vi.advanceTimersByTime(ms);
			expect(waiting.postMessage).not.toHaveBeenCalled(); // never while hidden
			doc.visibilityState = 'visible';
			doc.dispatchEvent(new Event('visibilitychange'));
			stop();
			return waiting.postMessage.mock.calls.map(([m]) => m.type);
		};
		return { swUpdate, stop, away };
	};

	it('closed stays closed for that build, and returns for the next one', async () => {
		const a = await boot();
		expect(a.swUpdate.updateReady).toBe(true);
		a.swUpdate.dismiss();
		expect(a.swUpdate.updateReady).toBe(false);
		a.stop();
		const b = await boot();
		expect(b.swUpdate.updateReady).toBe(false);
		b.stop();
		deployed = 'v3';
		const c = await boot();
		expect(c.swUpdate.updateReady).toBe(true);
		c.stop();
	});

	it('coming back after a long time away applies it, closed banner or not', async () => {
		const a = await boot();
		a.swUpdate.dismiss();
		expect(a.away(31 * MIN)).toEqual(['SKIP_WAITING_IF_ALONE']);
	});

	it('a short absence or a busy app never reloads', async () => {
		expect((await boot()).away(20 * MIN)).toEqual([]);
		expect((await boot(true)).away(31 * MIN)).toEqual([]);
	});

	it('the waiting worker takes over only when this is the only tab', async () => {
		const on: Record<string, (e: unknown) => void> = {};
		const skipWaiting = vi.fn();
		let tabs = 2;
		vi.stubGlobal('self', {
			addEventListener: (type: string, fn: (e: unknown) => void) => (on[type] = fn),
			skipWaiting,
			clients: { matchAll: async () => Array.from({ length: tabs }) },
			location: { origin: 'https://openmusic.lol' }
		});
		await import(/* @vite-ignore */ WORKER);
		const ask = async () => {
			let done: Promise<unknown> = Promise.resolve();
			on.message({ data: { type: 'SKIP_WAITING_IF_ALONE' }, waitUntil: (p: Promise<unknown>) => (done = p) });
			await done;
		};
		await ask();
		expect(skipWaiting).not.toHaveBeenCalled();
		tabs = 1;
		await ask();
		expect(skipWaiting).toHaveBeenCalledTimes(1);
	});
});

describe('FRICTION-GATE no new taxes', () => {
	const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => /\.(svelte|ts)$/.test(f) && !/\.test\.ts$/.test(f));
	const using = (re: RegExp) => files.filter((f) => re.test(readFileSync(join('src', f), 'utf8'))).sort();

	it('no native prompt box anywhere', () => {
		expect(using(/(?<![\w.])(?:window\.)?prompt\(/)).toEqual([]);
	});

	it('the confirm dialog is left for the library deletes only', () => {
		expect(using(/<ConfirmModal\b/)).toEqual(['routes/(app)/library/+page.svelte']);
	});
});
