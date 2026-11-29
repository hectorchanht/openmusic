<script lang="ts">
	// AxScope — the ONE Astryx scope wrapper for OpenMusic (fleet step 7).
	//
	// Renders the `data-astryx-theme="dawn"` scope element the Dawn Astryx theme
	// CSS (@dawn-studio/astryx-svelte/themes/dawn.css, imported once in the root
	// layout) hangs its ~199 semantic tokens on. The `.om-ax` rules in app.css
	// map OpenMusic's OWN tokens into the Astryx token slots inside the scope —
	// the member's runtime accent (--color-primary, set by settings.applyTheme)
	// becomes --color-accent, app surfaces/text/border/font map likewise — so
	// Astryx controls render in the app's current theme + accent, never in a
	// foreign palette. Scopes wrap CONTROL subtrees only (forms, action rows):
	// the theme's reset layer restyles typography inside a scope, so a whole
	// page must never be scoped (HuntSteals pilot lesson, fleet plan step 1).
	import type { Snippet } from 'svelte';

	let {
		class: className = '',
		children
	}: {
		class?: string;
		children?: Snippet;
	} = $props();
</script>

<div data-astryx-theme="dawn" class="om-ax {className}">
	{@render children?.()}
</div>

<style>
	.om-ax {
		min-width: 0;
	}
</style>
