// conv-524 LYRIC-RANK-EVAL — score one ranked list against a LyricCase. PURE.
//
// Metric (IR offline evaluation, TREC-style golden set): Success@1 per case — rank 1 must be the
// original artist's original song — plus the original's rank (1-based, 0 = absent) so a report
// can show how far a miss fell (MRR over the set). Matching folds script (繁/簡) and strips
// bracketed qualifiers off nothing: a `青花瓷 (Live)` row is NOT the original song, so a title must
// equal an alias exactly after normalization (a ytmusic `木紋 - Mu Wen` row splits on ' - ').
import { foldScript } from '$lib/services/zh-convert';
import type { LyricCase } from './lyric-rank-set';

export interface RankedRow {
	artist: string;
	title: string;
	source?: string;
}

const norm = (s: string) =>
	foldScript(s ?? '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '');

function artistMatches(c: LyricCase, artist: string): boolean {
	const a = norm(artist);
	if (!a) return false;
	// A credit like `林俊傑/蔡卓妍` or `HOCC` — any listed alias as a whole segment.
	const parts = (artist ?? '').split(/[/、,&＆;；]|\s+feat\.?\s+/i).map(norm).filter(Boolean);
	return c.artists.some((x) => {
		const n = norm(x);
		return a === n || parts.includes(n);
	});
}

function titleMatches(c: LyricCase, title: string): boolean {
	const segs = [(title ?? ''), ...(title ?? '').split(/\s+-\s+/)].map(norm).filter(Boolean);
	return c.titles.some((x) => segs.includes(norm(x)));
}

/** True when this row IS the original recording of the case's song. */
export function isOriginal(c: LyricCase, row: RankedRow): boolean {
	return artistMatches(c, row.artist) && titleMatches(c, row.title);
}

export interface CaseResult {
	id: string;
	query: string;
	/** 1-based rank of the first original row; 0 = the original is not in the list. */
	originalRank: number;
	top1: string;
	pass: boolean;
}

export function evaluateCase(c: LyricCase, ranked: readonly RankedRow[]): CaseResult {
	const idx = ranked.findIndex((r) => isOriginal(c, r));
	const top = ranked[0];
	return {
		id: c.id,
		query: c.query,
		originalRank: idx + 1,
		top1: top ? `${top.artist} — ${top.title}${top.source ? ` [${top.source}]` : ''}` : '(empty)',
		pass: idx === 0
	};
}

/** Set summary: Success@1 and MRR (absent original contributes 0). */
export function summarize(results: readonly CaseResult[]) {
	const n = results.length || 1;
	const hits = results.filter((r) => r.pass).length;
	const mrr = results.reduce((s, r) => s + (r.originalRank > 0 ? 1 / r.originalRank : 0), 0) / n;
	return { cases: results.length, success1: hits / n, hits, mrr: Math.round(mrr * 1000) / 1000 };
}
