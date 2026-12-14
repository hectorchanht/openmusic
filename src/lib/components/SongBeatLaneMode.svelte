<script lang="ts">
	// openmusic-songbeat-game-modes-batch2: Lane mode renderer (DJMax/Beatmania family) — a
	// SKIN-LAYER component over the ONE core chart (services/songbeat-modes.ts laneLayout).
	// Notes fall down 4–6 columns to the judge line; holds are long notes. A whole column is
	// the touch target (multi-touch: one pointer per column). Judgment is NOT here: a press
	// calls onLaneDown(lane, source) and the parent runs laneTarget → core tapDown.
	import type { Judgment, Run } from '$lib/services/songbeat';
	import { laneVisible, barStateAt, type LaneLayout } from '$lib/services/songbeat-modes';

	let { layout, run, now, approachSec, pops, flash, keyLabels, onLaneDown, onLaneUp, groupLabel }: {
		layout: LaneLayout;
		run: Run;
		now: number;
		approachSec: number;
		pops: Record<number, { text: string; cls: string; hint: string; seq: number }>;
		flash: Record<number, { j: Judgment | 'ghost'; seq: number }>;
		keyLabels: string[];
		onLaneDown: (lane: number, source: string, e: PointerEvent) => void;
		onLaneUp: (source: string) => void;
		groupLabel: string;
	} = $props();

	const visible = $derived(laneVisible(layout, run, now, approachSec));
	const cols = $derived([...Array(layout.lanes).keys()]);
	/** The moving judge bar, seated by the track's sections (barStateAt). */
	const bar = $derived(barStateAt(layout, now));
	// Slide input: a pointer held down and dragged into another column takes a drag note
	// landing there (within its window) — the finger follows the note across the bar.
	const activePtr = new Map<number, number>();
	function fieldMove(e: PointerEvent) {
		const from = activePtr.get(e.pointerId);
		if (from === undefined) return;
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const lane = Math.min(layout.lanes - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * layout.lanes)));
		if (lane === from) return;
		activePtr.set(e.pointerId, lane);
		const target = visible.some((v) => v.obj.kind === 'drag' && v.obj.lane === lane && Math.abs(v.obj.t - now) <= 0.25);
		if (target) onLaneDown(lane, `ptr:${e.pointerId}`, e);
	}
</script>

