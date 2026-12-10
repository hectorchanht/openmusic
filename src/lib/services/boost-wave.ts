// boost-wave — SVG path geometry for THE LIVING WAVE (openmusic-boost-chart, Amendment 3): per-song
// momentum sparklines and the hero streamgraph. Pure + dependency-free (node-testable); the chart
// page binds the strings to <path d>. Smoothing is a monotone-ish midpoint quadratic, so a wave never
// overshoots below its baseline (a count can never look negative).

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

function smooth(pts: readonly [number, number][]): string {
	const n = pts.length;
	if (n === 0) return '';
	const P = (p: readonly [number, number]) => `${fmt(p[0])},${fmt(p[1])}`;
	const mid = (a: readonly [number, number], b: readonly [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
	let d = `M${P(pts[0])}`;
	if (n === 1) return `${d} L${P(pts[0])}`;
	if (n === 2) return `${d} L${P(pts[1])}`;
	// quadratic between midpoints with the data point as control: the curve stays inside the
	// hull of its three points, so it never dips below the baseline.
	d += ` L${P(mid(pts[0], pts[1]))}`;
	for (let i = 1; i < n - 1; i++) d += ` Q${P(pts[i])} ${P(mid(pts[i], pts[i + 1]))}`;
	return `${d} L${P(pts[n - 1])}`;
}

/** A single momentum line scaled to its own max (shape, not magnitude). Flat zero → baseline. */
export function wavePath(values: readonly number[], w: number, h: number): string {
	if (!values.length) return '';
	const max = Math.max(1, ...values);
	const step = values.length > 1 ? w / (values.length - 1) : 0;
	const pad = 1.5;
	return smooth(values.map((v, i) => [i * step, h - pad - (Math.max(0, v) / max) * (h - 2 * pad)]));
}

/**
 * Streamgraph bands (silhouette / centred baseline) for several series of equal length. Each
 * band is a closed area; thickness ∝ that song's daily count, all scaled to the busiest day.
 */
export function streamPaths(series: readonly (readonly number[])[], w: number, h: number): string[] {
	const n = series.length;
	if (!n) return [];
	const len = Math.max(...series.map((s) => s.length));
	if (len < 2) return [];
	const totals = Array.from({ length: len }, (_, i) => series.reduce((a, s) => a + Math.max(0, s[i] ?? 0), 0));
	const max = Math.max(1, ...totals);
	const scale = (h - 2) / max;
	const step = w / (len - 1);
	const out: string[] = [];
	const base = totals.map((tot) => h / 2 - (tot * scale) / 2);
	const acc = [...base];
	for (const s of series) {
		const top: [number, number][] = [];
		const bot: [number, number][] = [];
		for (let i = 0; i < len; i++) {
			const y0 = acc[i];
			const y1 = y0 + Math.max(0, s[i] ?? 0) * scale;
			top.push([i * step, y0]);
			bot.push([i * step, y1]);
			acc[i] = y1;
		}
		const back = smooth([...bot].reverse()).replace(/^M/, 'L');
		out.push(`${smooth(top)} ${back} Z`);
	}
	return out;
}
