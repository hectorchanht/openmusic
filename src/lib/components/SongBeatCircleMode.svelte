<script lang="ts">
	// quick-261130-modes: Circle mode renderer (osu!-family) — a SKIN-LAYER component over
	// the ONE core chart (services/songbeat-modes.ts circleLayout). It draws circles on a
	// 2-D field, sliders (hold + follow the ball along the path) and spinners (hold +
	// keep rotating). Judgment is NOT here: a press calls onObjDown(index) and a release /
	// broken follow / stalled spin calls onObjUp(index); the parent judges through the
	// core run API, so combo / miss / fail / score are the core's, identical to the pads.
	import type { Judgment } from '$lib/services/songbeat';
	import SongBeatFeel from '$lib/components/SongBeatFeel.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { isPerfectNow } from '$lib/services/songbeat-feel';
	import {
		circleVisible,
		sliderPoint,
		insideFollow,
		angleDelta,
		spinnerStalled,
		type CircleLayout
	} from '$lib/services/songbeat-modes';
	import type { Run } from '$lib/services/songbeat';

	let { layout, run, now, approachSec, pops, flash, onObjDown, onObjUp, groupLabel, combo = 0 }: {
		layout: CircleLayout;
		run: Run;
		now: number;
		approachSec: number;
		pops: Record<number, { text: string; cls: string; hint: string; seq: number }>;
		flash: Record<number, { j: Judgment | 'ghost'; seq: number }>;
		onObjDown: (index: number, e: PointerEvent) => void;
		onObjUp: (index: number) => void;
		groupLabel: string;
		combo?: number;
	} = $props();

	/** Hit-circle diameter in px (fixed geometry — NO STRETCH). */
	const CIRCLE_D = 64;
	let fieldEl = $state<HTMLDivElement | null>(null);
	let fieldW = $state(320);
	let fieldH = $state(240);

	// Earliest on top (note lock): render latest first so earlier ones paint over them.
	const visible = $derived(circleVisible(layout, run, now, approachSec).toReversed());
	// Recent pops only (a pop is keyed by note index in positional modes).
	const recentPops = $derived(
		Object.entries(pops)
			.map(([k, p]) => ({ index: Number(k), p }))
			.toSorted((a, b) => b.p.seq - a.p.seq)
			.slice(0, 4)
	);

	// Spinner rotation tracking (per held spinner): last pointer angle + last spin time.
	const spin = new Map<number, { angle: number; lastAt: number; total: number }>();
	let spinTotal = $state<Record<number, number>>({});

	function fieldXY(e: PointerEvent): { x: number; y: number } {
		const r = fieldEl?.getBoundingClientRect();
		return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: 0, y: 0 };
	}

	function down(index: number, e: PointerEvent, isSpinner: boolean): void {
		onObjDown(index, e);
		if (isSpinner) {
			const p = fieldXY(e);
			spin.set(index, { angle: Math.atan2(p.y - fieldH / 2, p.x - fieldW / 2), lastAt: now, total: 0 });
		}
	}

	function move(index: number, e: PointerEvent, kind: 'circle' | 'slider' | 'spinner'): void {
		if (run.notes[index]?.state !== 'holding') return;
		const p = fieldXY(e);
		if (kind === 'slider') {
			const o = layout.objects.find((x) => x.index === index);
			// Leaving the follow circle releases the hold (osu!'s slider break) — the core
			// then scores the partial hold exactly as a pad release would.
			if (o && !insideFollow(o, now, p.x, p.y, fieldW, fieldH, CIRCLE_D / 2)) up(index);
		} else if (kind === 'spinner') {
			const s = spin.get(index);
			if (!s) return;
			const a = Math.atan2(p.y - fieldH / 2, p.x - fieldW / 2);
			const d = angleDelta(s.angle, a);
			s.angle = a;
			if (Math.abs(d) > 0.05) {
				s.lastAt = now;
				s.total += Math.abs(d);
				spinTotal = { ...spinTotal, [index]: s.total };
			}
		}
	}

	function up(index: number): void {
		spin.delete(index);
		onObjUp(index);
	}

	// A held spinner that stops rotating releases (you must keep spinning).
	$effect(() => {
		const t = now;
		for (const [index, s] of spin) {
			if (run.notes[index]?.state !== 'holding') {
				spin.delete(index);
			} else if (spinnerStalled(s.lastAt, t)) {
				up(index);
			}
		}
	});

	const pathD = (o: CircleLayout['objects'][number]) =>
		o.path ? `M ${o.x * fieldW} ${o.y * fieldH} Q ${o.path.cx * fieldW} ${o.path.cy * fieldH} ${o.path.ex * fieldW} ${o.path.ey * fieldH}` : '';
</script>

