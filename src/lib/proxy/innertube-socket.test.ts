import { describe, it, expect, vi } from 'vitest';
import { innerTubeSocketPost, parseHttpResponse, type Connect } from './innertube-socket';

const enc = new TextEncoder();
const URL_ = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';

/** A fake runtime socket: answers with `pieces`, records what was written. */
function fakeSocket(pieces: Uint8Array[], end = true) {
	const sent: Uint8Array[] = [];
	const close = vi.fn(async () => {});
	const connect = vi.fn<Connect>(() => ({
		readable: new ReadableStream<Uint8Array>({
			start(c) {
				for (const p of pieces) c.enqueue(p);
				if (end) c.close();
			}
		}),
		writable: new WritableStream<Uint8Array>({ write: (b) => void sent.push(b) }),
		close
	}));
	return { connect, close, written: () => sent.map((b) => new TextDecoder().decode(new Uint8Array(b))).join('') };
}
function chunked(body: Uint8Array, size: number): Uint8Array[] {
	const out: Uint8Array[] = [enc.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n')];
	for (let i = 0; i < body.length; i += size) {
		const part = body.subarray(i, i + size);
		out.push(enc.encode(part.length.toString(16) + '\r\n'), part, enc.encode('\r\n'));
	}
	return [...out, enc.encode('0\r\n\r\n')];
}

describe('innerTubeSocketPost', () => {
	it('reads a chunked answer whose chunks cut CJK characters in half', async () => {
		const s = fakeSocket(chunked(enc.encode(JSON.stringify({ title: '陳奕迅 十年' })), 2));
		expect(await innerTubeSocketPost(URL_, { query: '十年' }, s.connect)).toEqual({ title: '陳奕迅 十年' });
		expect(s.connect).toHaveBeenCalledWith({ hostname: 'music.youtube.com', port: 443 }, { secureTransport: 'on' });
		expect(s.close).toHaveBeenCalled();
	});

	it('sends one well-formed request: content-length counts bytes, and the query stays in the body', async () => {
		const s = fakeSocket([enc.encode('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}')]);
		await innerTubeSocketPost(URL_, { query: '十年\r\nx-evil: 1' }, s.connect);
		const [head, body] = s.written().split('\r\n\r\n');
		expect(head.split('\r\n')[0]).toBe('POST /youtubei/v1/search?prettyPrint=false HTTP/1.1');
		expect(head).toContain(`content-length: ${enc.encode(body).length}`);
		expect(head).not.toContain('x-evil');
		expect(JSON.parse(body)).toEqual({ query: '十年\r\nx-evil: 1' });
	});

	it('a refusal throws its status; a cut-short answer throws instead of parsing half a body', async () => {
		const refused = fakeSocket([enc.encode('HTTP/1.1 403 Forbidden\r\nContent-Length: 5\r\n\r\nSorry')]);
		await expect(innerTubeSocketPost(URL_, {}, refused.connect)).rejects.toThrow('socket: HTTP 403');
		const cut = chunked(enc.encode('{"a":1}'), 3).slice(0, -2);
		await expect(innerTubeSocketPost(URL_, {}, fakeSocket(cut).connect)).rejects.toThrow('cut short');
		expect(() => parseHttpResponse(enc.encode('HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{}'))).toThrow('cut short');
	});

	it('a silent upstream is given up on, and the socket is closed', async () => {
		vi.useFakeTimers();
		try {
			const s = fakeSocket([], false);
			const p = expect(innerTubeSocketPost(URL_, {}, s.connect)).rejects.toThrow('timeout');
			await vi.advanceTimersByTimeAsync(6000);
			await p;
			expect(s.close).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});
