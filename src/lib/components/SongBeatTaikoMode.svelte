<script lang="ts">
	// openmusic-songbeat-game-modes-batch2: Taiko mode renderer — a SKIN-LAYER component over
	// the ONE core chart (services/songbeat-modes.ts taikoLayout). One track: red (don) and
	// blue (ka) notes scroll right → left to the judge circle; holds are drumrolls. Below,
	// the drum: tap the FACE for don, the RIM for ka (F/J and D/K on a keyboard). Judgment
	// is the parent's laneTarget → core tapDown.
	import type { Judgment, Run } from '$lib/services/songbeat';
	import { laneVisible, type LaneLayout } from '$lib/services/songbeat-modes';

	let { layout, run, now, approachSec, pops, flash, keyLabels, donLabel, kaLabel, onLaneDown, onLaneUp, groupLabel }: {
		layout: LaneLayout;
		run: Run;
		now: number;
		approachSec: number;
		pops: Record<number, { text: string; cls: string; hint: string; seq: number }>;
		flash: Record<number, { j: Judgment | 'ghost'; seq: number }>;
		keyLabels: string[];
		donLabel: string;
		kaLabel: string;
		onLaneDown: (lane: number, source: string, e: PointerEvent) => void;
		onLaneUp: (source: string) => void;
		groupLabel: string;
	} = $props();

	/** Judge circle x (share of the track from the left). */
	const JUDGE = 0.14;
	const NOTE_D = 40;
	const visible = $derived(laneVisible(layout, run, now, approachSec).toReversed());
	const xOf = (p: number) => (JUDGE + (1 - p) * (1 - JUDGE)) * 100;
	const latestPop = $derived(
		Object.values(pops).toSorted((a, b) => b.seq - a.seq)[0] ?? null
	);
	const latestFlash = $derived(
		Object.entries(flash).map(([k, f]) => ({ lane: Number(k), f })).toSorted((a, b) => b.f.seq - a.f.seq)[0] ?? null
	);
</script>

