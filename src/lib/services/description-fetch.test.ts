// The About tab says which of three things happened: a text, no text, or a failure it can retry.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api-base', () => ({ apiFetch: h.apiFetch }));
import { fetchDescription } from './description';

beforeEach(() => {
	h.apiFetch.mockReset();
});
const answer = (body: string, init?: ResponseInit) => h.apiFetch.mockResolvedValue(new Response(body, init));

describe('fetchDescription', () => {
	it('asks for that video and trims the text', async () => {
		answer('{"description":"  hi \\n"}');
		expect(await fetchDescription('a/b')).toEqual({ kind: 'ok', text: 'hi' });
		expect(h.apiFetch.mock.calls[0][0]).toBe('/api/ytmusic/description/a%2Fb');
	});

	it.each(['{"description":" "}', '{}', 'null'])('%s is "no description", not a failure', async (body) => {
		answer(body);
		expect(await fetchDescription('v')).toEqual({ kind: 'empty' });
	});

	it('a refusal names the status and the gate', async () => {
		answer('', { status: 503, headers: { 'x-ytmusic-playability': 'LOGIN_REQUIRED' } });
		expect(await fetchDescription('v')).toEqual({ kind: 'error', detail: 'http 503 · LOGIN_REQUIRED' });
		answer('', { status: 500 });
		expect(await fetchDescription('v')).toEqual({ kind: 'error', detail: 'http 500' });
	});

	it.each([
		[new DOMException('', 'TimeoutError'), 'timeout 15s'],
		[new TypeError('x'), 'TypeError'],
		['odd', 'network']
	])('a lost request never throws (%s)', async (err, detail) => {
		h.apiFetch.mockRejectedValue(err);
		expect(await fetchDescription('v')).toEqual({ kind: 'error', detail });
	});

	it('leaving the tab cancels the request', async () => {
		answer('{}');
		const ctl = new AbortController();
		await fetchDescription('v', ctl.signal);
		const { signal } = h.apiFetch.mock.calls[0][1];
		expect(signal.aborted).toBe(false);
		ctl.abort();
		expect(signal.aborted).toBe(true);
	});
});
