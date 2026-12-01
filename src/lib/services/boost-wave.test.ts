import { describe, expect, it } from 'vitest';
import { streamPaths, wavePath } from './boost-wave';
import { boostOutcomeOf, movement, snapshotOf } from './boost-client';

const nums = (d: string) => (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

describe('boost-wave', () => {
	it('wavePath stays inside the box and never below the baseline', () => {
		const d = wavePath([0, 5, 0, 9, 1, 0], 56, 20);
		const ys = nums(d).filter((_, i) => i % 2 === 1);
		expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
		expect(Math.max(...ys)).toBeLessThanOrEqual(20);
	});
	it('a flat zero wave is a baseline, not NaN', () => {
		expect(wavePath([0, 0, 0], 10, 10)).not.toMatch(/NaN/);
	});
	it('streamPaths returns one closed band per series, inside the box', () => {
		const p = streamPaths([[1, 2, 3], [3, 0, 1]], 100, 40);
		expect(p).toHaveLength(2);
		for (const d of p) {
			expect(d.endsWith('Z')).toBe(true);
			expect(d).not.toMatch(/NaN/);
			const ys = nums(d).filter((_, i) => i % 2 === 1);
			expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
			expect(Math.max(...ys)).toBeLessThanOrEqual(40);
		}
	});
});

describe('boost-client', () => {
	it('maps server answers to outcomes', () => {
		expect(boostOutcomeOf(200, { ok: true, status: 'boosted' })).toBe('boosted');
		expect(boostOutcomeOf(200, { ok: true, status: 'already' })).toBe('already');
		expect(boostOutcomeOf(401, { ok: false, err: 'signin' })).toBe('signin');
		expect(boostOutcomeOf(429, { ok: false, err: 'device-limit' })).toBe('device-limit');
		expect(boostOutcomeOf(429, { ok: false, err: 'slow-down' })).toBe('slow-down');
		expect(boostOutcomeOf(200, { ok: false, err: 'db-error' })).toBe('error');
		expect(boostOutcomeOf(500, null)).toBe('error');
	});
	it('snapshotOf only accepts a well-formed ok answer', () => {
		expect(snapshotOf({ ok: true, boosts: 2, total: 5, mine: true })).toEqual({ boosts: 2, total: 5, mine: true });
		expect(snapshotOf({ ok: false, boosts: 2, total: 5 })).toBeNull();
	});
	it('movement', () => {
		expect(movement(5, 2)).toBe(3);
		expect(movement(1, 4)).toBe(-3);
		expect(movement(undefined, 1)).toBe('new');
	});
});
