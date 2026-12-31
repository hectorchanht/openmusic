import type { HandleClientError } from '@sveltejs/kit';
import { navigating } from '$app/state';

/** A page whose JS chunk is missing (a deploy is still spreading) reloads once instead of showing
 *  SvelteKit's bare "500 Internal Error". The rule lives inline in app.html, because the first chunks can
 *  be the missing ones. SvelteKit only covers an OLD page after a deploy (it compares versions). */
export const handleError: HandleClientError = ({ error, event }) => {
	// Hovering a link preloads its page: that failure must not reload the page being read.
	const wanted = navigating.to !== null || document.getElementById('om-splash') !== null;
	// Never settles once a reload is on its way, so the error page does not flash first.
	if (wanted && window.omReloadOnce?.(error, event.url.href)) return new Promise<never>(() => {});
	console.error(error); // what SvelteKit does when there is no hook
};
