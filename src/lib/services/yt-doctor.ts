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

/** How long the doctor waits before re-probing a dead visionos leg. googlevideo refuses this
 *  host's IP in bursts that outlast the 3 s per-sample retry (YELLOW 2026-12-19: 3/3 × 403, a
 *  re-run 60 s later GREEN, the next one dead again), so one leg-wide re-probe after a settle
 *  window separates a burst from a real death — the `for:` duration of an SRE alert rule. */
export const SETTLE_MS = 90_000;

/** A dead visionos leg is re-probed once after SETTLE_MS before it counts (and before the repair
 *  probe may propose another row: a burst also fails the repair's try of the current row). */
export function needsSettle(verdict: DoctorVerdict): boolean {
	return verdict.states.visionos === 'dead';
}

/** Fold the settle re-probe into the leg. The re-probe decides each sample, but the first run's
 *  error is kept on every sample (via / error text), so a burst is recorded, never silent. */
export function settleLeg(first: LegResult, again: LegResult, waitedMs: number): LegResult {
	const secs = Math.round(waitedMs / 1000);
	const samples = again.samples.map((s, i) => {
		const before = first.samples.find((f) => f.videoId === s.videoId) ?? first.samples[i];
		const was = before && !before.ok ? before.error ?? 'fail' : null;
		if (!was) return s;
		return s.ok
			? { ...s, via: `${s.via ?? '?'} (settled ${secs}s; 1st: ${was})` }
			: { ...s, error: `${s.error ?? 'fail'} (and ${secs}s before: ${was})` };
	});
	const note = [again.note ?? first.note, `re-probed after a ${secs}s settle: 1st run ${first.samples.filter((s) => !s.ok).length}/${first.samples.length} FAIL`]
		.filter(Boolean)
		.join('; ');
	return { ...again, samples, note };
}

export interface RepairProposal {
	/** The config-table row that streamed in the repair probe, or null when none did. */
	row: Record<string, unknown> | null;
	/** The `player` row the failing leg used. A repair row equal to it is no fix: the failure was
	 *  transient (RED 2026-12-16 proposed "set player to" the very row already set). */
	current?: Record<string, unknown>;
	tried: { client: string; ok: boolean; error?: string }[];
}

