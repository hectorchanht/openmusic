<script lang="ts">
	// quick-261130-modes: Scan mode renderer (Cytus-family) — a SKIN-LAYER component over
	// the ONE core chart (services/songbeat-modes.ts scanLayout). A scan line sweeps the
	// page down then up; every note sits where the line will be at its hit moment. The
	// LINE gate (scanAccepts) and judgment live in the parent's onObjDown — this component
	// only draws and forwards presses, so the score language is the core's.
	import type { Judgment, Run } from '$lib/services/songbeat';
	import SongBeatFeel from '$lib/components/SongBeatFeel.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { isPerfectNow } from '$lib/services/songbeat-feel';
	import { scanVisible, scanLineY, scanPage, type ScanLayout } from '$lib/services/songbeat-modes';

	let { layout, run, now, pops, flash, onObjDown, onObjUp, groupLabel, combo = 0 }: {
		layout: ScanLayout;
		run: Run;
		now: number;
		pops: Record<number, { text: string; cls: string; hint: string; seq: number }>;
		flash: Record<number, { j: Judgment | 'ghost'; seq: number }>;
		onObjDown: (index: number, e: PointerEvent) => void;
		onObjUp: (index: number) => void;
		groupLabel: string;
		combo?: number;
	} = $props();

	const NOTE_D = 56;
	const lineY = $derived(scanLineY(now, layout.period));
	const goingDown = $derived(scanPage(now, layout.period) % 2 === 0);
	const visible = $derived(scanVisible(layout, run, now).toReversed());
	const recentPops = $derived(
		Object.entries(pops)
			.map(([k, p]) => ({ index: Number(k), p }))
			.toSorted((a, b) => b.p.seq - a.p.seq)
			.slice(0, 4)
	);
</script>

<div class="field" role="group" aria-label={groupLabel} style:--d={`${NOTE_D}px`}>
	<!-- The sweep box is inset by a note radius top and bottom, so a note at either turn
	     of the line (y 0 or 1) is drawn whole, never clipped by the field edge. -->
	<div class="sweep">
	<!-- The scan line: its position IS the judgment clock (scanAccepts). -->
	<div class="line" class:down={goingDown} style:top={`${lineY * 100}%`} aria-hidden="true"></div>
	{#each visible as v (v.obj.index)}
		{@const o = v.obj}
		{@const fl = flash[o.index]}
		{@const nextPage = o.page !== scanPage(now, layout.period)}
		{#if o.kind === 'hold'}
			<span class="holdbar" class:held={v.holding} aria-hidden="true"
				style:left={`${o.x * 100}%`}
				style:top={`${Math.min(o.y, o.endY) * 100}%`}
				style:height={`${Math.abs(o.endY - o.y) * 100}%`}></span>
		{/if}
		<button type="button" class="note" class:hold={o.kind === 'hold'} class:held={v.holding} class:preview={nextPage}
			class:flash-ghost={fl?.j === 'ghost'} class:flash-perfect={fl?.j === 'perfect'} class:flash-great={fl?.j === 'great'} class:flash-good={fl?.j === 'good'} class:flash-miss={fl?.j === 'miss'} class:perfect-now={isPerfectNow(o.t - now)} use:tapBounce
			style:left={`${o.x * 100}%`} style:top={`${(v.holding ? lineY : o.y) * 100}%`}
			aria-label={groupLabel}
			onpointerdown={(e) => onObjDown(o.index, e)}
			onpointerup={() => onObjUp(o.index)}
			onpointercancel={() => onObjUp(o.index)}>
			{#if !v.holding}
				<span class="approach" style:transform={`scale(${Math.max(0, Math.min(1, v.ring.scale))})`}></span>
			{/if}
		</button>
	{/each}
	{#each recentPops as rp (rp.index)}
		{@const o = layout.objects[rp.index]}
		{#if o}
			<SongBeatFeel pop={rp.p} flash={flash[rp.index]} {combo} x={o.x * 100} y={o.y * 100} />
		{/if}
	{/each}
	</div>
</div>

<style>
	.field { position: relative; width: 100%; aspect-ratio: 4 / 3; max-height: 62vh; border-radius: 14px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); overflow: hidden; touch-action: none; user-select: none; }
	.sweep { position: absolute; inset: calc(var(--d) / 2) 0; }
	.line { position: absolute; left: 0; right: 0; height: 3px; margin-top: -1.5px; background: var(--color-accent, #00c2b8); box-shadow: 0 0 10px var(--color-accent, #00c2b8); pointer-events: none; z-index: 2; }
	.note { position: absolute; width: var(--d); height: var(--d); margin: calc(var(--d) / -2) 0 0 calc(var(--d) / -2); border-radius: 50%; border: 3px solid var(--color-text); background: color-mix(in srgb, var(--color-accent, #00c2b8) 45%, transparent); padding: 0; cursor: pointer; touch-action: none; z-index: 3; }
	.note.hold { border-radius: 30%; }
	.note.held { background: var(--color-accent, #00c2b8); }
	.note.preview { opacity: 0.4; }
	.note.flash-ghost { border-color: var(--color-text-muted); }
	.approach { position: absolute; inset: 6px; border-radius: inherit; background: var(--color-text); opacity: 0.55; pointer-events: none; }
	.holdbar { position: absolute; width: 14px; margin-left: -7px; border-radius: 7px; background: var(--color-accent, #00c2b8); opacity: 0.35; pointer-events: none; z-index: 1; }
	.holdbar.held { opacity: 0.7; }
	/* quick-261223-feel: PERFECT moment indicator — target glows inside the window. */
	.perfect-now { border-color: var(--color-accent, #00c2b8) !important; box-shadow: 0 0 0 3px var(--color-accent, #00c2b8), 0 0 18px color-mix(in srgb, var(--color-accent, #00c2b8) 75%, transparent) !important; }
	.flash-perfect { border-color: var(--color-accent, #00c2b8) !important; box-shadow: 0 0 0 3px var(--color-accent, #00c2b8) inset; }
	.flash-great { border-color: var(--color-accent, #00c2b8) !important; }
	.flash-good { border-color: var(--color-text-muted) !important; }
	.flash-miss { border-color: #e5484d !important; }
</style>
