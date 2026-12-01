// np-tab — characterisation pins (Coverage Inventory gap G6, 2026-11-30).
//
// VERIFY result: no test imported this store. TrackMenu calls requestNpTab('comments'|'related');
// NowPlaying's $effect depends on npTabRequest() alone and reads npTabTarget() untracked. Pinned:
// initial state, the counter bumps on EVERY request (a repeat of the same tab must still fire the
// effect), and the target is always the latest request's tab.
import { describe, expect, it } from 'vitest';
import { npTabRequest, npTabTarget, requestNpTab } from './np-tab.svelte';

describe('np-tab request signal', () => {
	it('starts with no request: counter 0, target null', () => {
		expect(npTabRequest()).toBe(0);
		expect(npTabTarget()).toBeNull();
	});

	it('requestNpTab sets the target and bumps the counter by one', () => {
		const n = npTabRequest();
		requestNpTab('comments');
		expect(npTabTarget()).toBe('comments');
		expect(npTabRequest()).toBe(n + 1);
	});

	it('a repeat request for the SAME tab still bumps (the effect must re-fire)', () => {
		requestNpTab('related');
		const n = npTabRequest();
		requestNpTab('related');
		expect(npTabRequest()).toBe(n + 1);
		expect(npTabTarget()).toBe('related');
	});

	it('the target is always the latest request', () => {
		requestNpTab('related');
		requestNpTab('comments');
		expect(npTabTarget()).toBe('comments');
	});
});
