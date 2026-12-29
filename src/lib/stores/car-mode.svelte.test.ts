// Car Mode fills its offline buffer on entry and gives it back on exit, once each.
import { beforeEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ player: { armCarBuffer: vi.fn(), disarmCarBuffer: vi.fn() } }));
vi.mock('$lib/stores/player.svelte', () => ({ player: h.player }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
import { carMode } from './car-mode.svelte';

beforeEach(() => vi.clearAllMocks());

it('enter and exit arm and release the buffer once, however often they are called', () => {
	carMode.exit();
	expect(h.player.disarmCarBuffer).not.toHaveBeenCalled();
	carMode.enter();
	carMode.enter();
	expect(carMode.active).toBe(true);
	expect(h.player.armCarBuffer).toHaveBeenCalledTimes(1);
	carMode.exit();
	carMode.exit();
	expect(carMode.active).toBe(false);
	expect(h.player.disarmCarBuffer).toHaveBeenCalledTimes(1);
});
