<script lang="ts">
	// openmusic-songbeat-game-modes-batch2: Taiko mode renderer — a SKIN-LAYER component over
	// the ONE core chart (services/songbeat-modes.ts taikoLayout). One track: red (don) and
	// blue (ka) notes scroll right → left to the judge circle; holds are drumrolls. Below,
	// the drum: tap the FACE for don, the RIM for ka (F/J and D/K on a keyboard). Judgment
	// is the parent's laneTarget → core tapDown.
	import type { Judgment, Run } from '$lib/services/songbeat';
	import SongBeatFeel from '$lib/components/SongBeatFeel.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { isPerfectNow } from '$lib/services/songbeat-feel';
	import { laneVisible, type LaneLayout } from '$lib/services/songbeat-modes';

	let { layout, run, now, approachSec, pops, flash, keyLabels, donLabel, kaLabel, onLaneDown, onLaneUp, groupLabel, combo = 0 }: {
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
		combo?: number;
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
		<span class="target" class:perfect-now={visible.some((v) => isPerfectNow(v.obj.t - now))} style:left={`${JUDGE * 100}%`}>
			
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
		<SongBeatFeel pop={latestPop} flash={latestFlash?.f} {combo} x={JUDGE * 100} />
	</div>
	<div class="drum">
		<button type="button" class="rim" use:tapBounce aria-label={kaLabel} title={`${kaLabel} · ${keyLabels[1] ?? ''}`} data-lane="1"
			onpointerdown={(e) => onLaneDown(1, `ptr:${e.pointerId}`, e)}
			onpointerup={(e) => onLaneUp(`ptr:${e.pointerId}`)}
			onpointercancel={(e) => onLaneUp(`ptr:${e.pointerId}`)}>
			<span class="key ka-key" aria-hidden="true">{keyLabels[1] ?? ''}</span>
		</button>
		<button type="button" class="face" use:tapBounce aria-label={donLabel} title={`${donLabel} · ${keyLabels[0] ?? ''}`} data-lane="0"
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
	.note { position: absolute; top: 50%; width: var(--d); height: var(--d); margin: calc(var(--d) / -2) 0 0 calc(var(--d) / -2); border-radius: 50%; border: 3px solid var(--color-text); background: var(--don); box-shadow: 0 2px 5px rgba(0,0,0,0.4); z-index: 2; }
	.note.ka { background: var(--ka); }
	.note.roll-head { background: var(--roll); }
	.roll { position: absolute; top: 50%; height: calc(var(--d) - 10px); margin-top: calc((var(--d) - 10px) / -2); border-radius: 0 999px 999px 0; background: var(--roll); opacity: 0.55; z-index: 1; }
	.roll.held { opacity: 0.9; }
	.drum { position: relative; width: min(64vw, 232px); aspect-ratio: 1; touch-action: none; }
	.rim, .face { position: absolute; border-radius: 50%; padding: 0; cursor: pointer; touch-action: none; }
	.rim { inset: 0; border: 3px solid var(--color-text); background: color-mix(in srgb, var(--ka) 70%, var(--color-surface-2)); }
	.face { inset: 20%; border: 3px solid var(--color-text); background: color-mix(in srgb, var(--don) 80%, var(--color-surface-2)); box-shadow: inset 0 -6px 14px rgba(0,0,0,0.25); }
	.rim:active { filter: brightness(1.25); }
	.face:active { filter: brightness(1.2); }
	.rim:focus-visible, .face:focus-visible { outline: 2px solid var(--color-accent, #00c2b8); outline-offset: 3px; }
	.key { position: absolute; left: 0; right: 0; bottom: 18%; text-align: center; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: #fff; opacity: 0.85; }
	.ka-key { top: 4%; bottom: auto; }
	
	/* quick-261223-feel: PERFECT moment indicator — target glows inside the window. */
	.perfect-now { border-color: var(--color-accent, #00c2b8) !important; box-shadow: 0 0 0 3px var(--color-accent, #00c2b8), 0 0 18px color-mix(in srgb, var(--color-accent, #00c2b8) 75%, transparent) !important; }
</style>
