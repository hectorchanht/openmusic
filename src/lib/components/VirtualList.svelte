<script lang="ts" generics="T">
	// VirtualList — THE one virtual-rendering list (quick-261214-virt, Hector 2026-12-14:
	// latest APK on his S23 lagged switching pages; "virtual rendering everywhere so the
	// performance is best"). Before this, long lists relied on content-visibility:auto
	// (SongRow/CompactRow) — that skips off-screen layout+paint but every row still
	// MOUNTS: a 500-song Liked list built 500 SongRows (each with marquee observers,
	// lazy-cover observers, badge subscriptions) on page entry and tore them all down
	// on exit. That mount/teardown, not paint, was the page-switch lag.
	//
	// Contract: fixed-height rows only (the app's rows already are — SongRow 96px D-8,
	// CompactRow 48px; NO STRETCH). Only viewport ± overscan rows exist in the DOM;
	// top/bottom spacers preserve exact total scroll height, so scroll restoration,
	// scrollbar geometry and back-navigation land where they did before. Short lists
	// (<= threshold) render in full — windowing a 12-row album tracklist buys nothing
	// and full render keeps drag-reorder / find-in-page / SSR behaviour identical there.
	//
	// Scroller: the window by default (the app scroller, app.css), or an explicit
	// element for inner scrollers (Up Next sheet). Scroll reads are rAF-coalesced;
	// the window only recomputes when the start index actually moves.
	import type { Snippet } from 'svelte';
	import { browser } from '$app/environment';
	import { virtualWindow } from '$lib/virtual/window';

	interface Props {
		items: readonly T[];
		/** Exact px height of one row INCLUDING any inter-row gap the host wants. */
		rowHeight: number;
		key: (item: T, index: number) => string;
		row: Snippet<[T, number]>;
		overscan?: number;
		/** Lists at/below this render fully (default 24). */
		threshold?: number;
		/** Inner scroll container; null/undefined = window scroller. */
		scroller?: HTMLElement | null;
		class?: string;
		/** Inter-row gap px; rowHeight is the pitch (row + gap). */
		gap?: number;
		/** aria role for the list container (host keeps its own semantics). */
		role?: string;
		ariaLabel?: string;
	}

	let {
		items,
		rowHeight,
		key,
		row,
		overscan = 8,
		threshold = 24,
		scroller = null,
		class: klass = '',
		gap = 0,
		role = undefined,
		ariaLabel = undefined
	}: Props = $props();

	let root = $state<HTMLDivElement | undefined>(undefined);
	let scrollTop = $state(0);
	let viewportH = $state(browser ? window.innerHeight : 800);
	let listOffset = $state(0);

	const windowed = $derived(items.length > threshold);
	const win = $derived(
		windowed
			? virtualWindow({
					count: items.length,
					rowHeight,
					scrollTop,
					viewportHeight: viewportH,
					listOffset,
					overscan
				})
			: { start: 0, end: items.length, topPad: 0, bottomPad: 0, total: items.length * rowHeight }
	);
	const slice = $derived(items.slice(win.start, win.end));

	function measure() {
		if (!root) return;
		if (scroller) {
			scrollTop = scroller.scrollTop;
			viewportH = scroller.clientHeight;
			// List top relative to the scroller's content origin.
			listOffset =
				root.getBoundingClientRect().top -
				scroller.getBoundingClientRect().top +
				scroller.scrollTop;
		} else {
			scrollTop = window.scrollY;
			viewportH = window.innerHeight;
			listOffset = root.getBoundingClientRect().top + window.scrollY;
		}
	}

	$effect(() => {
		if (!browser || !root || !windowed) return;
		measure();
		let raf = 0;
		const onScroll = () => {
			if (raf) return;
			raf = requestAnimationFrame(() => {
				raf = 0;
				measure();
			});
		};
		const target: HTMLElement | Window = scroller ?? window;
		target.addEventListener('scroll', onScroll, { passive: true });
		window.addEventListener('resize', onScroll, { passive: true });
		// Content above the list can grow/shrink (headers, banners) — re-measure the
		// offset when the root's own box moves, without polling.
		const ro = new ResizeObserver(onScroll);
		if (root.parentElement) ro.observe(root.parentElement);
		return () => {
			if (raf) cancelAnimationFrame(raf);
			target.removeEventListener('scroll', onScroll);
			window.removeEventListener('resize', onScroll);
			ro.disconnect();
		};
	});
</script>

<div bind:this={root} class="vlist {klass}" style:gap="{gap}px" {role} aria-label={ariaLabel}>
	{#if win.topPad > 0}<div class="vpad" style:height="{Math.max(0, win.topPad - gap)}px" aria-hidden="true"></div>{/if}
	{#each slice as item, i (key(item, win.start + i))}
		{@render row(item, win.start + i)}
	{/each}
	{#if win.bottomPad > 0}<div class="vpad" style:height="{Math.max(0, win.bottomPad - gap)}px" aria-hidden="true"></div>{/if}
</div>

<style>
	.vlist {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.vpad {
		flex: none;
		pointer-events: none;
	}
</style>
