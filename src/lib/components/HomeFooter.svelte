<script lang="ts">
	// HomeFooter — Home's closing links (design-lint T2: page chrome lives in a component).
	import { t } from '$lib/i18n';
</script>

<footer class="home-footer">
	<a href="/free" data-testid="footer-free-link">{t('free.footerLink')}</a>
	<a href="/academy" data-testid="footer-academy-link">{t('academy.title')}</a>
</footer>

<style>
	.home-footer { text-align: center; margin: 28px 0 8px; font-size: 0.8125rem; }
	.home-footer a { color: var(--color-text-muted); text-decoration: none; font-weight: 600; display: inline-block; padding: 12px 8px; }
	.home-footer a:hover { color: var(--color-text); }
</style>