<div class="field" role="group" aria-label={groupLabel} bind:this={fieldEl} bind:clientWidth={fieldW} bind:clientHeight={fieldH} style:--d={`${CIRCLE_D}px`}>
	<svg class="paths" width={fieldW} height={fieldH} aria-hidden="true">
		{#each visible as v (v.obj.index)}
			{#if v.obj.kind === 'slider'}
				<path d={pathD(v.obj)} class="track" class:held={v.holding} style:stroke-width={`${CIRCLE_D}px`} />
				<path d={pathD(v.obj)} class="track-core" style:stroke-width={`${CIRCLE_D - 8}px`} />
			{/if}
		{/each}
	</svg>
	{#each visible as v (v.obj.index)}
		{@const o = v.obj}
		{@const fl = flash[o.index]}
		{#if o.kind === 'spinner'}
			<button type="button" class="spinner" class:held={v.holding} aria-label={groupLabel}
				onpointerdown={(e) => down(o.index, e, true)}
				onpointermove={(e) => move(o.index, e, 'spinner')}
				onpointerup={() => up(o.index)}
				onpointercancel={() => up(o.index)}>
				<span class="spin-ring" style:transform={`rotate(${(spinTotal[o.index] ?? 0) * 57.3}deg)`}></span>
				{#if v.holding}<span class="spin-fill" style:transform={`scale(${1 - v.holdProgress})`}></span>{/if}
				{#if !v.holding}<span class="approach" style:transform={`scale(${Math.max(0, v.ring.scale)})`}></span>{/if}
			</button>
		{:else}
			{@const ball = v.holding ? sliderPoint(o, v.holdProgress) : { x: o.x, y: o.y }}
			<button type="button" class="circle" class:held={v.holding}
				class:flash-ghost={fl?.j === 'ghost'} class:flash-perfect={fl?.j === 'perfect'} class:flash-great={fl?.j === 'great'} class:flash-good={fl?.j === 'good'} class:flash-miss={fl?.j === 'miss'} class:perfect-now={isPerfectNow(v.signedDt)} use:tapBounce
				style:left={`${ball.x * 100}%`} style:top={`${ball.y * 100}%`}
				aria-label={`${o.comboNumber}`}
				onpointerdown={(e) => down(o.index, e, false)}
				onpointermove={(e) => move(o.index, e, o.kind)}
				onpointerup={() => up(o.index)}
				onpointercancel={() => up(o.index)}>
				{#if !v.holding}
					<!-- GROW-OUT law: the ring reaches the circle's border exactly at the hit moment. -->
					<span class="approach" style:transform={`scale(${Math.max(0, v.ring.scale)})`} style:opacity={v.signedDt <= 0 ? 0.35 + 0.65 * Math.min(1, 1 + v.signedDt / approachSec) : 1}></span>
					<span class="num">{o.comboNumber}</span>
				{:else}
					<span class="follow"></span>
				{/if}
			</button>
		{/if}
	{/each}
	{#each recentPops as rp (rp.index)}
		{@const o = layout.objects[rp.index]}
		{#if o}
			<SongBeatFeel pop={rp.p} flash={flash[rp.index]} {combo} x={(o.kind === 'spinner' ? 0.5 : o.x) * 100} y={(o.kind === 'spinner' ? 0.5 : o.y) * 100} />
		{/if}
	{/each}
</div>

<style>
	.field { position: relative; width: 100%; aspect-ratio: 4 / 3; max-height: 62vh; border-radius: 14px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); overflow: hidden; touch-action: none; user-select: none; }
	.paths { position: absolute; inset: 0; pointer-events: none; }
	.track { fill: none; stroke: var(--color-accent, #00c2b8); stroke-linecap: round; opacity: 0.35; }
	.track.held { opacity: 0.55; }
	.track-core { fill: none; stroke: var(--color-surface-2); stroke-linecap: round; opacity: 0.7; }
	.circle { position: absolute; width: var(--d); height: var(--d); margin: calc(var(--d) / -2) 0 0 calc(var(--d) / -2); border-radius: 50%; border: 3px solid var(--color-text); background: color-mix(in srgb, var(--color-accent, #00c2b8) 55%, transparent); color: var(--color-text); display: grid; place-items: center; padding: 0; cursor: pointer; touch-action: none; }
	.circle.held { background: var(--color-accent, #00c2b8); }
	.circle.flash-ghost { border-color: var(--color-text-muted); }
	.num { font-size: 20px; font-weight: 900; pointer-events: none; }
	.approach { position: absolute; inset: -3px; border-radius: 50%; border: 3px solid var(--color-accent, #00c2b8); pointer-events: none; }
	.follow { position: absolute; inset: calc(var(--d) * -0.7); border-radius: 50%; border: 2px solid var(--color-accent, #00c2b8); opacity: 0.6; pointer-events: none; }
	.spinner { position: absolute; left: 50%; top: 50%; width: 70%; aspect-ratio: 1; max-height: 90%; transform: translate(-50%, -50%); border-radius: 50%; border: 2px dashed var(--color-text-muted); background: transparent; padding: 0; cursor: grab; touch-action: none; }
	.spinner.held { border-color: var(--color-accent, #00c2b8); }
	.spin-ring { position: absolute; inset: 10%; border-radius: 50%; border: 4px solid transparent; border-top-color: var(--color-accent, #00c2b8); pointer-events: none; }
	.spin-fill { position: absolute; inset: 0; border-radius: 50%; background: var(--color-accent, #00c2b8); opacity: 0.18; pointer-events: none; transition: transform 0.1s linear; }
	/* quick-261223-feel: PERFECT moment indicator — target glows inside the window. */
	.perfect-now { border-color: var(--color-accent, #00c2b8) !important; box-shadow: 0 0 0 3px var(--color-accent, #00c2b8), 0 0 18px color-mix(in srgb, var(--color-accent, #00c2b8) 75%, transparent) !important; }
	.flash-perfect { border-color: var(--color-accent, #00c2b8) !important; box-shadow: 0 0 0 3px var(--color-accent, #00c2b8) inset; }
	.flash-great { border-color: var(--color-accent, #00c2b8) !important; }
	.flash-good { border-color: var(--color-text-muted) !important; }
	.flash-miss { border-color: #e5484d !important; }
</style>
