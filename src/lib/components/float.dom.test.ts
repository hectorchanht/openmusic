import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import VideoStage from './VideoStage.svelte';
import SettingHint from './SettingHint.svelte';
import KeyTip from './KeyTip.svelte';

// Canon conv-696 (design-lint T42): every popup that hangs on a trigger is placed by Floating UI
// (actions/float.ts). happy-dom has no layout, so the boxes are given here: a 320x640 view, a 30x30
// trigger where each case puts it, a 200x100 popup. Everything else starts at 0,0, so the
// `left` / `top` the action writes are view coordinates.
const VIEW = { w: 320, h: 640 };
const POPUP = { w: 200, h: 100 };
const SIZE = 30;

describe('FLOATING-UI-GATE — popups sit next to their trigger, inside a 320px view', () => {
	let host: HTMLElement;
	let app: ReturnType<typeof mount> | undefined;
	let at = { x: 0, y: 0 };
	let popupSel = '';
	let triggerSel = '';

	const box = (el: Element) => {
		if (el.matches(popupSel)) return { x: 0, y: 0, ...POPUP };
		if (el.matches(triggerSel)) return { ...at, w: SIZE, h: SIZE };
		return { x: 0, y: 0, ...VIEW };
	};

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
			const { x, y, w, h } = box(this);
			return new DOMRect(x, y, w, h);
		});
		for (const [k, side] of [['offsetWidth', 'w'], ['offsetHeight', 'h'], ['clientWidth', 'w'], ['clientHeight', 'h']] as const) {
			vi.spyOn(HTMLElement.prototype, k, 'get').mockImplementation(function (this: HTMLElement) {
				return box(this)[side];
			});
		}
		host = document.createElement('div');
		document.body.appendChild(host);
	});
	afterEach(() => {
		if (app) void unmount(app);
		app = undefined;
		host.remove();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	const click = (sel: string) => host.querySelector<HTMLElement>(sel)!.click();
	const enter = (sel: string) => host.querySelector(sel)!.dispatchEvent(new PointerEvent('pointerenter'));
	const cases = {
		'key tip': {
			popup: '.ktip', trigger: '.tip-host', gap: 10, side: 'top',
			mount: () => {
				const button = document.createElement('button');
				button.className = 'tip-host';
				host.appendChild(button);
				return mount(KeyTip, { target: button, props: { label: 'Next', keys: ['→'] } });
			},
			show: () => enter('.tip-host')
		},
		'setting hint': {
			popup: '.desc', trigger: '.info', gap: 6, side: 'bottom',
			mount: () => mount(SettingHint, { target: host, props: { text: 'what it does' } }),
			show: () => click('.info')
		},
		'video quality menu': {
			popup: '.v-menu', trigger: '.v-qbtn', gap: 6, side: 'top',
			mount: () => mount(VideoStage, { target: host, props: { videoId: 'probe', onclose: () => {} } }),
			show: () => click('.v-qbtn')
		}
	};

	const open = async (name: keyof typeof cases, trigger: { x: number; y: number }) => {
		const c = cases[name];
		at = trigger;
		popupSel = c.popup;
		triggerSel = c.trigger;
		app = c.mount();
		flushSync();
		c.show();
		flushSync();
		const el = host.querySelector<HTMLElement>(c.popup)!;
		await vi.waitFor(() => expect(el.style.left).toMatch(/px$/));
		return { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
	};

	for (const name of Object.keys(cases) as (keyof typeof cases)[]) {
		const { gap, side } = cases[name];
		const above = (y: number) => y - gap - POPUP.h;
		const below = (y: number) => y + SIZE + gap;

		it(`${name}: opens on its own side of the trigger, and slides in from either edge`, async () => {
			for (const x of [2, VIEW.w - SIZE - 2]) {
				const p = await open(name, { x, y: 300 });
				expect(p.y).toBe(side === 'top' ? above(300) : below(300));
				expect(p.x).toBeGreaterThanOrEqual(8);
				expect(p.x + POPUP.w).toBeLessThanOrEqual(VIEW.w - 8);
				void unmount(app!);
				app = undefined;
				host.replaceChildren();
			}
		});

		it(`${name}: changes side when its own has no room`, async () => {
			const y = side === 'top' ? 20 : VIEW.h - SIZE - 20;
			expect((await open(name, { x: 140, y })).y).toBe(side === 'top' ? below(y) : above(y));
		});
	}
});
