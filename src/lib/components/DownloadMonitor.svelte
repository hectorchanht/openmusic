<script lang="ts">
	// DownloadMonitor — the Download Conductor's always-there face (openmusic-download-centre step 2,
	// placement per Hector's 2026-11-20 brief): it docks with the Nowbar chrome, the app's one
	// persistent surface.
	//   - Idle: not mounted at all (the layout gates on downloads.visible) — zero chrome cost.
	//   - Active: a slim hairline (aggregate progress, striped + drifting so it can never be read as
	//     the Nowbar's own playback bar) sitting ON the Nowbar's top edge, plus a count chip at the
	//     edge's end. Tap → the download centre sheet.
	//   - Failures still listed: the chip turns to the danger hue with an alert glyph and stays until
	//     the user clears them in the centre — a failure is never silent, and never page-level.
	//   - Expanded NowPlaying covers the Nowbar: the hairline alone rides the top edge of the
	//     viewport (2 px, non-interactive, covers nothing); the chip returns on collapse.
	// Reads ONLY the conductor store. Never navigates.
	import { Download, CircleAlert } from '@lucide/svelte';
	import { downloads } from '$lib/stores/downloads.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { t } from '$lib/i18n';

	let { placement }: { placement: 'nowbar' | 'tabbar' | 'top' } = $props();

	const failedOnly = $derived(downloads.activeCount === 0 && downloads.failedCount > 0);
	const label = $derived(
		failedOnly
			? t('downloads.chipFailed', { n: downloads.failedCount })
			: t('downloads.chip', { n: downloads.activeCount })
	);
	const frac = $derived(downloads.aggregate);
</script>

<div class="dlm {placement}" class:failed={failedOnly} role="status" aria-live="polite">
	{#if !failedOnly}
		<span class="hair" class:indet={frac === null} style:--f={frac ?? 0} aria-hidden="true"><i></i></span>
	{/if}
	{#if placement !== 'top'}
		<button
			class="chip"
			aria-label={`${label} · ${t('downloads.open')}`}
			title={label}
			onclick={() => (downloads.centreOpen = true)}
			use:tapBounce
		>
			{#if failedOnly}
				<CircleAlert size={13} />
				<span class="n">{downloads.failedCount}</span>
			{:else}
				<span class="arrow"><Download size={13} /></span>
				<span class="n">{downloads.activeCount}</span>
				{#if downloads.failedCount > 0}<span class="bad" aria-hidden="true"></span>{/if}
			{/if}
		</button>
	{/if}
</div>

<style>
	.dlm {
		position: fixed;
		left: 0;
		right: 0;
		height: 0;
		z-index: 22; /* above the Nowbar (20) and the tab bar (21), below every sheet (80+) */
		pointer-events: none;
	}
	.dlm.nowbar {
		bottom: calc(var(--tabbar-h) + var(--nowbar-h));
	}
	.dlm.tabbar {
		bottom: var(--tabbar-h);
	}
	.dlm.top {
		top: env(safe-area-inset-top, 0px);
		z-index: 55; /* over the expanded NowPlaying (50) */
	}

	/* The hairline: 2 px, sits exactly on the edge. Striped so it reads as "transfer", never as the
	   solid playback bar the Nowbar draws on the same edge. */
	.hair {
		position: absolute;
		left: 0;
		right: 0;
		top: -1px;
		height: 2px;
		overflow: hidden;
		background: color-mix(in srgb, var(--color-primary) 18%, transparent);
	}
	.hair > i {
		display: block;
		height: 100%;
		width: calc(var(--f) * 100%);
		background: repeating-linear-gradient(
			90deg,
			var(--color-primary) 0 10px,
			color-mix(in srgb, var(--color-primary) 55%, transparent) 10px 14px
		);
		background-size: 28px 100%;
		transition: width 0.4s cubic-bezier(0.22, 1, 0.36, 1);
		animation: drift 0.9s linear infinite;
	}
	.hair.indet > i {
		width: 32%;
		animation:
			drift 0.9s linear infinite,
			sweep 1.6s cubic-bezier(0.65, 0, 0.35, 1) infinite;
	}
	@keyframes drift {
		to {
			background-position: 28px 0;
		}
	}
	@keyframes sweep {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(320%);
		}
	}

	.chip {
		pointer-events: auto;
		position: absolute;
		/* Centred on the edge: the Nowbar's ends carry the cover and the transport, and the tab bar's
		   end carries the docked voice button — the middle of the edge is the one free spot. */
		left: 0;
		right: 0;
		margin-inline: auto;
		width: fit-content;
		top: -11px;
		height: 22px;
		min-width: 44px;
		padding: 0 9px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		border-radius: var(--radius-full);
		border: 1px solid color-mix(in srgb, var(--color-primary) 55%, var(--color-border));
		background: var(--color-surface-2);
		color: var(--color-primary);
		font-size: 0.75rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
		cursor: pointer;
	}
	/* A 44 px hit target around the 22 px visual (touch). */
	.chip::before {
		content: '';
		position: absolute;
		inset: -11px -4px;
	}
	.chip:focus-visible {
		outline: 2px solid var(--color-focus);
		outline-offset: 2px;
	}
	.n {
		color: var(--color-text);
	}
	.arrow {
		display: inline-flex;
		animation: nudge 1.4s cubic-bezier(0.22, 1, 0.36, 1) infinite;
	}
	@keyframes nudge {
		0%,
		60%,
		100% {
			transform: translateY(0);
		}
		30% {
			transform: translateY(2px);
		}
	}
	.bad {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-danger-text);
	}
	.dlm.failed .chip {
		color: var(--color-danger-text);
		border-color: color-mix(in srgb, var(--color-danger-text) 60%, var(--color-border));
		border-style: dashed;
	}
	.dlm.failed .n {
		color: var(--color-danger-text);
	}

	/* Reduce motion keeps the bar and the counts, drops the drift / sweep / nudge (the bar still
	   shows real progress; indeterminate becomes a static partial bar). */
	@media (prefers-reduced-motion: reduce) {
		.hair > i,
		.hair.indet > i,
		.arrow {
			animation: none;
		}
	}
	:global(:root[data-reduce-motion]) .hair > i,
	:global(:root[data-reduce-motion]) .arrow {
		animation: none;
	}
</style>
