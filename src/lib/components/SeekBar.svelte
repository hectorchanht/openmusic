<script lang="ts">
	// SeekBar: the ONE progress bar (Hector 2026-11-19: every bar shows what is buffered in grey behind
	// the played part, and seeks anywhere, buffered or not). The look is the global `.scrubber` skin
	// and the gesture is use:scrub; this adds the buffered layer and the three places it lives.
	//   full   NowPlaying: a 44px thumb band around the rail
	//   mini   Nowbar's top edge: a drag must go sideways first, so a scroll or a swipe still works
	//   still  Car Mode and TV: shows, never seeks
	import { scrub } from '$lib/actions/scrub';
	import KeyTip from '$lib/components/KeyTip.svelte';
	import { t } from '$lib/i18n';
	import { progressFraction } from '$lib/services/car-mode';
	import { seekTargetFraction, SEEK_STEP_SECONDS } from '$lib/services/transport-keys';
	import { player, fmtTime } from '$lib/stores/player.svelte';

	let {
		variant = 'full',
		preview = $bindable(null)
	}: {
		variant?: 'full' | 'mini' | 'still';
		/** Where the finger is (0..1) during a drag, else null: for a host with its own time readout. */
		preview?: number | null;
	} = $props();

	const frac = $derived(preview ?? progressFraction(player.currentTime, player.duration));
	const time = $derived(preview === null ? player.currentTime : preview * player.duration);
	const label = $derived(`${fmtTime(time)} / ${player.duration > 0 ? fmtTime(player.duration) : '--:--'}`);
	const spans = $derived(
		player.duration > 0
			? player.buffered.map(([from, to]) => {
					const left = progressFraction(from, player.duration);
					return { left, width: progressFraction(to, player.duration) - left };
				})
			: []
	);

	function onkeydown(e: KeyboardEvent) {
		if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
		const step = e.key === 'ArrowRight' ? SEEK_STEP_SECONDS : -SEEK_STEP_SECONDS;
		const target = seekTargetFraction(player.currentTime, player.duration, step);
		if (target !== null) player.seekFraction(target);
	}
</script>

{#snippet layers()}
	{#each spans as s, i (i)}
		<div class="seek-buf" style:left={`${s.left * 100}%`} style:width={`${s.width * 100}%`}></div>
	{/each}
	<div class="scrub-fill"></div>
{/snippet}

{#if variant === 'still'}
	<div class="scrubber still" style:--scrub-frac={frac} aria-hidden="true">{@render layers()}</div>
{:else}
	<div
		class="scrubber {variant}"
		class:tip-host={variant === 'full'}
		class:scrubbing={preview !== null}
		style:--scrub-frac={frac}
		role="slider"
		tabindex="0"
		aria-label={t('nowplaying.seek')}
		aria-valuemin="0"
		aria-valuemax="100"
		aria-valuenow={Math.round(frac * 100)}
		aria-valuetext={label}
		{onkeydown}
		use:scrub={{
			onSeek: (f) => player.seekFraction(f),
			onPreview: (f) => (preview = f),
			onScrubEnd: () => (preview = null),
			yieldToScroll: variant === 'mini'
		}}
	>
		{@render layers()}
		<div class="scrub-knob"></div>
		{#if variant === 'full'}
			<!-- quick-261008-keytip: focused arrows seek ±5s here; Shift+arrows seek ±5s globally. -->
			<KeyTip label={t('nowplaying.seek')} keys={['← →', 'Shift ← →']} />
		{:else if preview !== null}
			<span class="seek-time" style:left={`clamp(48px, ${frac * 100}%, calc(100% - 48px))`}>{label}</span>
		{/if}
	</div>
{/if}

<style>
	.seek-buf {
		position: absolute;
		height: var(--rail-h, 4px);
		border-radius: 4px;
		background: color-mix(in srgb, var(--color-text-muted) 60%, transparent);
		pointer-events: none;
	}
	/* quick-261102-s5t: the 14px rail is too small for the page's main gesture. This transparent band is
	   part of the element, so its presses land on the bar. 44px stops ~1px short of the artist row. */
	.full::after {
		content: '';
		position: absolute;
		inset-inline: 0;
		top: 50%;
		height: 44px;
		transform: translateY(-50%);
	}
	/* The rail sits on the bar's top edge. The press area goes 16px down: past the bar's padding, short
	   of the title, so a tap on the song still opens it. pan-y leaves an up/down drag to the page. */
	.mini {
		--rail-h: 3px;
		height: 16px;
		align-items: flex-start;
		touch-action: pan-y;
	}
	/* Hangs from the edge: the bar clips anything above it, so it grows downwards. */
	.mini .scrub-knob {
		top: 0;
		transform-origin: 50% 0;
		opacity: 0;
	}
	.mini:is(:hover, :focus-visible, .scrubbing) .scrub-knob {
		opacity: 1;
	}
	/* The docked bar clips what is above it, so the time shows below the finger, only while dragging. */
	.seek-time {
		position: absolute;
		top: 14px;
		transform: translateX(-50%);
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--color-surface-2);
		color: var(--color-text);
		font-size: 0.6875rem;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		pointer-events: none;
	}
	.still {
		height: var(--rail-h, 3px);
		cursor: default;
		pointer-events: none;
	}
</style>
