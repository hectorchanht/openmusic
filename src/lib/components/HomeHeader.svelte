<script lang="ts">
	// HomeHeader — Home's top row: brand, tip jar, layout editor, settings (design-lint T2: page
	// chrome lives in a component). The sub-pages use PageHeader.
	import { LayoutGrid, Settings } from '@lucide/svelte';
	import { goto } from '$app/navigation';
	import Logo from '$lib/components/Logo.svelte';
	import SponsoredStrip from '$lib/components/SponsoredStrip.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { t } from '$lib/i18n';
</script>

<header class="topnav">
	<div class="brand"><Logo /><span class="brand-name"><span>Open</span><span class="brand-music">Music</span></span></div>
	<div class="top-actions">
		<!-- quick-261119-tiponly: SponsoredStrip is now ONLY the ☕ Tip jar pill (all
		     referral sponsors cancelled, Hector 2026-11-19) and lives HERE in the
		     header row, right of the brand and left of the gear — Home's top is
		     one row tall, with no separate strip row below the header. Hiding is
		     still the supporter's choice via Settings → Supporter. -->
		<SponsoredStrip />
		<!-- quick-261224-pou35 (D1-D12): Home's own layout controls, one tap from Home. Opens the ONE
		     editor; the Settings index row is a pointer to that same page, not a copy. -->
		<button class="gear btn-bare" data-pou="home-customize" aria-label={t('home.customize')} title={t('home.customize')} use:tapBounce onclick={() => goto('/settings/home?from=home')}><LayoutGrid size={20} /></button>
		<button class="gear btn-bare" aria-label={t('home.settings')} use:tapBounce onclick={() => goto('/settings')}><Settings size={20} /></button>
	</div>
</header>

<style>
	.topnav { display: flex; align-items: center; justify-content: space-between; padding: 14px 0 10px; }
	/* quick-261119-tiponly: the header's right-side cluster — tip-jar pill + gear, one row. */
	.top-actions { display: flex; align-items: center; gap: 8px; }
	.brand { display: flex; align-items: center; gap: 8px; font-weight: 800; font-size: 1.35rem; }
	.brand-music { color: var(--color-primary); }
	/* quick-261224-pou35: the row holds two 48px buttons now, so on a small phone the wordmark gives up
	   the room: it scales down with the viewport, then (when it cannot fit whole) wraps out of the
	   one-line box and leaves the logo alone. Intrinsic, no new breakpoint; no button leaves the screen. */
	.topnav .brand { flex: 0 1 auto; min-width: 40px; height: 40px; flex-wrap: wrap; overflow: hidden; font-size: clamp(1.15rem, 10.7vw - 20px, 1.35rem); }
	.topnav .brand-name { line-height: 40px; white-space: nowrap; }
	.topnav .top-actions { flex: none; gap: 0; }
	/* openmusic-pilot-fixes #1: the BOX is the 48px floor (a11y node bounds), the visible 38px
	   hover circle is the padding box inside a 5px transparent border. */
	.gear { position: relative; cursor: pointer; width: var(--tap-min); height: var(--tap-min); display: grid; place-items: center; border-radius: 50%; transition: opacity 0.15s ease; }
	/* quick-261102-sfc: Android 48dp touch floor (PRODUCT.md: APK is first-class); hit box only,
	   glyph/circle unchanged — the ::after belongs to the button for hit-testing. 38 + 2×5 = 48. */
	.gear:hover { background: var(--color-surface-2); }
	@media (hover: hover) { .gear:hover { opacity: 0.7; } }
</style>