/** Key-order-independent equality of two flat config rows. */
export function sameRow(a: Record<string, unknown> | null | undefined, b: Record<string, unknown> | null | undefined): boolean {
	if (!a || !b) return false;
	const ka = Object.keys(a).sort();
	const kb = Object.keys(b).sort();
	return ka.length === kb.length && ka.every((k, i) => k === kb[i] && JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** An edge sample error that is YouTube refusing the Cloudflare egress IP itself: the bot gate on
 *  `player` (LOGIN_REQUIRED, 503) or googlevideo refusing the bytes after a resolve that succeeded
 *  (HTTP 403 via visionos — RED 2026-12-17). Both are fixed only by a tier off that egress. */
const EGRESS_REFUSED = /LOGIN_REQUIRED|not a bot|^HTTP 403\b/i;

/** The live edge failed on YouTube refusing its egress while the TubeHaus tier is not switched on in
 *  production: no client row can fix that from config — the tier needs its production host. Holds for
 *  a dead edge, and for a flaky one (YELLOW 2026-12-17: 2/3 × 403) when the off-egress legs are healthy,
 *  since then the gate is the only failure in the run. */
export function edgeBotGatedWithoutTubehaus(legs: LegResult[]): boolean {
	const edge = legs.find((l) => l.leg === 'edge');
	if (!edge) return false;
	const st = legState(edge);
	if (st !== 'dead' && st !== 'flaky') return false;
	if (st === 'flaky' && legs.some((l) => l.leg !== 'edge' && (legState(l) === 'dead' || legState(l) === 'flaky'))) return false;
	return edge.samples
		.filter((s) => !s.ok)
		.every((s) => EGRESS_REFUSED.test(s.error ?? '') && /tubehaus=unconfigured/.test(s.error ?? ''));
}

/** What the doctor can see on its own host when TubeHaus' health does not answer (YELLOW 2026-12-21:
 *  bare `fetch failed` for a day). Gathered by scripts/yt-doctor.mjs only when TubeHaus' address is
 *  one of this host's own interfaces. */
export interface TubehausHostFacts {
	port: number;
	/** the process listening on the TubeHaus port, or null when nothing listens */
	listener: { pid: number; exe: string; exeExists: boolean } | null;
	/** macOS Application Firewall: on, and the paths it lists (socketfilterfw --listapps) */
	firewallOn: boolean;
	firewallApps: string[];
}

/** The `.app` bundle macOS' firewall keys a binary under (Homebrew's framework Python runs as
 *  …/Resources/Python.app/Contents/MacOS/Python), else the binary itself. */
export function firewallAppPath(exe: string): string {
	const i = exe.indexOf('.app/');
	return i > 0 ? exe.slice(0, i + 4) : exe;
}

const STABLE_PY = '/usr/bin/python3';

/** Name the host-side cause of an unreachable TubeHaus, or '' when none of the known causes holds.
 *  Known causes (2026-12-21): the launchd job is down; a Homebrew upgrade deleted the binary the
 *  running server was started from; or the firewall does not list the interpreter it now runs under,
 *  so macOS drops every inbound tailnet connection while the server looks healthy. */
export function diagnoseTubehausDown(f: TubehausHostFacts): string {
	if (!f.listener) {
		return `cause: nothing listens on :${f.port} — the launchd job lol.openmusic.tubehaus is down (launchctl print gui/$(id -u)/lol.openmusic.tubehaus; kickstart it)`;
	}
	const { pid, exe, exeExists } = f.listener;
	if (!exeExists) {
		return `cause: pid ${pid} runs ${exe}, which no longer exists on disk (a Homebrew upgrade replaced it) — restart the job, and point its plist at ${STABLE_PY} so the next upgrade cannot do it again`;
	}
	const app = firewallAppPath(exe);
	if (f.firewallOn && !f.firewallApps.includes(app)) {
		return `cause: the macOS Application Firewall does not list ${app} (pid ${pid}), so it drops inbound connections to :${f.port} — point the plist at ${STABLE_PY} (already allowed, never moved by Homebrew) or allow it: sudo /usr/libexec/ApplicationFirewall/socketfilterfw --add '${app}' --unblockapp '${app}'`;
	}
	return '';
}

/** Name of the open human gate that holds an edge RED of this kind (HUMAN-GATES.md row title). */
export const TUBEHAUS_GATE = 'OpenMusic TubeHaus production host';

/** Where a non-green run is filed. A run held by the open TubeHaus human gate goes to `parked/`
 *  under one stable name with a GATE line (no day suffix): a daily pending ticket for a gate only
 *  Hector can open just spends an agent session a day re-learning it (RED 2026-12-16, 2026-12-17).
 *  Everything else goes to `pending/` as before, one file per day. */
export function ticketTarget(verdict: DoctorVerdict, legs: LegResult[], day: string): { column: 'pending' | 'parked'; name: string; gated: boolean } {
	if (verdict.level !== 'green' && edgeBotGatedWithoutTubehaus(legs)) {
		return { column: 'parked', name: 'openmusic-yt-doctor-tubehaus-gate.md', gated: true };
	}
	return { column: 'pending', name: `openmusic-yt-doctor-${verdict.level}-${day}.md`, gated: false };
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
	if (edgeBotGatedWithoutTubehaus(legs)) {
		lines.push(
			`> GATE: ${TUBEHAUS_GATE} (~/agent-board/.planning/todos/HUMAN-GATES.md). ` +
				'TRIGGER: `TUBEHAUS_BASE_URL` + `TUBEHAUS_AUTH` set on the openmusic Pages project and the doctor edge leg GREEN.'
		);
		lines.push('');
	}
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
	const gated = edgeBotGatedWithoutTubehaus(legs);
	if (gated) {
		lines.push(
			'**Live edge:** YouTube refuses the production edge\'s Cloudflare egress IP — the bot gate on ' +
				'`player` (LOGIN_REQUIRED) or googlevideo 403 on the bytes after a VISIONOS resolve — and the TubeHaus tier is switched off in production ' +
				'(`TUBEHAUS_BASE_URL` / `TUBEHAUS_AUTH` unset on the openmusic Pages project → `x-ytmusic-tubehaus: unconfigured`). ' +
				'No client row in yt-clients.json fixes this. The fix is the open human gate ' +
				`"${TUBEHAUS_GATE}" in ` +
				'~/agent-board/.planning/todos/HUMAN-GATES.md ' +
				'(pick the host, then set both Pages secrets); see docs/spikes/tubehaus-2026-12-06/README.md.'
		);
		lines.push('');
	}
	if (repair?.row && sameRow(repair.row, repair.current)) {
		lines.push(
			'The current `player` row streams again on the repair re-probe: the failure above was transient ' +
				'(e.g. a burst of googlevideo 403s). No config change — re-run `node scripts/yt-doctor.mjs --no-ticket`; ' +
				'if the leg keeps dying day after day, add a fresh row to `playerCandidates`.'
		);
	} else if (repair?.row) {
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
	} else if (!gated) {
		const cause = legs.find((l) => l.leg === 'tubehaus' && verdict.states.tubehaus === 'dead')?.note?.match(/cause: .*/)?.[0];
		lines.push(
			cause
				? `TubeHaus is down on the doctor's own host — ${cause}. Count it fixed only when \`node scripts/yt-doctor.mjs --no-ticket\` shows the tubehaus leg ok.`
				: 'Look at the failing leg above; its error text is the upstream answer verbatim.'
		);
	}
	if (repair?.tried.length) {
		lines.push('');
		lines.push('Repair probe:');
		for (const t of repair.tried) lines.push(`- ${t.ok ? 'ok  ' : 'FAIL'} ${t.client}${t.error ? ` — ${t.error}` : ''}`);
	}
	lines.push('');
	return lines.join('\n');
}
