<script lang="ts">
	// quick-261122-voice — the AI voice button. Since openmusic-pilot-fixes-2026-11-30 #2 it is
	// DOCKED in the (app) layout's tab bar (hidden with the bar under NowPlaying / Car Mode). ONE tap opens the sheet
	// AND starts listening — `voice.start()` runs inside the click handler because Web Speech
	// needs the user gesture. 48px disc, high-contrast for the design target, an elderly
	// user who has never been shown the app.
	import { Mic } from '@lucide/svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { voice } from '$lib/stores/voice.svelte';
	import { t } from '$lib/i18n';
</script>

<button
	type="button"
	class="voice-fab"
	aria-label={t('voice.button')}
	title={t('voice.button')}
	use:tapBounce
	onclick={() => voice.start()}
>
	<Mic size={24} strokeWidth={2.25} />
</button>

<style>
	/* openmusic-pilot-fixes-2026-11-30 #2: DOCKED in the tab bar / desktop rail, never floating
	   over the page. A 48px primary disc — the largest target in the bar, still high-contrast for
	   the elderly design target — that takes a tab slot instead of covering one. */
	.voice-fab {
		flex: none;
		align-self: center;
		width: var(--tap-min);
		height: var(--tap-min);
		margin-inline: 4px;
		border-radius: 50%;
		border: 2px solid color-mix(in srgb, var(--color-on-primary) 25%, transparent);
		background: var(--color-primary);
		color: var(--color-on-primary);
		display: grid;
		place-items: center;
		cursor: pointer;
		box-shadow: 0 0 0 0 color-mix(in srgb, var(--color-primary) 60%, transparent);
		animation: voice-fab-breathe 3.2s ease-in-out infinite;
	}
	.voice-fab:focus-visible {
		outline: 3px solid var(--color-focus);
		outline-offset: 3px;
	}
	/* A slow halo so the button reads as "press me" without words. */
	@keyframes voice-fab-breathe {
		0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--color-primary) 55%, transparent); }
		50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--color-primary) 0%, transparent); }
	}
	/* The in-app Reduce-motion setting is handled globally (app.css :root[data-reduce-motion]). */
	@media (prefers-reduced-motion: reduce) {
		.voice-fab { animation: none; }
	}
	/* Desktop: the nav is the side rail — the disc sits in the rail column after the tabs. */
	@media (min-width: 1024px) {
		.voice-fab { margin: 8px auto 0; }
	}
</style>
