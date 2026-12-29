// A like made offline, then an app restart: the real library store with the real action pipeline, in
// the order the app loads them (library at import, actionPipeline.init() in the app layout's mount).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';
import { warmModuleGraph } from '$lib/testing/warm-imports';

const m = vi.hoisted(() => ({ trackLike: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/analytics', async (orig) => ({
	...(await orig<typeof import('$lib/analytics')>()),
	trackLike: m.trackLike
}));

warmModuleGraph(() => import('./library.svelte'));

const STORE_KEY = 'openmusic:action-pipeline:v1';
const pending = {
	id: 1,
	lane: 'like',
	kind: 'like',
	key: 'qq:1',
	title: 'T',
	artist: 'A',
	state: 'offline-queued',
	progress: null,
	createdAt: 1,
	payload: { track: { uid: 'qq:1', title: 'T', artist: 'A', source: 'qq' }, liked: true }
};
let mem: Map<string, string>;

beforeEach(() => {
	vi.resetModules();
	m.trackLike.mockReset();
	const s = memStorage();
	mem = s.mem;
	vi.stubGlobal('localStorage', s.storage);
	vi.stubGlobal('navigator', { onLine: true });
	vi.stubGlobal('addEventListener', () => {});
	mem.set(STORE_KEY, JSON.stringify([pending]));
});
afterEach(() => vi.unstubAllGlobals());

// Proves the wiring below can succeed: the same boot, with the queue still in storage at init().
it('a stored like that is still there when init() runs is sent once', async () => {
	mem.clear();
	await import('./library.svelte');
	mem.set(STORE_KEY, JSON.stringify([pending]));
	const { actionPipeline } = await import('./action-pipeline.svelte');
	actionPipeline.init();
	await vi.waitFor(() => expect(m.trackLike).toHaveBeenCalledTimes(1));
	expect(m.trackLike).toHaveBeenCalledWith(pending.payload.track, 'like');
});

// KNOWN BUG: library registers its replay handler at import. registerReplay() then runs a replay over
// the still-empty list and persists that, which overwrites the stored queue before init() reads it.
// `it.fails` turns red once fixed: change it to a plain `it` then.
it.fails('the like is sent on the next online start', async () => {
	await import('./library.svelte');
	const { actionPipeline } = await import('./action-pipeline.svelte');
	actionPipeline.init();
	await vi.waitFor(() => expect(m.trackLike).toHaveBeenCalledTimes(1));
});
