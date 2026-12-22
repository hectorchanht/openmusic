<script lang="ts">
	// quick-261222-deepguide — Home's lightweight "explore the deep features"
	// guide (Hector 2026-12-22; Dawn Design v1.8 入門容易，精通艱難， Apple
	// Design skill §2). Search-and-play stays the untouched first minute: this
	// card sits UNDER the search pill, never over it, and points one tap each
	// at the deep entrances that already exist — lyrics (the NowPlaying tab),
	// translation settings, playlists, account sync. Dismissible with ✕ and
	// remembered in localStorage (services/deep-guide owns the key + table),
	// so a user who has found their depth never sees it again. Tapping a chip
	// does NOT dismiss: exploring one entrance leaves the others signposted.
	import { goto } from '$app/navigation';
	import { Sparkles, X, MicVocal, Languages, ListMusic, RefreshCw } from '@lucide/svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { t, type TranslationKey } from '$lib/i18n';
	import { player } from '$lib/stores/player.svelte';
	import { requestNpTab } from '$lib/stores/np-tab.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import {
		DEEP_GUIDE_DISMISSED_KEY,
		DEEP_GUIDE_DESTINATIONS,
		deepGuideDismissed,
		type DeepGuideDestinationId
	} from '$lib/services/deep-guide';

	// Read once at init (the app is client-rendered, ssr=false) so a dismissed
	// guide never flashes; storage can throw (private mode) — then the guide
	// simply shows and dismissal lasts the session.
	let visible = $state(
		(() => {
			try {
				return !deepGuideDismissed(localStorage.getItem(DEEP_GUIDE_DISMISSED_KEY));
			} catch {
				return true;
			}
		})()
	);

	function dismiss() {
		visible = false;
		try {
			localStorage.setItem(DEEP_GUIDE_DISMISSED_KEY, '1');
		} catch {
			/* session-only dismissal; never block on storage */
		}
	}

	// One visual anchor per destination, reusing the glyphs those surfaces
	// already carry (MicVocal = the lyrics tab, ListMusic = playlists,
	// RefreshCw = sync on the account page) — same anchor, same category.
	const CHIPS: Record<DeepGuideDestinationId, { icon: typeof MicVocal; label: TranslationKey }> = {
		lyrics: { icon: MicVocal, label: 'nowplaying.lyrics' },
		translation: { icon: Languages, label: 'lyricsSettings.translation' },
		playlists: { icon: ListMusic, label: 'library.playlists' },
		sync: { icon: RefreshCw, label: 'home.deepSync' }
	};

	function open(id: DeepGuideDestinationId, href: string | null) {
		if (id === 'lyrics') {
			if (player.current) {
				// Straight to the existing entrance: request the tab, then expand
				// the sheet (pending-request seam covers a not-yet-mounted sheet).
				// Playback is untouched — expand() only flips visibility.
				requestNpTab('lyrics');
				player.expand();
			} else {
				// No song yet: lyrics live on a playing song, so the honest first
				// step is search (the main path), with a one-line signpost.
				toast.show(t('home.deepLyricsHint'));
				void goto('/search');
			}
			return;
		}
		if (href) void goto(href);
	}
</script>

{#if visible}
	<section class="deep-guide" data-testid="deep-guide" aria-label={t('home.deepTitle')}>
		<div class="dg-head">
			<Sparkles size={16} class="dg-icon" aria-hidden="true" />
			<h2 class="dg-title">{t('home.deepTitle')}</h2>
			<button
				type="button"
				class="dg-close"
				aria-label={t('menu.close')}
				title={t('menu.close')}
				onclick={dismiss}
				use:tapBounce
			>
				<X size={16} aria-hidden="true" />
			</button>
		</div>
		<div class="dg-chips">
			{#each DEEP_GUIDE_DESTINATIONS as dest (dest.id)}
				{@const chip = CHIPS[dest.id]}
				<button
					type="button"
					class="dg-chip"
					data-deep-dest={dest.id}
					onclick={() => open(dest.id, dest.href)}
					use:tapBounce
				>
					<chip.icon size={18} aria-hidden="true" />
					<span class="dg-chip-label">{t(chip.label)}</span>
				</button>
			{/each}
		</div>
	</section>
{/if}

<style>
	/* Geometry is the design's, never the content's (NO-STRETCH): the card is
	   full-width of its column, chips are equal minmax(0,1fr) cells whose
	   labels ellipsize, and the close target is a fixed 44px box. At 360px
	   the 2×2 grid leaves each chip ~150px — icon + one short label, no
	   horizontal overflow at any label length or font scale. */
	.deep-guide {
		box-sizing: border-box;
		width: 100%;
		max-width: 100%;
		margin: 0 0 18px;
		padding: 10px 12px 12px;
		border-radius: 14px;
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		color: var(--color-text);
	}
	.dg-head {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.deep-guide :global(.dg-icon) {
		color: var(--color-primary);
		flex: none;
	}
	.dg-title {
		flex: 1;
		min-width: 0;
		margin: 0;
		font-size: 0.9375rem;
		font-weight: 700;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.dg-close {
		flex: none;
		width: 44px;
		height: 44px;
		margin: -6px -8px -6px 0;
		display: grid;
		place-items: center;
		border: none;
		border-radius: 50%;
		background: none;
		color: var(--color-text-muted);
		cursor: pointer;
	}
	.dg-chips {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
		margin-top: 8px;
	}
	@media (min-width: 640px) {
		.dg-chips {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.dg-chip {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		min-height: 48px;
		padding: 8px 12px;
		border-radius: 12px;
		border: 1px solid var(--color-border);
		background: var(--color-surface-2);
		color: var(--color-text);
		font: inherit;
		font-size: 0.875rem;
		font-weight: 600;
		text-align: start;
		cursor: pointer;
	}
	.dg-chip :global(svg) {
		flex: none;
		color: var(--color-primary);
	}
	.dg-chip-label {
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	@media (hover: hover) {
		.dg-chip:hover {
			border-color: color-mix(in srgb, var(--color-primary) 45%, var(--color-border));
		}
		.dg-close:hover {
			color: var(--color-text);
		}
	}
</style>