<div class="field" role="group" aria-label={groupLabel} style:--n={layout.lanes} data-lanes={layout.lanes}
	onpointermove={fieldMove}>
	{#each cols as c (c)}
		{@const fl = flash[c]}
		{@const pop = pops[c]}
		<button type="button" class="col" aria-label={`${groupLabel} ${c + 1}`} data-lane={c}
			onpointerdown={(e) => { activePtr.set(e.pointerId, c); onLaneDown(c, `ptr:${e.pointerId}`, e); }}
			onpointerup={(e) => { activePtr.delete(e.pointerId); onLaneUp(`ptr:${e.pointerId}`); }}
			onpointercancel={(e) => { activePtr.delete(e.pointerId); onLaneUp(`ptr:${e.pointerId}`); }}>
			{#if fl}{#key fl.seq}<span class="beam {fl.j}" aria-hidden="true"></span>{/key}{/if}
			<span class="key" aria-hidden="true">{keyLabels[c] ?? ''}</span>
			{#if pop}{#key pop.seq}<span class="pop {pop.cls}">{pop.text}{#if pop.hint}<small>{pop.hint}</small>{/if}</span>{/key}{/if}
		</button>
	{/each}
	<div class="judge" style:top={`${bar.y * 100}%`} style:transform={`rotate(${bar.tilt}deg)`} aria-hidden="true">
		{#each cols as c (c)}<span class="receptor" aria-hidden="true"></span>{/each}
	</div>
	{#each visible as v (v.obj.index)}
		{@const o = v.obj}
		{@const barY = barStateAt(layout, o.t).y}
		{@const slide = o.kind === 'drag' && o.fromLane !== undefined ? o.fromLane + (o.lane - o.fromLane) * Math.min(1, Math.max(0, v.head)) ** 1.5 : o.lane}
		{@const left = `calc(${slide} * 100% / var(--n))`}
		{#if o.kind === 'hold'}
			<span class="holdbar" class:held={v.holding} aria-hidden="true"
				style:left
				style:top={`${Math.max(0, v.tail) * barY * 100}%`}
				style:height={`${Math.max(0, Math.min(v.head, 1) - Math.max(0, v.tail)) * barY * 100}%`}></span>
		{/if}
		<span class="note" class:hold={o.kind === 'hold'} class:drag={o.kind === 'drag'} class:held={v.holding} aria-hidden="true"
			style:left style:top={`${Math.min(v.head, 1.08) * barY * 100}%`}></span>
	{/each}
</div>

<style>
	.field { position: relative; display: grid; grid-template-columns: repeat(var(--n), 1fr); width: 100%; height: min(58vh, 440px); border-radius: 14px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); overflow: hidden; touch-action: none; user-select: none; }
	.col { position: relative; min-width: 44px; height: 100%; padding: 0; border: 0; border-inline-end: 1px solid var(--color-border, rgba(255,255,255,0.1)); background: transparent; cursor: pointer; touch-action: none; overflow: hidden; }
	.col:last-of-type { border-inline-end: 0; }
	.col:focus-visible { outline: 2px solid var(--color-accent, #00c2b8); outline-offset: -2px; }
	.key { position: absolute; left: 0; right: 0; bottom: 4%; text-align: center; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: var(--color-text-muted); }
	.beam { position: absolute; left: 0; right: 0; bottom: 0; height: 30%; background: linear-gradient(to top, color-mix(in srgb, var(--color-accent, #00c2b8) 55%, transparent), transparent); animation: beam 0.28s ease-out forwards; pointer-events: none; }
	.beam.ghost { background: linear-gradient(to top, color-mix(in srgb, var(--color-text-muted) 35%, transparent), transparent); }
	.beam.miss { background: linear-gradient(to top, color-mix(in srgb, #e5484d 45%, transparent), transparent); }
	.judge { position: absolute; left: -2%; right: -2%; height: 3px; margin-top: -1.5px; background: var(--color-text); opacity: 0.9; pointer-events: none; display: grid; grid-template-columns: repeat(var(--n), 1fr); transition: none; z-index: 1; }
	.receptor { justify-self: center; width: 34px; height: 14px; margin-top: -5.5px; border: 2px solid color-mix(in srgb, var(--color-text) 55%, transparent); border-radius: 4px; box-sizing: border-box; }
	.note.drag::before { background: var(--color-primary, #ffd60a); border-radius: 7px; clip-path: polygon(0 50%, 18% 0, 100% 0, 82% 50%, 100% 100%, 18% 100%); }
	.note { position: absolute; width: calc(100% / var(--n)); height: 14px; margin-top: -7px; padding: 0 4px; box-sizing: border-box; pointer-events: none; z-index: 2; }
	.note::before { content: ''; display: block; height: 100%; border-radius: 4px; background: var(--color-accent, #00c2b8); box-shadow: 0 2px 6px rgba(0,0,0,0.35); }
	.note.hold::before { background: var(--color-text); }
	.holdbar { position: absolute; width: calc(100% / var(--n)); padding: 0 12px; box-sizing: border-box; pointer-events: none; z-index: 1; }
	.holdbar::before { content: ''; display: block; height: 100%; border-radius: 3px; background: var(--color-text); opacity: 0.3; }
	.holdbar.held::before { opacity: 0.6; background: var(--color-accent, #00c2b8); }
	.pop { position: absolute; left: 50%; top: 70%; transform: translateX(-50%); font-size: 13px; font-weight: 900; letter-spacing: 0.04em; white-space: nowrap; pointer-events: none; animation: popfade 1.4s ease-out forwards /* quick-261213-popfeel: longer hold + fade-out rise (Hector: judgment flashed too briefly) */; z-index: 3; }
	.pop small { display: block; text-align: center; font-size: 10px; font-weight: 600; color: var(--color-text-muted); }
	.pop.perfect { color: var(--color-accent, #00c2b8); }
	.pop.great { color: var(--color-text); }
	.pop.good { color: var(--color-text-muted); }
	.pop.miss { color: #e5484d; }
	@keyframes beam { from { opacity: 1; } to { opacity: 0; } }
	@keyframes popfade { 0% { opacity: 0; scale: 1.45; translate: 0 6px; } 12% { opacity: 1; scale: 1; translate: 0 0; } 55% { opacity: 1; scale: 1; } 100% { opacity: 0; scale: 0.96; translate: 0 -12px; } } }
	@media (prefers-reduced-motion: reduce) { .beam, .pop { animation-duration: 0.01s; } }
</style>
