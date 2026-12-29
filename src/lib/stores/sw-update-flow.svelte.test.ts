// How a deploy reaches an app that is already open: the browser finds a new worker, the banner shows,
// Reload activates that worker. swUpdate.svelte.test.ts covers only the page reload that follows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));

class Worker extends EventTarget {
	state = 'installing';
	postMessage = vi.fn();
	becomes(state: string) {
		this.state = state;
		this.dispatchEvent(new Event('statechange'));
	}
}
class Registration extends EventTarget {
	waiting: Worker | null = null;
	installing: Worker | null = null;
	update = vi.fn(async () => {});
	find(w: Worker) {
		this.installing = w;
		this.dispatchEvent(new Event('updatefound'));
	}
}

let reg: Registration;
let doc: EventTarget & { visibilityState: string };
let teardown = () => {};
const settle = () => new Promise((r) => setTimeout(r, 0));

async function open(controller: object | null) {
	const sw = Object.assign(new EventTarget(), { controller, ready: Promise.resolve(reg) });
	vi.stubGlobal('navigator', { serviceWorker: sw });
	const { swUpdate } = await import('./swUpdate.svelte');
	teardown = swUpdate.init();
	await settle();
	return swUpdate;
}

beforeEach(() => {
	vi.resetModules();
	reg = new Registration();
	doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	vi.stubGlobal('document', doc);
	vi.stubGlobal('localStorage', memStorage().storage);
	vi.stubGlobal('fetch', vi.fn(async () => new Response('{"version":"new"}')));
});
afterEach(() => {
	teardown();
	vi.unstubAllGlobals();
});

describe('swUpdate: from deploy to reload', () => {
	it('a build that finishes installing shows the banner, and Reload activates exactly that worker', async () => {
		const running = new Worker();
		const store = await open(running);
		const next = new Worker();
		reg.find(next);
		expect(store.updateReady, 'still installing').toBe(false);
		reg.waiting = next;
		next.becomes('installed');
		await vi.waitFor(() => expect(store.updateReady).toBe(true));

		store.applyUpdate();
		expect(next.postMessage.mock.calls).toEqual([[{ type: 'SKIP_WAITING' }]]);
		expect(running.postMessage).not.toHaveBeenCalled();
		expect(store.updateReady).toBe(false);
	});

	it('a build already waiting from the last visit shows the banner at once', async () => {
		reg.waiting = new Worker();
		const store = await open(new Worker());
		await vi.waitFor(() => expect(store.updateReady).toBe(true));
	});

	it('the first install ever asks for nothing', async () => {
		const store = await open(null);
		const first = new Worker();
		reg.find(first);
		first.becomes('installed');
		await settle();
		expect(store.updateReady).toBe(false);
	});

	it('coming back to the app looks for a new build', async () => {
		await open(new Worker());
		doc.dispatchEvent(new Event('visibilitychange'));
		expect(reg.update).toHaveBeenCalledTimes(1);
	});
});
