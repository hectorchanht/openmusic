// Daily live doctor — PURE half (openmusic-tubehaus-resolver, Hector 2026-12-01 23:42).
//
// "預咗 YouTube 會變 + SABR 做第二隻腳 + 每日 doctor 自我驗證": OpenMusic's own doctor, not just
// TubeHaus' `--doctor`. scripts/yt-doctor.mjs runs the live probes (Mac32 launchd, daily) and hands
// the per-leg results here; this module decides the colour and writes the board ticket. Kept
// import-free so Node 26 runs it straight from the .ts (type stripping) and vitest tests it.
//
// COLOURS (brief item g — never one green/red mush):
//   green  — every leg answered every sample.
//   yellow — one leg is DEAD (or flaky) while another stream leg still plays: "死咗一隻腳". Users do
//            not notice yet (the chain falls through), which is exactly why it must be LOUD — a
//            green total over a dead leg is silent breakage.
//   red    — every stream leg is dead, or the live production chain fails every sample: users hear it.

export type LegName = 'search' | 'visionos' | 'tubehaus' | 'edge';
/** The legs that can each play a song on their own (two independent principles: direct InnerTube
 *  VISIONOS vs TubeHaus, whose second foot is SABR). `edge` is the live production composite. */
export const STREAM_LEGS: readonly LegName[] = ['visionos', 'tubehaus'];

export interface SampleResult {
	videoId: string;
	ok: boolean;
	/** Upstream error text, verbatim but trimmed (the ticket quotes it). */
	error?: string;
	ms?: number;
	bytes?: number;
	/** e.g. the `x-ytmusic-tier` the live chain reported, or 'sabr' for a TubeHaus SABR URL. */
	via?: string;
}

export interface LegResult {
	leg: LegName;
	/** false when the leg was not probed at all (e.g. no TubeHaus base configured). */
	probed: boolean;
	samples: SampleResult[];
	/** Free-form extra evidence (health JSON, client row used). */
	note?: string;
}

export type LegState = 'ok' | 'flaky' | 'dead' | 'skipped';
export type DoctorLevel = 'green' | 'yellow' | 'red';

export function legState(l: LegResult): LegState {
	if (!l.probed || l.samples.length === 0) return 'skipped';
	const ok = l.samples.filter((s) => s.ok).length;
	if (ok === l.samples.length) return 'ok';
	return ok === 0 ? 'dead' : 'flaky';
}

export interface DoctorVerdict {
	level: DoctorLevel;
	states: Record<string, LegState>;
	dead: LegName[];
	flaky: LegName[];
	/** One line a human reads first. */
	headline: string;
}

export function classify(legs: LegResult[]): DoctorVerdict {
	const states: Record<string, LegState> = {};
	for (const l of legs) states[l.leg] = legState(l);
	const dead = legs.filter((l) => states[l.leg] === 'dead').map((l) => l.leg);
	const flaky = legs.filter((l) => states[l.leg] === 'flaky').map((l) => l.leg);
	const streamProbed = legs.filter((l) => STREAM_LEGS.includes(l.leg) && states[l.leg] !== 'skipped');
	const streamAlive = streamProbed.filter((l) => states[l.leg] === 'ok' || states[l.leg] === 'flaky');
	const edgeDead = states.edge === 'dead';
	let level: DoctorLevel;
	let headline: string;
	if ((streamProbed.length > 0 && streamAlive.length === 0) || edgeDead) {
		level = 'red';
		headline = edgeDead
			? 'RED — the live production chain failed every sample: users cannot play YouTube songs'
			: 'RED — every stream leg is dead (' + streamProbed.map((l) => l.leg).join(' + ') + ')';
	} else if (dead.length > 0 || flaky.length > 0) {
		level = 'yellow';
		headline =
			'YELLOW — ' +
			(dead.length ? 'dead leg: ' + dead.join(', ') : 'flaky leg: ' + flaky.join(', ')) +
			' — playback still covered by ' +
			(streamAlive.map((l) => l.leg).join(' + ') || 'the live chain') +
			', but one foot is gone';
	} else {
		level = 'green';
		const skipped = legs.filter((l) => states[l.leg] === 'skipped').map((l) => l.leg);
		headline =
			'GREEN — every probed leg answered every sample' + (skipped.length ? ` (not probed here: ${skipped.join(', ')})` : '');
	}
	return { level, states, dead, flaky, headline };
}

export interface RepairProposal {
	/** The config-table row that streamed in the repair probe, or null when none did. */
	row: Record<string, unknown> | null;
	tried: { client: string; ok: boolean; error?: string }[];
}

/** The board ticket body for a yellow/red run: which leg, which samples, the upstream error text,
 *  and (when the repair probe found one) the config-only change to make. */
export function ticketMarkdown(
	verdict: DoctorVerdict,
	legs: LegResult[],
	at: string,
	repair: RepairProposal | null
): string {
	const lines: string[] = [];
	lines.push(`# OpenMusic yt-doctor ${verdict.level.toUpperCase()} — ${at.slice(0, 10)}`);
	lines.push('');
	lines.push(`**${verdict.headline}**`);
	lines.push('');
	lines.push(`Run at ${at} by scripts/yt-doctor.mjs (OpenMusic daily live doctor, NO SILENT BREAKAGE).`);
	lines.push('');
	lines.push('## Legs');
	for (const l of legs) {
		lines.push(`### ${l.leg} — ${verdict.states[l.leg]}`);
		if (l.note) lines.push(`- note: ${l.note}`);
		for (const s of l.samples) {
			lines.push(
				`- ${s.ok ? 'ok  ' : 'FAIL'} ${s.videoId}` +
					(s.via ? ` via ${s.via}` : '') +
					(s.bytes != null ? ` ${s.bytes} B` : '') +
					(s.ms != null ? ` ${s.ms} ms` : '') +
					(s.error ? ` — \`${s.error.replace(/`/g, "'").slice(0, 300)}\`` : '')
			);
		}
	}
	lines.push('');
	lines.push('## What to do');
	if (repair?.row) {
		lines.push(
			'The repair probe found a client row that streams. Config-only fix: set `player` in ' +
				'`src/lib/proxy/yt-clients.json` to the row below, run `node scripts/yt-doctor.mjs --no-ticket`, ' +
				'and count it fixed only when the doctor re-check is GREEN (Assurance: a claim is not a check).'
		);
		lines.push('');
		lines.push('```json');
		lines.push(JSON.stringify(repair.row, null, '\t'));
		lines.push('```');
	} else if (repair) {
		lines.push(
			'The repair probe tried every `playerCandidates` row and none streamed: check yt-dlp ' +
				"INNERTUBE_CLIENTS / TubeHaus' clients.json for the current no-PoToken client, add it to " +
				'`playerCandidates`, re-run the doctor.'
		);
	} else {
		lines.push('Look at the failing leg above; its error text is the upstream answer verbatim.');
	}
	if (repair?.tried.length) {
		lines.push('');
		lines.push('Repair probe:');
		for (const t of repair.tried) lines.push(`- ${t.ok ? 'ok  ' : 'FAIL'} ${t.client}${t.error ? ` — ${t.error}` : ''}`);
	}
	lines.push('');
	return lines.join('\n');
}
