// Client half of the meaning layer: one GET /api/genius per (artist, title), memoised for the
// session. Never throws — any failure resolves to { status: 'error' } with the deep link, so the
// pane always has something honest to show (no silent blank).
import { apiFetch } from './api-base';
import { geniusSearchUrl, type GeniusResult } from './genius';

const memo = new Map<string, Promise<GeniusResult>>();

export function geniusKey(artist: string, title: string): string {
	return `${artist.trim().toLowerCase()}\u0000${title.trim().toLowerCase()}`;
}

export function loadMeanings(
	artist: string,
	title: string,
	fetcher: (path: string) => Promise<Response> = (p) => apiFetch(p)
): Promise<GeniusResult> {
	const key = geniusKey(artist, title);
	const hit = memo.get(key);
	if (hit) return hit;
	const searchUrl = geniusSearchUrl(artist, title);
	const p = (async (): Promise<GeniusResult> => {
		try {
			const res = await fetcher(`/api/genius?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`);
			if (!res.ok) return { status: 'error', searchUrl };
			const body = (await res.json()) as GeniusResult;
			if (!body || typeof body.status !== 'string') return { status: 'error', searchUrl };
			return body;
		} catch {
			return { status: 'error', searchUrl };
		}
	})();
	memo.set(key, p);
	// Errors are not memoised — the next open retries. Neither is `unconfigured`
	// (quick-261213-geniusshow): the token may be provisioned mid-session, and a memoised
	// unconfigured would keep the pane empty until reload even after it lands.
	void p.then((r) => {
		if (r.status === 'error' || r.status === 'unconfigured') memo.delete(key);
	});
	return p;
}

/** Test hook. */
export function __resetMeaningsMemo(): void {
	memo.clear();
}