<div class="taiko" role="group" aria-label={groupLabel} style:--d={`${NOTE_D}px`}>
	<div class="track" aria-hidden="true">
		<span class="target" style:left={`${JUDGE * 100}%`}>
			{#if latestFlash}{#key latestFlash.f.seq}<span class="burst {latestFlash.f.j}" class:ka={latestFlash.lane === 1}></span>{/key}{/if}
		</span>
		{#each visible as v (v.obj.index)}
			{@const o = v.obj}
			{#if o.kind === 'hold'}
				<span class="roll" class:held={v.holding}
					style:left={`${xOf(Math.min(v.head, 1))}%`}
					style:width={`${Math.max(0, xOf(v.tail) - xOf(Math.min(v.head, 1)))}%`}></span>
			{/if}
			<span class="note" class:ka={o.lane === 1} class:roll-head={o.kind === 'hold'}
				style:left={`${xOf(v.holding ? 1 : v.head)}%`}></span>
		{/each}
		{#if latestPop}{#key latestPop.seq}<span class="pop {latestPop.cls}" style:left={`${JUDGE * 100}%`}>{latestPop.text}{#if latestPop.hint}<small>{latestPop.hint}</small>{/if}</span>{/key}{/if}
	</div>
	<div class="drum">
		<button type="button" class="rim" aria-label={kaLabel} title={`${kaLabel} · ${keyLabels[1] ?? ''}`} data-lane="1"
			onpointerdown={(e) => onLaneDown(1, `ptr:${e.pointerId}`, e)}
			onpointerup={(e) => onLaneUp(`ptr:${e.pointerId}`)}
			onpointercancel={(e) => onLaneUp(`ptr:${e.pointerId}`)}>
			<span class="key ka-key" aria-hidden="true">{keyLabels[1] ?? ''}</span>
		</button>
		<button type="button" class="face" aria-label={donLabel} title={`${donLabel} · ${keyLabels[0] ?? ''}`} data-lane="0"
			onpointerdown={(e) => onLaneDown(0, `ptr:${e.pointerId}`, e)}
			onpointerup={(e) => onLaneUp(`ptr:${e.pointerId}`)}
			onpointercancel={(e) => onLaneUp(`ptr:${e.pointerId}`)}>
			<span class="key" aria-hidden="true">{keyLabels[0] ?? ''}</span>
		</button>
	</div>
</div>

<style>
	.taiko { --don: #e5484d; --ka: #3e8ef7; --roll: #f5b301; display: flex; flex-direction: column; gap: 14px; align-items: center; user-select: none; }
	.track { position: relative; width: 100%; height: 84px; border-radius: 14px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); overflow: hidden; }
	.target { position: absolute; top: 50%; width: calc(var(--d) + 10px); height: calc(var(--d) + 10px); margin: calc((var(--d) + 10px) / -2) 0 0 calc((var(--d) + 10px) / -2); border-radius: 50%; border: 3px solid var(--color-text); opacity: 0.75; }
	.burst { position: absolute; inset: -10px; border-radius: 50%; background: color-mix(in srgb, var(--don) 45%, transparent); animation: burst 0.3s ease-out forwards; }
	.burst.ka { background: color-mix(in srgb, var(--ka) 45%, transparent); }
	.burst.ghost { background: color-mix(in srgb, var(--color-text-muted) 30%, transparent); }
	.burst.miss { background: transparent; }
	.note { position: absolute; top: 50%; width: var(--d); height: var(--d); margin: calc(var(--d) / -2) 0 0 calc(var(--d) / -2); border-radius: 50%; border: 3px solid var(--color-text); background: var(--don); box-shadow: 0 2px 5px rgba(0,0,0,0.4); z-index: 2; }
	.note.ka { background: var(--ka); }
	.note.roll-head { background: var(--roll); }
	.roll { position: absolute; top: 50%; height: calc(var(--d) - 10px); margin-top: calc((var(--d) - 10px) / -2); border-radius: 0 999px 999px 0; background: var(--roll); opacity: 0.55; z-index: 1; }
	.roll.held { opacity: 0.9; }
	.pop { position: absolute; top: 4px; transform: translateX(-50%); font-size: 13px; font-weight: 900; letter-spacing: 0.04em; white-space: nowrap; pointer-events: none; animation: popfade 1.4s ease-out forwards /* quick-261213-popfeel: longer hold + fade-out rise (Hector: judgment flashed too briefly) */; z-index: 3; }
	.pop small { display: inline; margin-left: 4px; font-size: 10px; font-weight: 600; color: var(--color-text-muted); }
	.pop.perfect { color: var(--roll); }
	.pop.great { color: var(--color-text); }
	.pop.good { color: var(--color-text-muted); }
	.pop.miss { color: var(--ka); }
	.drum { position: relative; width: min(64vw, 232px); aspect-ratio: 1; touch-action: none; }
	.rim, .face { position: absolute; border-radius: 50%; padding: 0; cursor: pointer; touch-action: none; }
	.rim { inset: 0; border: 3px solid var(--color-text); background: color-mix(in srgb, var(--ka) 70%, var(--color-surface-2)); }
	.face { inset: 20%; border: 3px solid var(--color-text); background: color-mix(in srgb, var(--don) 80%, var(--color-surface-2)); box-shadow: inset 0 -6px 14px rgba(0,0,0,0.25); }
	.rim:active { filter: brightness(1.25); }
	.face:active { filter: brightness(1.2); }
	.rim:focus-visible, .face:focus-visible { outline: 2px solid var(--color-accent, #00c2b8); outline-offset: 3px; }
	.key { position: absolute; left: 0; right: 0; bottom: 18%; text-align: center; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: #fff; opacity: 0.85; }
	.ka-key { top: 4%; bottom: auto; }
	@keyframes burst { from { opacity: 1; transform: scale(0.8); } to { opacity: 0; transform: scale(1.3); } }
	@keyframes popfade { 0% { opacity: 0; scale: 1.45; translate: 0 6px; } 12% { opacity: 1; scale: 1; translate: 0 0; } 55% { opacity: 1; scale: 1; } 100% { opacity: 0; scale: 0.96; translate: 0 -12px; } } }
	@media (prefers-reduced-motion: reduce) { .burst, .pop { animation-duration: 0.01s; } }
</style>
