// The seek bar gesture (coverage-261228b, T7): one release is one seek, an interrupted drag is none.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scrub, type ScrubOpts } from './scrub';

/** A 200 px rail starting at x = 100. */
class Rail extends EventTarget {
	width = 200;
	setPointerCapture = vi.fn();
	releasePointerCapture = vi.fn();
	getBoundingClientRect = () => ({ left: 100, width: this.width });
}
let rail: Rail;
let log: string[];
let action: { update(o: ScrubOpts): void; destroy(): void };
const opts = (over: Partial<ScrubOpts> = {}): ScrubOpts => ({
	onSeek: (f) => log.push(`seek ${f}`),
	onPreview: (f) => log.push(`preview ${f}`),
	onScrubStart: () => log.push('start'),
	onScrubEnd: () => log.push('end'),
	...over
});
function fire(type: string, clientX = 0, clientY = 0) {
	const event = Object.assign(new Event(type), { clientX, clientY, pointerId: 5 });
	const stop = vi.spyOn(event, 'stopPropagation');
	rail.dispatchEvent(event);
	return stop;
}

beforeEach(() => {
	rail = new Rail();
	log = [];
	action = scrub(rail as unknown as HTMLElement, opts()) as typeof action;
});

describe('scrub', () => {
	it('a tap seeks to the tapped point and does not start the sheet drag behind it', () => {
		expect(fire('pointerdown', 150)).toHaveBeenCalled();
		fire('pointerup', 150);
		expect(log).toEqual(['start', 'preview 0.25', 'seek 0.25', 'end']);
	});

	it('a drag previews every move and seeks once, on release', () => {
		fire('pointerdown', 100);
		fire('pointermove', 200);
		fire('pointermove', 250);
		fire('pointerup', 300);
		expect(log).toEqual(['start', 'preview 0', 'preview 0.5', 'preview 0.75', 'seek 1', 'end']);
		expect(rail.releasePointerCapture).toHaveBeenCalledWith(5);
	});

	it('stays within the track when the finger leaves the rail', () => {
		fire('pointerdown', 0);
		fire('pointerup', 999);
		expect(log).toEqual(['start', 'preview 0', 'seek 1', 'end']);
	});

	it.each(['pointercancel', 'lostpointercapture'])('%s ends the drag without seeking', (type) => {
		fire('pointerdown', 150);
		fire(type, 250);
		fire('pointerup', 250);
		expect(log).toEqual(['start', 'preview 0.25', 'end']);
	});

	it('a lost capture bubbling from a child does not end the drag', () => {
		fire('pointerdown', 150);
		const event = Object.assign(new Event('lostpointercapture'), { clientX: 150, pointerId: 5 });
		Object.defineProperty(event, 'target', { value: new EventTarget() });
		rail.dispatchEvent(event);
		fire('pointerup', 200);
		expect(log.at(-2)).toBe('seek 0.5');
	});

	it('a rail not laid out yet gives 0, never NaN', () => {
		rail.width = 0;
		fire('pointerdown', 150);
		expect(log).toEqual(['start', 'preview 0']);
	});

	it('works where pointer capture throws', () => {
		rail.setPointerCapture.mockImplementation(() => {
			throw new Error('InvalidPointerId');
		});
		fire('pointerdown', 150);
		fire('pointerup', 150);
		expect(log).toContain('seek 0.25');
	});

	it('is inert while disabled and after destroy', () => {
		action.update(opts({ enabled: false }));
		fire('pointerdown', 150);
		fire('pointerup', 150);
		action.update(opts());
		action.destroy();
		fire('pointerdown', 150);
		fire('pointerup', 150);
		expect(log).toEqual([]);
	});
});

describe('SEEKBAR-GATE scrub yieldToScroll: a thin rail on something that scrolls', () => {
	beforeEach(() => {
		action.destroy();
		log = [];
		action = scrub(rail as unknown as HTMLElement, opts({ yieldToScroll: true })) as typeof action;
	});

	it('a tap seeks to the tapped point', () => {
		fire('pointerdown', 150);
		expect(log).toEqual([]);
		fire('pointerup', 152);
		expect(log).toEqual(['seek 0.26']);
	});

	it('a sideways drag scrubs once it has gone 8 px', () => {
		fire('pointerdown', 150);
		fire('pointermove', 155, 2);
		expect(log).toEqual([]);
		fire('pointermove', 200, 4);
		fire('pointerup', 200, 4);
		expect(log).toEqual(['start', 'preview 0.5', 'seek 0.5', 'end']);
	});

	it('an up or down drag belongs to the page: no seek, no capture', () => {
		fire('pointerdown', 150);
		fire('pointermove', 152, 20);
		fire('pointermove', 250, 20);
		fire('pointerup', 250, 20);
		expect(log).toEqual([]);
		expect(rail.setPointerCapture).not.toHaveBeenCalled();
	});

	it('a press the browser takes over never seeks', () => {
		fire('pointerdown', 150);
		fire('pointercancel', 150);
		fire('pointerup', 150);
		expect(log).toEqual([]);
	});
});
