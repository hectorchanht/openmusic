// KIT-CONTROLS-GATE: dialogs, switches and radios come from the kit (@dawn-studio/astryx-svelte), never a
// hand-made copy. The old sheets were a <div role="dialog"> with a focus loop of our own, and the page
// behind stayed reachable to a screen reader (WAI-ARIA APG modal dialog; WCAG 2.2 SC 2.4.3).
// The same behaviour in a real Chrome: scripts/kit-controls-live-check.mjs.
import { readFileSync, readdirSync } from 'node:fs';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConfirmModal from './ConfirmModal.svelte';
import KitSwitch from './KitSwitch.svelte';
import Sheet from './Sheet.svelte';
import ToastHost from './ToastHost.svelte';
import { arrowKeys } from '$lib/actions/arrowKeys';
import { sheetStack } from '$lib/stores/sheet-stack.svelte';
import { toast } from '$lib/stores/toast.svelte';

const wait = () => new Promise((r) => setTimeout(r, 5));
const key = (el: Element, k: string) => {
	const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
	el.dispatchEvent(e);
	flushSync();
	return e;
};

describe('KIT-CONTROLS-GATE', () => {
	let host: HTMLElement;
	let opener: HTMLButtonElement;
	let apps: ReturnType<typeof mount>[];

	beforeEach(() => {
		vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ cancel() {}, currentTime: 0, set onfinish(f: () => void) { f?.(); } }) as unknown as Animation);
		apps = [];
		opener = document.body.appendChild(document.createElement('button'));
		host = document.body.appendChild(document.createElement('div'));
		opener.focus();
	});
	afterEach(async () => {
		for (const a of apps) await unmount(a);
		host.remove();
		opener.remove();
		vi.restoreAllMocks();
	});
	const sheet = (props: Record<string, unknown> = {}) => {
		const onclose = vi.fn();
		const children = createRawSnippet(() => ({ render: () => '<div class="panel"><button class="first">a</button><button>b</button></div>' }));
		const app = mount(Sheet, { target: host, props: { label: 'Name', closeLabel: 'Close', onclose, children, ...props } });
		apps.push(app);
		flushSync();
		return { app, onclose, el: host.querySelector('dialog')! };
	};

	it('no hand-made dialog, switch or radio markup in src/', () => {
		const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.svelte'));
		expect(files.length).toBeGreaterThan(80);
		const hits = files.flatMap((f) => {
			const src = readFileSync(`src/${f}`, 'utf8').replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->|<style[\s\S]*<\/style>/g, '');
			return [...src.matchAll(/role=["'{]+(dialog|alertdialog|switch|radio|radiogroup)\b/g)].map((m) => `${f.split('/').pop()} ${m[1]}`);
		});
		// Now Playing is the full-screen player, not a modal: on a wide screen the rail beside it stays in
		// use, and a modal dialog would switch that off. ConfirmModal and SyncReviewModal only pass the
		// role to Sheet.
		expect(hits.sort()).toEqual(['ConfirmModal.svelte alertdialog', 'NowPlaying.svelte dialog', 'SyncReviewModal.svelte alertdialog']);
		for (const f of ['ConfirmModal', 'SyncReviewModal']) expect(readFileSync(`src/lib/components/${f}.svelte`, 'utf8')).toMatch(/<Sheet [^\n]*role="alertdialog"/);
	});

	it('a sheet is a modal dialog with a name, and its scrim is no Tab stop', () => {
		const modal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
		const { el } = sheet();
		expect(modal).toHaveBeenCalledTimes(1);
		expect([el.open, el.getAttribute('role'), el.getAttribute('aria-label')]).toEqual([true, 'dialog', 'Name']);
		expect(el.querySelector('.modal-scrim')!.getAttribute('tabindex')).toBe('-1');
		expect(el.querySelector('.first')!.compareDocumentPosition(el.querySelector('.modal-scrim')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('Escape closes the sheet it was pressed in, and the page never hears it', () => {
		const below = vi.fn();
		window.addEventListener('keydown', below);
		const { el, onclose } = sheet();
		expect(key(el.querySelector('.first')!, 'Escape').defaultPrevented).toBe(true);
		expect(onclose).toHaveBeenCalledTimes(1);
		expect(below).not.toHaveBeenCalled();
		window.removeEventListener('keydown', below);
	});

	it('closed by the browser (Android Back): the caller is told; one that must be answered opens again', async () => {
		const a = sheet();
		a.el.close();
		await wait();
		expect(a.onclose).toHaveBeenCalledTimes(1);
		await unmount(apps.pop()!);

		const b = sheet({ dismissible: false });
		key(b.el.querySelector('.first')!, 'Escape');
		b.el.close();
		await wait();
		flushSync();
		expect(b.onclose).not.toHaveBeenCalled();
		expect(b.el.open).toBe(true);
	});

	it('focus goes back to the opener, also when a second sheet took over from the first', async () => {
		const a = sheet();
		a.el.querySelector<HTMLElement>('.first')!.focus();
		const b = sheet();
		const second = [...host.querySelectorAll('dialog')].at(-1)!;
		second.querySelector<HTMLElement>('.first')!.focus();
		await unmount(a.app);
		expect(second.contains(document.activeElement)).toBe(true);
		await unmount(b.app);
		apps = [];
		expect(document.activeElement).toBe(opener);
	});

	it('a toast sits inside the top sheet, where it can be pressed, and comes home after', async () => {
		apps.push(mount(ToastHost, { target: host }));
		const run = vi.fn();
		toast.show('Removed', { action: { label: 'Undo', run } });
		flushSync();
		const pill = host.querySelector('.toast')!;
		expect(pill.closest('dialog')).toBeNull();
		const { app, el } = sheet();
		expect(pill.parentElement).toBe(el);
		apps = apps.filter((a) => a !== app);
		await unmount(app);
		flushSync();
		expect(sheetStack.top).toBeUndefined();
		expect(pill.parentElement).toBe(host);
		pill.querySelector('button')!.click();
		expect(run).toHaveBeenCalled();
		flushSync();
	});

	it('a confirm is an alertdialog named by its title', () => {
		apps.push(mount(ConfirmModal, { target: host, props: { open: true, title: 'Sure?', body: 'x', confirmLabel: 'Go', onconfirm: () => {}, onclose: () => {} } }));
		flushSync();
		const el = host.querySelector('dialog')!;
		expect([el.getAttribute('role'), el.getAttribute('aria-label')]).toEqual(['alertdialog', 'Sure?']);
	});

	it('a switch: Enter and a click ask the caller, and it shows what the caller kept', async () => {
		const onchange = vi.fn(); // refuses the change
		apps.push(mount(KitSwitch, { target: host, props: { label: 'Wi-Fi only', checked: false, onchange } }));
		flushSync();
		const input = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
		input.click();
		key(input, 'Enter');
		await wait();
		expect(onchange).toHaveBeenCalledTimes(2);
		expect(input.checked).toBe(false);
	});

	it('arrow keys: a tab opens as it gets focus, a menu item waits; both wrap', () => {
		for (const [role, item, next, clicks] of [['tablist', 'tab', 'ArrowRight', 3], ['menu', 'menuitemradio', 'ArrowDown', 0]] as const) {
			const list = host.appendChild(document.createElement('div'));
			list.setAttribute('role', role);
			const clicked = vi.fn();
			for (let i = 0; i < 3; i++) {
				const b = list.appendChild(document.createElement('button'));
				b.setAttribute('role', item);
				b.onclick = clicked;
			}
			const { destroy } = arrowKeys(list) as { destroy: () => void };
			const items = [...list.children] as HTMLElement[];
			items[0].focus();
			key(items[0], next);
			expect(document.activeElement).toBe(items[1]);
			key(items[1], 'End');
			expect(document.activeElement).toBe(items[2]);
			key(items[2], next);
			expect(document.activeElement).toBe(items[0]);
			expect(clicked).toHaveBeenCalledTimes(clicks);
			destroy();
		}
	});
});
