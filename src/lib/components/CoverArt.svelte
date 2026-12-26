<!--
	CoverArt — THE shared cover renderer (singleton; every cover surface routes through here).

	Hector 2026-11-20: covers display the Apple way — the WHOLE artwork at its natural
	aspect ratio, never centre-cropped (object-fit: cover was cutting faces off the wide
	16:9 video-source thumbnails). The fitted image (object-fit: contain) is centred over
	an ambient backdrop: the SAME artwork, cover-fitted, blurred + dimmed, filling the
	host box (the Apple Music / iOS player treatment). Square art (most album covers)
	fills the box exactly, so nothing visibly changes for it.

	Contract:
	- The component fills its host: position:absolute; inset:0. The HOST owns the box
	  (size, border-radius, position:relative, overflow:hidden) — layout never shifts.
	- `fallback` is a CSS background (the per-song gradient placeholder) painted as the
	  base layer: a missing cover shows it, and a DEAD url reveals it too — an <img>
	  error drops both layers (DEAD ≠ MISSING, the quick-260920-nyq rule the CSS
	  background path used to get from its layered gradient).
	- The host `onerror` hook fires at most once per src (dead-URL marking etc.); the
	  component hides the art itself, so hosts no longer hide elements by hand.
	- Both layers load the same URL (one fetch; the second is a cache hit) and keep the
	  host's loading posture (lazy by default — CSS backgrounds were the eager path this
	  app already moved away from, psi-home-163mb-payload-lcp).
-->
<script lang="ts">
	import type { HTMLImgAttributes } from 'svelte/elements';
	// quick-261122-npfix: a load that never settles (kuwo's CDN hangs ~1 request in 8) is a
	// failure too — it reaches `fail` exactly like an <img> error, so the fallback shows and the
	// host's onerror (dead-marking / heal) runs. See actions/coverStall.ts for the root cause.
	import { coverStall } from '$lib/actions/coverStall';
	// quick-261130-heal: the app-wide heal + TTL retry live in the shared cover layer, not in a
	// surface. A host that knows which SONG this tile shows passes it as `heal`; a dead/stalled url
	// is then reported to the ONE verified heal pass, and a gradient tile is watched for a retry
	// after the negative-miss TTL. Both mirror to every surface through the shared cache.
	import { reportCoverFailure, watchCoverMiss, type CoverIdentity } from '$lib/services/cover-heal';
	// conv-670: the heal runs before the first paint. While a better cover is being looked for, the
	// tile holds its gradient, so the first cover painted is already the healed one.
	import { firstPaintCover, healBeforePaint } from '$lib/services/cover-first-paint';

	interface Props {
		src?: string | null;
		/** CSS background for the base layer (gradient placeholder). */
		fallback?: string;
		alt?: string;
		loading?: HTMLImgAttributes['loading'];
		referrerpolicy?: HTMLImgAttributes['referrerpolicy'];
		onerror?: (e: Event) => void;
		/** The song this tile shows — opts the tile into the shared heal + retry (cover-heal.ts). */
		heal?: CoverIdentity | null;
		/** The song, for a host that repairs a DEAD cover itself (the current song: player.healCover).
		 *  Holds the first paint like `heal` does, but reports no failure. */
		song?: CoverIdentity | null;
	}

	let {
		src = null,
		fallback = undefined,
		alt = '',
		loading = 'lazy',
		referrerpolicy = undefined,
		onerror = undefined,
		heal = null,
		song = null
	}: Props = $props();

	// Primitive identity parts, so a host re-creating the identity object each render does not
	// churn the watch below.
	const hUid = $derived(heal?.uid ?? '');
	const hArtist = $derived(heal?.artist ?? '');
	const hTitle = $derived(heal?.title ?? '');
	const hasHeal = $derived(!!heal && !!(hArtist || hTitle));

	const gate = $derived(heal ?? song);
	const paint = $derived(gate ? firstPaintCover(gate, src) : { url: src, hold: false });
	const shown = $derived(paint.url);

	// Held → start the search once the tile is near the screen (at once for an eager tile).
	let box: HTMLElement;
	$effect(() => {
		if (!paint.hold || !gate) return;
		const id = { uid: gate.uid, artist: gate.artist, title: gate.title };
		const own = src;
		if (loading === 'eager' || typeof IntersectionObserver === 'undefined') {
			void healBeforePaint(id, own);
			return;
		}
		const io = new IntersectionObserver(
			(entries) => {
				if (!entries.some((e) => e.isIntersecting)) return;
				io.disconnect();
				void healBeforePaint(id, own);
			},
			{ rootMargin: '200px 0px' }
		);
		io.observe(box);
		return () => io.disconnect();
	});

	// The src whose load failed; both layers unrender so the fallback shows. Keyed by
	// src value, so a NEW src on the same instance starts un-failed (row reuse).
	let failedFor = $state<string | null>(null);

	function fail(e: Event) {
		if (!shown || failedFor === shown) return;
		failedFor = shown;
		if (hasHeal) reportCoverFailure({ uid: hUid, artist: hArtist, title: hTitle }, shown);
		onerror?.(e);
	}

	// Showing the gradient for a known song (no cover yet, or its cover died) → watch for a retry
	// once the shared negative-miss memo lapses. Unwatched on unmount / when real art arrives.
	$effect(() => {
		if (!hasHeal) return;
		if (paint.hold || (shown && failedFor !== shown)) return;
		return watchCoverMiss({ uid: hUid, artist: hArtist, title: hTitle });
	});
</script>

<span class="coverart" bind:this={box} style:background={fallback}>
	{#if shown && failedFor !== shown}
		<img
			class="ca-ambient"
			src={shown}
			alt=""
			aria-hidden="true"
			{loading}
			decoding="async"
			{referrerpolicy}
			onerror={fail}
		/>
		<img class="ca-fit" src={shown} {alt} {loading} decoding="async" {referrerpolicy} onerror={fail} use:coverStall={{ src: shown, onstall: () => fail(new Event('error')) }} />
	{/if}
</span>

<style>
	.coverart {
		position: absolute;
		inset: 0;
		display: block;
		overflow: hidden;
		border-radius: inherit;
		background-size: cover;
		background-position: center;
	}
	/* Ambient backdrop: the same art, enlarged past the box edges so the blur never
	   bleeds transparency, dimmed so the fitted art stays the subject. */
	.ca-ambient {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		transform: scale(1.35);
		filter: blur(14px) brightness(0.55) saturate(1.3);
		pointer-events: none;
	}
	/* The artwork itself: whole, at natural aspect — never cropped. */
	.ca-fit {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: contain;
		pointer-events: none;
	}
</style>
