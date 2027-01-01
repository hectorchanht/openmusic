// InnerTube POST over a Workers TCP socket: the second road when YouTube refuses `fetch`
// (openmusic-edge-search-empty, 2027-01-01).
//
// WHY: Worker `fetch` leaves from Cloudflare IPs shared with every other tenant. Google answers those with
// its 403 "Sorry..." page in bursts of minutes, after stalling 5-9 s. It refuses the IP: every InnerTube
// host and client failed together, so did a hop through our other hostnames, and DuckDuckGo refused the same
// IP at the same time. TCP sockets leave from another prefix (Cloudflare docs, Workers > TCP sockets), and
// in one 10-round run on the edge, side by side, fetch got 0/10 and the socket 10/10, in about 0.35 s.
//
// node:https is no way round this (on Workers it is built on fetch), hence the small HTTP client below. It
// speaks to ONE fixed kind of endpoint: https, a JSON POST, identity encoding, close after the answer.
import { INNERTUBE_HEADERS } from './ytmusic-innertube';

interface TcpSocket {
	readable: ReadableStream<Uint8Array>;
	writable: WritableStream<Uint8Array>;
	close(): Promise<void>;
}
export type Connect = (address: { hostname: string; port: number }, options: { secureTransport: 'on' }) => TcpSocket;

const TIMEOUT_MS = 6000;

/** The runtime's `connect`. The name is a variable so the bundler leaves the import to the Workers runtime;
 *  elsewhere (vite dev, tests) it rejects and the caller sees one more road that did not answer. */
async function runtimeConnect(): Promise<Connect> {
	const name = 'cloudflare:sockets';
	return ((await import(/* @vite-ignore */ name)) as { connect: Connect }).connect;
}

function indexOfCrlf(b: Uint8Array, from: number): number {
	for (let i = from; i + 1 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10) return i;
	return -1;
}

/** Undo `Transfer-Encoding: chunked`. Works on bytes: a chunk may end inside a UTF-8 character. */
function dechunk(b: Uint8Array): Uint8Array {
	const parts: Uint8Array[] = [];
	let at = 0;
	for (;;) {
		const eol = indexOfCrlf(b, at);
		const size = eol < 0 ? NaN : parseInt(new TextDecoder().decode(b.subarray(at, eol)), 16);
		if (!Number.isFinite(size) || eol + 2 + size > b.length) throw new Error('socket: cut short');
		if (size === 0) break;
		parts.push(b.subarray(eol + 2, eol + 2 + size));
		at = eol + 2 + size + 2;
	}
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let put = 0;
	for (const p of parts) {
		out.set(p, put);
		put += p.length;
	}
	return out;
}

/** Split a raw HTTP/1.1 response into status and body bytes. Throws when the body is incomplete. Pure. */
export function parseHttpResponse(raw: Uint8Array): { status: number; body: Uint8Array } {
	let at = 0;
	const lines: string[] = [];
	for (;;) {
		const eol = indexOfCrlf(raw, at);
		if (eol < 0) throw new Error('socket: cut short');
		const line = new TextDecoder().decode(raw.subarray(at, eol));
		at = eol + 2;
		if (!line) break;
		lines.push(line);
	}
	const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(lines[0] ?? '')?.[1]);
	if (!status) throw new Error('socket: not HTTP');
	const header = (name: string) => lines.find((l) => l.toLowerCase().startsWith(name + ':'))?.slice(name.length + 1).trim();
	const body = raw.subarray(at);
	if (/chunked/i.test(header('transfer-encoding') ?? '')) return { status, body: dechunk(body) };
	const length = header('content-length');
	if (length !== undefined && body.length < Number(length)) throw new Error('socket: cut short');
	return { status, body };
}

/**
 * POST `body` as JSON to a fixed InnerTube URL over a TCP socket and return the parsed JSON. Throws on a
 * non-2xx status, a cut-short answer or after TIMEOUT_MS. Errors never carry the body or the query.
 */
export async function innerTubeSocketPost(url: string, body: unknown, connect?: Connect): Promise<unknown> {
	const { hostname, pathname, search } = new URL(url);
	const open = connect ?? (await runtimeConnect());
	const socket = open({ hostname, port: 443 }, { secureTransport: 'on' });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const exchange = async (): Promise<unknown> => {
		const payload = new TextEncoder().encode(JSON.stringify(body));
		const head = [
			`POST ${pathname}${search} HTTP/1.1`,
			`host: ${hostname}`,
			...Object.entries(INNERTUBE_HEADERS).map(([k, v]) => `${k}: ${v}`),
			`content-length: ${payload.length}`,
			'accept-encoding: identity',
			'connection: close'
		].join('\r\n');
		const writer = socket.writable.getWriter();
		await writer.write(new TextEncoder().encode(head + '\r\n\r\n'));
		await writer.write(payload);
		const res = parseHttpResponse(new Uint8Array(await new Response(socket.readable).arrayBuffer()));
		if (res.status < 200 || res.status > 299) throw new Error(`socket: HTTP ${res.status}`);
		return JSON.parse(new TextDecoder().decode(res.body));
	};
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error('socket: timeout')), TIMEOUT_MS);
	});
	try {
		return await Promise.race([exchange(), late]);
	} finally {
		clearTimeout(timer);
		void socket.close().catch(() => {});
	}
}
