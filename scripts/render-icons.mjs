// Rebuild static/icons/*.png from the two SVG sources: `pnpm icons`. Needs local Google Chrome.
import { readFileSync, writeFileSync } from 'node:fs';
import { launchChrome, sleep } from './headless-chrome.mjs';

const ICONS = [
	['static/favicon.svg', 'icon'],
	['static/icon-maskable.svg', 'icon-maskable']
];

const chrome = launchChrome('render-icons');
const out = { verdict: 'FAIL', files: [] };
try {
	await chrome.connectFirstPage();
	for (const [svg, name] of ICONS) {
		const src = `data:image/svg+xml;base64,${readFileSync(svg).toString('base64')}`;
		for (const size of [192, 512]) {
			await chrome.send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
			await chrome.ev(`(async () => {
				document.body.style.margin = 0;
				document.body.innerHTML = '<img style="display:block;width:100vw;height:100vh">';
				const img = document.querySelector('img');
				img.src = ${JSON.stringify(src)};
				await img.decode();
			})()`);
			await sleep(100);
			const shot = await chrome.send('Page.captureScreenshot', { format: 'png' });
			const file = `static/icons/${name}-${size}.png`;
			writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
			out.files.push(file);
		}
	}
	out.verdict = 'PASS';
} catch (e) {
	out.error = String(e);
}
await chrome.finish(out);
