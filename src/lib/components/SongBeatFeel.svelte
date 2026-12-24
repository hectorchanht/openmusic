<script lang="ts">
	// quick-261223-feel: THE shared hit-feel kit (Hector 2026-12-23 — same 打擊感 in
	// every skin/mode; only Square passed). Every renderer drops this in at its hit
	// position: impact echo ring + shake-lite on hit, judgment label pop + 1.4s
	// fade-out rise, combo-escalated scale. MISS is red, flat, no echo burst — it
	// must never feel like a hit. Fixed geometry: absolute overlay, pointer-events
	// none, content never resizes the host (NO STRETCH).
	import { comboScale, isComboMilestone, type FeelGrade } from '$lib/services/songbeat-feel';

	let {
		pop = null,
		flash = null,
		combo = 0,
		x = 50,
		y = 50
	}: {
		pop?: { text: string; cls: string; hint: string; seq: number } | null;
		flash?: { j: FeelGrade; seq: number } | null;
		combo?: number;
		/** Hit position inside the host, % — echo centre + label anchor. */
		x?: number;
		y?: number;
	} = $props();
</script>

<span class="feel" aria-hidden="true" style:--sb-x={`${x}%`} style:--sb-y={`${y}%`} style:--sb-scale={comboScale(combo)}>
	{#if flash && flash.j !== 'miss' && flash.j !== 'break'}
		{#key flash.seq}<span class="echo {flash.j}" class:milestone={isComboMilestone(combo)}></span>{/key}
	{/if}
	{#if pop}
		{#key pop.seq}<span class="pop {pop.cls}">{pop.text}{#if pop.hint}<small>{pop.hint}</small>{/if}</span>{/key}
	{/if}
</span>

<style>
	.feel { position: absolute; inset: 0; pointer-events: none; z-index: 4; }
	/* Click echo: ring bursts from the hit point and fades — the screen answers. */
	.echo { position: absolute; left: var(--sb-x); top: var(--sb-y); width: 56px; height: 56px; margin: -28px 0 0 -28px; border-radius: 50%; border: 3px solid var(--color-accent, #00c2b8); background: color-mix(in srgb, var(--color-accent, #00c2b8) 28%, transparent); animation: sb-echo 0.38s ease-out forwards; }
	.echo.great { border-width: 2px; background: color-mix(in srgb, var(--color-accent, #00c2b8) 16%, transparent); }
	.echo.good { border-color: var(--color-text-muted); background: rgba(255,255,255,0.06); }
	.echo.ghost { border-color: var(--color-text-muted); border-width: 2px; background: transparent; opacity: 0.5; }
	.echo.milestone { border-width: 5px; box-shadow: 0 0 18px var(--color-accent, #00c2b8); }
	@keyframes sb-echo { 0% { opacity: 1; transform: scale(calc(0.55 * var(--sb-scale))) translate(0, 0); } 30% { transform: scale(calc(0.95 * var(--sb-scale))) translate(1px, -1px); } 100% { opacity: 0; transform: scale(calc(1.5 * var(--sb-scale))) translate(0, 0); } }
	/* Judgment label: pop in, hold, rise + fade out (quick-261213-popfeel 1.4s). */
	.pop { position: absolute; left: var(--sb-x); top: 8px; transform: translateX(-50%); font-size: 15px; font-weight: 900; letter-spacing: 0.06em; white-space: nowrap; animation: popfade 1.4s ease-out forwards; }
	.pop small { display: block; text-align: center; font-size: 10px; font-weight: 600; color: var(--color-text-muted); }
	.pop.perfect { color: var(--color-accent, #00c2b8); text-shadow: 0 0 12px color-mix(in srgb, var(--color-accent, #00c2b8) 70%, transparent); }
	.pop.great { color: var(--color-text); }
	.pop.good { color: var(--color-text-muted); }
	.pop.miss { color: #e5484d; }
	@keyframes popfade { 0% { opacity: 0; scale: calc(1.45 * var(--sb-scale)); translate: 0 6px; } 12% { opacity: 1; scale: var(--sb-scale); translate: 0 0; } 55% { opacity: 1; scale: var(--sb-scale); } 100% { opacity: 0; scale: calc(0.96 * var(--sb-scale)); translate: 0 -12px; } }
	@media (prefers-reduced-motion: reduce) { .echo, .pop { animation-duration: 0.01s; } }
</style>
