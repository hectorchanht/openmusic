<script lang="ts">
	// InterludeRing — THE interlude (blank-time / pure-music) indicator, quick-261201-lyinterlude.
	//
	// Hector 2026-11-23 17:14 CST superseded the 02:45 progress BAR: pure-music time is shown as the
	// DOWNLOAD RING progress indicator — so this component IS DownloadRing (one indicator family, no
	// second ring), fed the segment's 0..1 progress instead of byte progress. 17:19 CST: default =
	// ring only; the remaining-seconds countdown inside the ring is the opt-in
	// `settings.lyricsInterludeCountdown` toggle (Lyrics settings sheet). Every interlude surface —
	// NpLyrics playback, the LyricsEditor live preview, the SongBeat lyric strip — renders THIS, so
	// they all read the one flag and the one maths (activeInterludeAt / interludeCountdown in
	// services/lyrics-editor) and can never fork a second interlude look.
	//
	// No words, ever (02:45 doctrine: the lyric position carries no "Interlude" label). The number is
	// countdown information Hector explicitly asked for, not a label, and only when opted in.
	// Decoration for assistive tech: aria-hidden — the lyric list's own semantics are unchanged.
	import DownloadRing from '$lib/components/DownloadRing.svelte';
	import { settings } from '$lib/stores/settings.svelte';

	let {
		progress,
		remaining,
		preview = false
	}: {
		/** 0..1 through the segment (activeInterludeAt().progress). */
		progress: number;
		/** Whole seconds left, rounded up (activeInterludeAt().remaining / interludeCountdown). */
		remaining: number;
		/**
		 * quick-261222-lyrpreview: the blank has NOT started — the line before it is
		 * still being sung and this ring is the advance signal. Indeterminate
		 * (DownloadRing's spinning arc, its existing spinner) instead of a 0% fill,
		 * and never the countdown number: "seconds left" would still include the
		 * sung line and mislead the next entry. At the segment start the caller
		 * drops `preview` and the same ring becomes the determinate fill.
		 */
		preview?: boolean;
	} = $props();

	const showCount = $derived(settings.lyricsInterludeCountdown && !preview);
</script>

<span class="interlude-ring" data-interlude-ring data-interlude-preview={preview || undefined} aria-hidden="true">
	<DownloadRing value={preview ? undefined : progress}>
		<span class="box">{#if showCount}<span class="count" data-interlude-count>{remaining}</span>{/if}</span>
	</DownloadRing>
</span>

<style>
	.interlude-ring {
		display: flex;
		justify-content: center;
		align-items: center;
		/* Room for DownloadRing's outside overlay (--ring-gap 5px each side). */
		padding: 8px 0;
	}
	/* The glyph box DownloadRing sizes itself from (it has no size prop by design). */
	.box {
		display: inline-grid;
		place-items: center;
		width: 22px;
		height: 22px;
	}
	.count {
		font-size: 11px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		color: var(--color-text-muted);
	}
</style>
