<script lang="ts">
	// openmusic-songbeat-game-modes-batch2: Arrow mode renderer (DDR family) — a SKIN-LAYER
	// component over the ONE core chart (services/songbeat-modes.ts arrowLayout). Arrows rise
	// to the four receptors (← ↓ ↑ →); holds are freeze arrows. Each column is a touch
	// target; keyboard / dance pad come in through the parent. Judgment is the parent's
	// laneTarget → core tapDown.
	import type { Judgment, Run } from '$lib/services/songbeat';
	import { laneVisible, type LaneLayout } from '$lib/services/songbeat-modes';
	import { ArrowBigLeft, ArrowBigDown, ArrowBigUp, ArrowBigRight } from '@lucide/svelte';

	let { layout, run, now, approachSec, pops, flash, keyLabels, dirLabels, onLaneDown, onLaneUp, groupLabel }: {
		layout: LaneLayout;
		run: Run;
		now: number;
		approachSec: number;
		pops: Record<number, { text: string; cls: string; hint: string; seq: number }>;
		flash: Record<number, { j: Judgment | 'ghost'; seq: number }>;
		keyLabels: string[];
		dirLabels: string[];
		onLaneDown: (lane: number, source: string, e: PointerEvent) => void;
		onLaneUp: (source: string) => void;
		groupLabel: string;
	} = $props();

	const ICONS = [ArrowBigLeft, ArrowBigDown, ArrowBigUp, ArrowBigRight];
	/** Receptor height (share of the field from the top). */
	const RECEPTOR = 0.12;
	const SIZE = 44;
	const visible = $derived(laneVisible(layout, run, now, approachSec));
	/** head 0 = bottom edge, 1 = on the receptor, >1 = past it (above). */
	const yOf = (p: number) => (RECEPTOR + (1 - p) * (1 - RECEPTOR)) * 100;
</script>

<div class="field" role="group" aria-label={groupLabel} style:--s={`${SIZE}px`}>
	{#each [0, 1, 2, 3] as c (c)}
		{@const fl = flash[c]}
		{@const pop = pops[c]}
		{@const Icon = ICONS[c]}
		<button type="button" class="col" aria-label={dirLabels[c]} data-lane={c}
			onpointerdown={(e) => onLaneDown(c, `ptr:${e.pointerId}`, e)}
			onpointerup={(e) => onLaneUp(`ptr:${e.pointerId}`)}
			onpointercancel={(e) => onLaneUp(`ptr:${e.pointerId}`)}>
			<span class="receptor" style:top={`${RECEPTOR * 100}%`} aria-hidden="true">
				{#if fl}{#key fl.seq}<span class="burst {fl.j}"></span>{/key}{/if}
				<Icon size={SIZE} strokeWidth={1.75} />
			</span>
			<span class="key" aria-hidden="true">{keyLabels[c] ?? ''}</span>
			{#if pop}{#key pop.seq}<span class="pop {pop.cls}">{pop.text}{#if pop.hint}<small>{pop.hint}</small>{/if}</span>{/key}{/if}
		</button>
	{/each}
	{#each visible as v (v.obj.index)}
		{@const o = v.obj}
		{@const Icon = ICONS[o.lane] ?? ArrowBigUp}
		{#if o.kind === 'hold'}
			<span class="freeze" class:held={v.holding} aria-hidden="true"
				style:left={`${(o.lane + 0.5) * 25}%`}
				style:top={`${yOf(Math.min(v.head, 1))}%`}
				style:height={`${Math.max(0, yOf(v.tail) - yOf(Math.min(v.head, 1)))}%`}></span>
		{/if}
		<span class="arrow" class:hold={o.kind === 'hold'} class:held={v.holding} aria-hidden="true"
			style:left={`${(o.lane + 0.5) * 25}%`} style:top={`${yOf(v.holding ? 1 : v.head)}%`}>
			<Icon size={SIZE} strokeWidth={1.75} />
		</span>
	{/each}
</div>

<style>
	.field { position: relative; display: grid; grid-template-columns: repeat(4, 1fr); width: 100%; height: min(58vh, 440px); border-radius: 14px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); overflow: hidden; touch-action: none; user-select: none; }
	.col { position: relative; min-width: 44px; height: 100%; padding: 0; border: 0; background: transparent; cursor: pointer; touch-action: none; color: var(--color-text-muted); }
	.col:focus-visible { outline: 2px solid var(--color-accent, #00c2b8); outline-offset: -2px; }
	.receptor { position: absolute; left: 50%; width: var(--s); height: var(--s); margin: calc(var(--s) / -2) 0 0 calc(var(--s) / -2); display: grid; place-items: center; opacity: 0.7; }
	.burst { position: absolute; inset: -8px; border-radius: 50%; background: color-mix(in srgb, var(--color-accent, #00c2b8) 45%, transparent); animation: burst 0.3s ease-out forwards; }
	.burst.ghost { background: color-mix(in srgb, var(--color-text-muted) 30%, transparent); }
	.burst.miss { background: color-mix(in srgb, #e5484d 40%, transparent); }
	.key { position: absolute; left: 0; right: 0; top: calc(12% + var(--s) / 2 + 4px); text-align: center; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; }
	.arrow { position: absolute; width: var(--s); height: var(--s); margin: calc(var(--s) / -2) 0 0 calc(var(--s) / -2); display: grid; place-items: center; color: var(--color-accent, #00c2b8); pointer-events: none; z-index: 2; filter: drop-shadow(0 2px 3px rgba(0,0,0,0.4)); }
	.arrow :global(svg) { fill: color-mix(in srgb, var(--color-accent, #00c2b8) 40%, transparent); }
	.arrow.hold { color: var(--color-text); }
	.arrow.hold :global(svg) { fill: color-mix(in srgb, var(--color-text) 30%, transparent); }
	.freeze { position: absolute; width: 18px; margin-left: -9px; border-radius: 0 0 9px 9px; background: var(--color-text); opacity: 0.28; pointer-events: none; z-index: 1; }
	.freeze.held { opacity: 0.6; background: var(--color-accent, #00c2b8); }
	.pop { position: absolute; left: 50%; top: 24%; transform: translateX(-50%); font-size: 13px; font-weight: 900; letter-spacing: 0.04em; white-space: nowrap; pointer-events: none; animation: popfade 1.4s ease-out forwards /* quick-261213-popfeel: longer hold + fade-out rise (Hector: judgment flashed too briefly) */; z-index: 3; }
	.pop small { display: block; text-align: center; font-size: 10px; font-weight: 600; color: var(--color-text-muted); }
	.pop.perfect { color: var(--color-accent, #00c2b8); }
	.pop.great { color: var(--color-text); }
	.pop.good { color: var(--color-text-muted); }
	.pop.miss { color: #e5484d; }
	@keyframes burst { from { opacity: 1; transform: scale(0.8); } to { opacity: 0; transform: scale(1.25); } }
	@keyframes popfade { 0% { opacity: 0; scale: 1.45; translate: 0 6px; } 12% { opacity: 1; scale: 1; translate: 0 0; } 55% { opacity: 1; scale: 1; } 100% { opacity: 0; scale: 0.96; translate: 0 -12px; } } }
	@media (prefers-reduced-motion: reduce) { .burst, .pop { animation-duration: 0.01s; } }
</style>
