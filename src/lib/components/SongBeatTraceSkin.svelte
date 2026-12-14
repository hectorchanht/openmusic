<script lang="ts">
	// quick-261130-drag: Skin 7 — Trace (Drag/Trace action, Hector 2026-11-23 17:21).
	// The song's pitch contour scrolls through the field as a TRACK; while a drag runs
	// the finger must stay inside its corridor (the shape drawn around the track).
	// Stateless renderer (brief §2.2): visible notes + finger state arrive as props;
	// raw pointer down/move/up go out — judgment lives in songbeat-trace.ts.
	//
	// GROW-OUT skeleton (Hector 2026-11-23 22:09): the judge COLUMN sits at the field's
	// horizontal centre and IS the border / perfect line; a note's x is placed by
	// growOut() alone, so travel before the column mirrors travel after it.
	// NO STRETCH: the field height is fixed (FIELD_H); x scales to the measured width
	// only; every y lies inside the field margins and every corridor half-width fits
	// inside them (TRACE_Y_MARGIN pin), so the track can never leave the screen.
	import { growOut, type Judgment } from '$lib/services/songbeat';
	import type { VisibleTraceNote } from '$lib/services/songbeat-trace';

	const FIELD_H = 280;

	let {
		notes,
		approachSec,
		halfWidth,
		finger,
		followY,
		pop,
		flash,
		analysing,
		onTraceDown,
		onTraceMove,
		onTraceUp,
		groupLabel
	}: {
		notes: VisibleTraceNote[];
		approachSec: number;
		/** Corridor half-width, normalised field height. */
		halfWidth: number;
		finger: { down: boolean; y: number };
		/** The live drag's track height at the judge column (null = no drag live). */
		followY: number | null;
		pop: { text: string; cls: string; hint: string; seq: number } | null;
		flash: { j: Judgment | 'ghost' | 'break'; seq: number } | null;
		analysing: boolean;
		onTraceDown: (y: number, e: PointerEvent) => void;
		onTraceMove: (y: number) => void;
		onTraceUp: () => void;
		groupLabel: string;
	} = $props();

	let width = $state(360);
	const cx = $derived(width / 2);
	const halfX = $derived(Math.max(40, width / 2 - 10));
	const hwPx = $derived(halfWidth * FIELD_H);
	const xOf = (signedDt: number) => cx - growOut(signedDt, approachSec).offset * halfX;

	let fieldEl: HTMLDivElement | undefined = $state();
	function yFrom(e: PointerEvent): number {
		const r = fieldEl?.getBoundingClientRect();
		if (!r || r.height <= 0) return 0.5;
		return Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
	}
	function down(e: PointerEvent) {
		e.preventDefault();
		fieldEl?.setPointerCapture?.(e.pointerId);
		onTraceDown(yFrom(e), e);
	}
	function move(e: PointerEvent) {
		if (!finger.down) return;
		// Coalesced samples: judge on the newest one (no added frame of latency).
		const list = e.getCoalescedEvents?.() ?? [];
		onTraceMove(yFrom(list.length ? list[list.length - 1] : e));
	}
	function pathStr(n: VisibleTraceNote, now: number): string {
		return n.path.map((p) => `${xOf(now - p.t).toFixed(1)},${(p.y * FIELD_H).toFixed(1)}`).join(' ');
	}
</script>

<div
	class="field"
	role="group"
	aria-label={groupLabel}
	bind:this={fieldEl}
	bind:clientWidth={width}
	class:flash-perfect={flash?.j === 'perfect'}
	class:flash-miss={flash?.j === 'miss' || flash?.j === 'break'}
	onpointerdown={down}
	onpointermove={move}
	onpointerup={() => onTraceUp()}
	onpointercancel={() => onTraceUp()}
