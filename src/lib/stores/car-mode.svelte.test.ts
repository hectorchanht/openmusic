// Car mode swaps the screen and keeps a buffer of songs for a drive with no signal. It must never touch
// what is playing. (coverage-270101)
import { expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);
vi.mock('$lib/stores/player.svelte', () => ({
	player: new Proxy({}, { get: (_t, name) => () => void calls.push(String(name)) })
}));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
import { carMode } from './car-mode.svelte';

it('fills the buffer once on enter and lets it go once on exit, with no other player call', () => {
	carMode.exit();
	expect(calls).toEqual([]);
	carMode.enter();
	carMode.enter();
	expect(carMode.active).toBe(true);
	carMode.exit();
	carMode.exit();
	expect(carMode.active).toBe(false);
	expect(calls).toEqual(['armCarBuffer', 'disarmCarBuffer']);
});
