<script lang="ts">
	// BoostButton — the fan boost (推) at the point of use (openmusic-boost-chart v1, locked §6:
	// "lives where the song is, shows the live count and its own state honestly"). One pill:
	// ChevronsUp + the live window count. Pressed state = this account/device already boosted (a
	// boost is a durable singular act — a second tap only says so). Signed-out tap → the sign-in
	// toast with a one-tap action; never a silent no-op.
	// NO STRETCH: fixed-height inline pill, nowrap, tabular count; it never grows its row.
	import { goto } from '$app/navigation';
	import { ChevronsUp } from '@lucide/svelte';
	import { boosts } from '$lib/stores/boost.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { t } from '$lib/i18n';
	import { OUTCOME_KEY } from '$lib/services/boost-client';
	import { tapBounce } from '$lib/actions/tapBounce';
	import BusyIcon from './BusyIcon.svelte';

	let { artist, title, compact = false }: { artist: string; title: string; compact?: boolean } = $props();

	const key = $derived(boosts.keyOf(artist, title));
	const snap = $derived(boosts.states.get(key) ?? null);
	const mine = $derived(snap?.mine ?? false);
	const busy = $derived(boosts.pending.has(key));
	let pulse = $state(false);

	$effect(() => {
		if (artist && title) void boosts.load(artist, title);
	});

	async function onTap(e: MouseEvent) {
		e.stopPropagation();
		if (busy) return;
		if (mine) {
			toast.show(t('boost.already'), { action: { label: t('boost.title'), run: () => goto('/charts/boost') } });
			return;
		}
		const outcome = await boosts.boost(artist, title);
		if (outcome === 'boosted') {
			pulse = true;
			setTimeout(() => (pulse = false), 700);
			toast.show(t(OUTCOME_KEY.boosted), { action: { label: t('boost.title'), run: () => goto('/charts/boost') } });
		} else if (outcome === 'signin') {
			toast.show(t(OUTCOME_KEY.signin), { action: { label: t('account.signInTitle'), run: () => goto('/settings/account') } });
		} else {
			toast.show(t(OUTCOME_KEY[outcome]));
		}
	}
</script>

<button
	type="button"
	class="boost"
	class:on={mine}
	class:compact
	class:pulse
	aria-pressed={mine}
	aria-busy={busy || undefined}
	disabled={busy}
	aria-label={mine ? t('boost.boosted') : t('boost.boost')}
	title={mine ? t('boost.boosted') : t('boost.boost')}
	onclick={onTap}
	use:tapBounce
>
	<!-- design-lint T28 (conv-558): while the boost request is out the pill is disabled and its
	     chevron swaps for the in-place spinner (same size; the live count stays). -->
	<BusyIcon icon={ChevronsUp} {busy} size={compact ? 16 : 18} strokeWidth={2.4} />
	<span class="n">{snap ? snap.boosts : '–'}</span>
</button>

<style>
	.boost {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 2px;
		height: 32px;
		min-width: 44px;
		padding: 0 10px 0 6px;
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, var(--color-text) 22%, transparent);
		background: transparent;
		color: var(--color-text);
		font: inherit;
		font-size: 0.8125rem;
		font-weight: 600;
		white-space: nowrap;
		cursor: pointer;
		transition: background 0.2s, color 0.2s, border-color 0.2s;
	}
	.boost.compact { height: 28px; min-width: 40px; padding: 0 8px 0 4px; font-size: 0.75rem; }
	.boost.on {
		background: var(--color-primary);
		border-color: var(--color-primary);
		color: var(--color-on-primary);
	}
	.n { font-variant-numeric: tabular-nums; min-width: 1ch; text-align: end; }
	/* T28: busy keeps full colour — the spinner, not a fade, says "working". */
	.boost[aria-busy='true'] { cursor: progress; }
	.boost.pulse :global(svg) { animation: push 0.7s cubic-bezier(.22, 1, .36, 1); }
	@keyframes push {
		0% { transform: translateY(0); }
		35% { transform: translateY(-6px); }
		100% { transform: translateY(0); }
	}
	@media (prefers-reduced-motion: reduce) {
		.boost.pulse :global(svg) { animation: none; }
	}
</style>