>
	<svg class="layer" width={width} height={FIELD_H} viewBox={`0 0 ${width} ${FIELD_H}`} aria-hidden="true">
		<!-- the judge column: the border / perfect line -->
		<line class="judge" x1={cx} x2={cx} y1="0" y2={FIELD_H} />
		{#each notes as n (n.index)}
			{@const now = n.t + n.signedDt}
			{#if n.type === 'drag'}
				<polyline class="corridor" class:broke={n.broke} points={pathStr(n, now)} stroke-width={2 * hwPx} />
				<polyline class="track" class:broke={n.broke} points={pathStr(n, now)} />
				{#if !n.holding}
					<circle class="head" cx={xOf(n.signedDt)} cy={(n.path[0]?.y ?? n.y) * FIELD_H} r={hwPx} />
				{/if}
			{:else if n.type === 'hold'}
				<line class="hold" class:holding={n.holding} x1={xOf(n.signedDt)} x2={xOf(n.signedDt - n.dur)} y1={n.y * FIELD_H} y2={n.y * FIELD_H} stroke-width={hwPx} />
			{:else}
				<circle class="tap" cx={xOf(n.signedDt)} cy={n.y * FIELD_H} r={hwPx * 0.8} />
			{/if}
		{/each}
		{#if followY !== null}
			<!-- the corridor box at the judge column: the finger belongs inside this ring -->
			<circle class="follow" cx={cx} cy={followY * FIELD_H} r={hwPx} />
		{/if}
		{#if finger.down}
			<circle class="finger" cx={cx} cy={finger.y * FIELD_H} r="7" />
		{/if}
	</svg>
	{#if analysing}
		<div class="analysing" aria-hidden="true"><span class="spin"></span></div>
	{/if}
	{#if pop}
		{#key pop.seq}<span class="pop {pop.cls}">{pop.text}{#if pop.hint}<small>{pop.hint}</small>{/if}</span>{/key}
	{/if}
</div>

<style>
	.field { position: relative; height: 280px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); border-radius: 14px; background: var(--color-surface-2); overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none; cursor: crosshair; }
	.layer { position: absolute; inset: 0; display: block; pointer-events: none; }
	.judge { stroke: var(--color-accent, #00c2b8); stroke-width: 2; opacity: 0.85; }
	.corridor { fill: none; stroke: var(--color-accent, #00c2b8); stroke-opacity: 0.16; stroke-linecap: round; stroke-linejoin: round; }
	.corridor.broke { stroke: #e5484d; stroke-opacity: 0.14; }
	.track { fill: none; stroke: var(--color-accent, #00c2b8); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
	.track.broke { stroke: #e5484d; }
	.head { fill: color-mix(in srgb, var(--color-accent, #00c2b8) 30%, transparent); stroke: var(--color-accent, #00c2b8); stroke-width: 3; }
	.tap { fill: color-mix(in srgb, var(--color-accent, #00c2b8) 30%, transparent); stroke: var(--color-accent, #00c2b8); stroke-width: 2; }
	.hold { stroke: var(--color-accent, #00c2b8); stroke-opacity: 0.45; stroke-linecap: round; }
	.hold.holding { stroke-opacity: 0.85; }
	.follow { fill: none; stroke: var(--color-text, #fff); stroke-width: 3; }
	.finger { fill: var(--color-text, #fff); }
	.flash-perfect { background: color-mix(in srgb, var(--color-accent, #00c2b8) 10%, var(--color-surface-2)); }
	.flash-miss { background: color-mix(in srgb, #e5484d 10%, var(--color-surface-2)); }
	.analysing { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
	.spin { width: 28px; height: 28px; border-radius: 50%; border: 3px solid var(--color-border, rgba(255,255,255,0.14)); border-top-color: var(--color-accent, #00c2b8); animation: spin 0.9s linear infinite; }
	@keyframes spin { to { transform: rotate(360deg); } }
	.pop { position: absolute; left: 50%; top: 10px; transform: translateX(-50%); z-index: 3; font-size: 14px; font-weight: 900; letter-spacing: 0.06em; pointer-events: none; animation: popfade 1.4s ease-out forwards /* quick-261213-popfeel: longer hold + fade-out rise (Hector: judgment flashed too briefly) */; white-space: nowrap; }
	.pop small { display: block; text-align: center; font-size: 10px; font-weight: 600; color: var(--color-text-muted); }
	.pop.perfect { color: var(--color-accent, #00c2b8); }
	.pop.great { color: var(--color-text); }
	.pop.good { color: var(--color-text-muted); }
	.pop.miss { color: #e5484d; }
	@keyframes popfade { 0% { opacity: 0; scale: 1.45; translate: 0 6px; } 12% { opacity: 1; scale: 1; translate: 0 0; } 55% { opacity: 1; scale: 1; } 100% { opacity: 0; scale: 0.96; translate: 0 -12px; } } }
</style>
