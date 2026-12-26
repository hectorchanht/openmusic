// fetch-cache — the default-on memo for GETs (conv-671/673/674: "the data is not frequently updated,
// no need for a real fetch every time"). `apiFetch` routes every plain GET through it; a raw fetch of
// slow public JSON uses `memoFetch`. Opting OUT takes a written reason (`noCache: 'why'`), never the
// other way round — FETCH-CACHE-GATE (fetch-cache-gate.test.ts) fails on a site that has neither.
//
// What is kept, and for how long (RFC 9111 in miniature):
//  - only a 2xx text/JSON answer. Errors, media and unreadable bodies are never stored.
//  - `no-store` / `no-cache` / `private` / `max-age=0` from the server: not stored.
//  - `max-age=N`: kept N seconds, at most MAX_TTL_MS.
//  - the server says nothing: kept DEFAULT_TTL_MS, unless the answer is EMPTY. Our proxies leave the
//    header off exactly when an upstream hiccuped, and a pinned hiccup would replay until it expired.
//  - per-user requests (credentials: 'include', any custom header) never touch it.
//  - a write (POST/PUT/…) drops every kept answer of the same path: you always see your own write.
//
// Bounded: MAX_ENTRIES least-recently-used, MAX_BODY_CHARS per body.

export const DEFAULT_TTL_MS = 5 * 60_000;
export const MAX_TTL_MS = 60 * 60_000;
/** How long a menu picker's gathered list (sources, covers, lyrics) reopens without asking again. */
export const MENU_TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 200;
const MAX_BODY_CHARS = 512 * 1024;

interface Kept {
	status: number;
	contentType: string;
	body: string;
}
/** `kept` is a promise so a repeat call that lands while the first body is still streaming waits for
 *  it instead of going out again. It settles to null when the answer turned out not worth keeping. */
interface Entry {
	kept: Promise<Kept | null>;
	expiresAt: number;
}
const store = new Map<string, Entry>();

/** True when this request may be answered from, and kept in, the memo. */
export function isMemoable(init?: RequestInit): boolean {
	if ((init?.method ?? 'GET').toUpperCase() !== 'GET' || init?.body != null) return false;
	if (init?.credentials === 'include') return false;
	if (init?.cache === 'no-store' || init?.cache === 'reload' || init?.cache === 'no-cache') return false;
	return init?.headers == null || [...new Headers(init.headers).keys()].length === 0;
}

/** Milliseconds the server allows, null when it forbids keeping, undefined when it says nothing. */
function serverTtl(header: string | null): number | null | undefined {
	if (!header) return undefined;
	if (/\b(no-store|no-cache|private)\b/i.test(header)) return null;
	const m = header.match(/(?:^|[\s,])max-age=(\d+)/i);
	if (!m) return undefined;
	return Number(m[1]) > 0 ? Math.min(Number(m[1]) * 1000, MAX_TTL_MS) : null;
}

/** No usable content: every value empty, or an envelope whose lists are all empty. A status code or
 *  message beside an empty list ({ status: 1, data: { lists: [] } }) does not make it an answer; replayed,
 *  it would also count again toward a source's health gate. */
function isEmptyValue(v: unknown): boolean {
	if (v == null || v === false || v === '') return true;
	if (Array.isArray(v)) return v.length === 0;
	if (typeof v === 'object') return Object.values(v).every(isEmptyValue) || isDryList(listsOf(v));
	return false;
}
const isDryList = (lists: unknown[][]): boolean => lists.length > 0 && lists.every((l) => l.length === 0);
function listsOf(v: object): unknown[][] {
	return Object.values(v).flatMap((x) => (Array.isArray(x) ? [x] : x && typeof x === 'object' ? listsOf(x) : []));
}
function isEmptyBody(body: string): boolean {
	if (!body.trim()) return true;
	try {
		return isEmptyValue(JSON.parse(body));
	} catch {
		return false; // plain text (an LRC) is content
	}
}

/** A stored answer for `url`, or null. Never rejects. */
export async function readMemo(url: string): Promise<Response | null> {
	const e = store.get(url);
	if (!e) return null;
	if (e.expiresAt <= Date.now()) {
		store.delete(url);
		return null;
	}
	const kept = await e.kept;
	if (!kept) return null;
	if (store.get(url) === e) {
		store.delete(url); // re-insert: Map order is the LRU order
		store.set(url, e);
	}
	return new Response(kept.body, { status: kept.status, headers: { 'content-type': kept.contentType } });
}

/** Whether `url` has an unexpired entry (sync, so callers can skip the await on a miss). */
export function hasMemo(url: string): boolean {
	const e = store.get(url);
	return e != null && e.expiresAt > Date.now();
}

/** Keep `resp` for `url` if it qualifies. Reads a clone, so the caller's body stays untouched. */
export function keepMemo(url: string, resp: Response): void {
	if (!resp.ok || resp.status === 206) return;
	const type = resp.headers?.get?.('content-type') ?? '';
	if (!/json|^text\/(?!html)/i.test(type)) return;
	const allowed = serverTtl(resp.headers.get('cache-control'));
	if (allowed === null) return;
	let copy: Response;
	try {
		copy = resp.clone();
	} catch {
		return;
	}
	const entry: Entry = {
		expiresAt: Date.now() + (allowed ?? DEFAULT_TTL_MS),
		kept: copy.text().then(
			(body) =>
				body.length > MAX_BODY_CHARS || (allowed === undefined && isEmptyBody(body))
					? null
					: { status: resp.status, contentType: type, body },
			() => null
		)
	};
	store.delete(url);
	store.set(url, entry);
	void entry.kept.then((k) => {
		if (!k && store.get(url) === entry) store.delete(url);
	});
	while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value as string);
}

const pathOf = (url: string) => url.split(/[?#]/)[0];

/** A write to `url` makes every kept answer of the same path stale. */
export function dropMemoPath(url: string): void {
	const path = pathOf(url);
	for (const k of store.keys()) if (pathOf(k) === path) store.delete(k);
}

/** Drop everything: an explicit user retry/refresh, and the per-test reset. */
export function clearFetchMemo(): void {
	store.clear();
}

/**
 * `fetch` with the memo, for a slow public GET that is deliberately outside the apiFetch governor
 * (iTunes, the name-splitting MusicBrainz lookups). Same contract as fetch.
 */
export async function memoFetch(url: string, init?: RequestInit): Promise<Response> {
	if (!isMemoable(init)) return fetch(url, init);
	if (hasMemo(url) && !init?.signal?.aborted) {
		const hit = await readMemo(url);
		if (hit) return hit;
	}
	const resp = await (init ? fetch(url, init) : fetch(url));
	keepMemo(url, resp);
	return resp;
}
