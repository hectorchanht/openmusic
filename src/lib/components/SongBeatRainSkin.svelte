<script lang="ts">
	// Workstream F / Skin F — Rain: the notes fall as rain. Four open lanes with
	// no hard grid — slim droplet notes with a short fall streak, a soft surface
	// line to land on, and a fixed puddle target in each lane where the drop
	// must land. Stateless renderer (brief §2.2): the visible-note set + raw
	// down/up callbacks arrive as props; the core judges, sounds and scores.
	//
	// GROW-OUT skeleton (Hector 2026-11-23 22:09 — shared by every skin): the
	// surface line sits at the field's CENTRE and IS the border / perfect line.
	// A drop's centre is placed by growOut() alone — the fall above the line
	// mirrors the fall below it exactly; the puddle is what the drop aligns
	// with at PERFECT. Holds fall as one long streak (tail→head on the same
	// scale), draining through the line as the hold runs.
	// Fixed piece sizes (NO STRETCH): 22px drops, 44×14px puddles; field
	// height is the container's (280px panel / full height fullscreen).
	//
	// Workstream H (Icon Status Mapping): the lane's instrument is the shared
	// SongBeatPadIcon glyph at the lane's foot; its word is aria-label only.
	import { tapBounce } from '$lib/actions/tapBounce';
	import SongBeatFeel from '$lib/components/SongBeatFeel.svelte';
	import { isPerfectNow } from '$lib/services/songbeat-feel';
	import { PAD_LABEL } from '$lib/services/songbeat-skins';
	import { growOut, lanePad, type Judgment, type VisibleNote } from '$lib/services/songbeat';
	import SongBeatPadIcon from '$lib/components/SongBeatPadIcon.svelte';

	// quick-261223-goat: %-geometry (surface line 50%, drops in % of height)
	// so fullscreen is full-height; judgment is time-based in the core and
	// the visual line can never drift from it. Drop size stays fixed px.

	let { notes, lanes, approachSec, pops, flash, onPadDown, onPadUp, groupLabel, combo = 0 }: {
		notes: VisibleNote[];
		/** Lane indices in display order (mirror-aware, resolved by the caller). */
		lanes: number[];
		approachSec: number;
		pops: Record<number, { text: string; cls: string; hint: string; seq: number }>;
		flash: Record<number, { j: Judgment | 'ghost'; seq: number }>;
		onPadDown: (lane: number, e: PointerEvent) => void;
		onPadUp: (lane: number) => void;
		groupLabel: string;
		combo?: number;
	} = $props();
</script>

<div class="rain-field" role="group" aria-label={groupLabel}>
	<div class="surface-line" aria-hidden="true"></div>
	{#each lanes as lane (lane)}
		{@const pop = pops[lane]}
		{@const fl = flash[lane]}
		<div class="lane">
			<button
				type="button"
				class="lane-hit"
				class:flash-perfect={fl?.j === 'perfect'}
				class:flash-great={fl?.j === 'great'}
				class:flash-good={fl?.j === 'good'}
				class:flash-miss={fl?.j === 'miss'}
				class:perfect-now={notes.some((n) => n.lane === lane && isPerfectNow(n.signedDt))}
				aria-label={PAD_LABEL[lanePad(lane)]}
				onpointerdown={(e) => onPadDown(lane, e)}
				onpointerup={() => onPadUp(lane)}
				onpointercancel={() => onPadUp(lane)}
				use:tapBounce
			>
				<span class="puddle" aria-hidden="true"></span>
				<span class="lane-icon"><SongBeatPadIcon pad={lanePad(lane)} size={26} /></span>
				<SongBeatFeel {pop} flash={fl} {combo} />
			</button>
			{#each notes.filter((n) => n.lane === lane) as n (n.index)}
				{@const g = growOut(n.signedDt, approachSec)}
				{@const y = 50 * (1 + g.offset)}
				{#if n.type === 'hold'}
					<!-- A hold is one long streak of rain: tail→head on the growOut
					     scale, draining through the surface line as it is held. -->
					{@const tailY = 50 * (1 + g.offset - n.dur / Math.max(0.1, approachSec))}
					<span class="streak" class:holding={n.holding} style:top={`${tailY}%`} style:height={`${Math.max(0, y - tailY)}%`}></span>
				{:else}
					<span class="fall-streak" style:top={`${y}%`}></span>
				{/if}
				<span class="drop" class:holding={n.holding} class:low={n.voice === 'low'} style:opacity={n.strength !== undefined ? 0.55 + 0.45 * n.strength : undefined} style:top={`${y}%`}></span>
			{/each}
		</div>
	{/each}
</div>

<style>
	.rain-field { position: relative; display: flex; height: 280px; border-radius: 14px; background: var(--color-surface-2); overflow: hidden; }
	.surface-line { position: absolute; left: 0; right: 0; top: 50%; height: 0; border-top: 2px solid var(--color-accent, #00c2b8); opacity: 0.7; z-index: 2; pointer-events: none; }
	.lane { position: relative; flex: 1 1 0; min-width: 0; }
	.lane + .lane { border-inline-start: 1px dotted var(--color-border, rgba(255,255,255,0.14)); }
	.lane-hit { position: absolute; inset: 0; width: 100%; border: 0; background: transparent; color: var(--color-text); cursor: pointer; touch-action: none; }
	.lane-hit:active { background: var(--color-surface-3, rgba(255,255,255,0.05)); }
	/* The puddle: the drop's landing target on the surface line (44×14 fixed). */
	.puddle { position: absolute; left: 50%; transform: translate(-50%, -50%); top: 50%; width: 44px; height: 14px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); border-radius: 50%; pointer-events: none; }
	.lane-icon { position: absolute; left: 0; right: 0; bottom: 8px; display: grid; place-items: center; color: var(--color-text-muted); pointer-events: none; }
	/* The drop: a fixed 22px droplet — same size for every note, forever. */
	.drop { position: absolute; left: 50%; margin-left: -11px; transform: translateY(-50%); width: 22px; height: 22px; border-radius: 50% 50% 50% 50% / 62% 62% 38% 38%; background: radial-gradient(circle at 35% 30%, color-mix(in srgb, var(--color-accent, #00c2b8) 55%, white), var(--color-accent, #00c2b8) 65%); pointer-events: none; z-index: 1; }
	/* quick-261130-audiogen: music dimensions — the size law holds; strength = opacity, warm = low band. */
	.drop.low { background: radial-gradient(circle at 35% 30%, color-mix(in srgb, #f5a524 55%, white), #f5a524 65%); }
	.drop.holding { outline: 2px solid var(--color-accent, #00c2b8); outline-offset: 2px; }
	.fall-streak { position: absolute; left: 50%; margin-left: -0.5px; width: 1px; height: 24px; transform: translateY(calc(-100% - 11px)); background: linear-gradient(to top, var(--color-accent, #00c2b8), transparent); opacity: 0.5; pointer-events: none; z-index: 0; }
	.streak { position: absolute; left: 50%; width: 4px; transform: translateX(-50%); border-radius: 2px; background: linear-gradient(to bottom, transparent, var(--color-accent, #00c2b8)); opacity: 0.55; pointer-events: none; z-index: 0; }
	.streak.holding { opacity: 0.85; }
	.flash-perfect { background: color-mix(in srgb, var(--color-accent, #00c2b8) 18%, transparent); }
	.flash-great { background: color-mix(in srgb, var(--color-accent, #00c2b8) 10%, transparent); }
	.flash-good { background: rgba(255,255,255,0.05); }
	.flash-miss { background: rgba(229,72,77,0.14); }
	/* quick-261223-feel: PERFECT moment indicator — target glows inside the window. */
	.perfect-now { border-color: var(--color-accent, #00c2b8) !important; box-shadow: 0 0 0 3px var(--color-accent, #00c2b8), 0 0 18px color-mix(in srgb, var(--color-accent, #00c2b8) 75%, transparent) !important; }
</style>
