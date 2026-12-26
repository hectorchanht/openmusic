// The one headless Chrome the live checks drive (*-live-check.mjs, cover-first-paint-check.mjs): a throwaway
// profile, a DevTools connection, and the shared ending (print the JSON, clean up, exit 0 = PASS / 1 = FAIL).
// Needs local Google Chrome (or CHROME=<path>).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `onEvent` gets every DevTools message that is not the answer to a `send`. */
export function launchChrome(name, { flags = [], onEvent } = {}) {
	const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	const port = 9300 + Math.floor(Math.random() * 500);
	const prof = mkdtempSync(join(tmpdir(), `${name}-`));
	const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--window-size=390,844', ...flags, 'about:blank'], { stdio: 'ignore' });
	const waits = new Map();
	let ws, id = 0;

	const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
	/** Evaluate in the page; an exception in the page throws here. */
	const ev = async (expression) => {
		const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result;
		if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'page error');
		return r?.result?.value;
	};
	/** Chrome's own HTTP endpoint, e.g. `/json` lists the targets. */
	const http = async (path, method = 'GET') => (await fetch(`http://127.0.0.1:${port}${path}`, { method })).json();
	const connect = async (target) => {
		const s = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((r, j) => { s.onopen = r; s.onerror = j; });
		s.onmessage = (m) => {
			const msg = JSON.parse(m.data);
			if (msg.id) { waits.get(msg.id)?.(msg); waits.delete(msg.id); }
			else onEvent?.(msg);
		};
		ws = s;
	};
	/** Connect to the first tab, waiting up to 10 s for Chrome to start. */
	const connectFirstPage = async () => {
		for (let i = 0; ; i++) {
			try { return await connect((await http('/json')).find((t) => t.type === 'page')); }
			catch (e) { if (i > 50) throw e; await sleep(200); }
		}
	};
	const disconnect = () => { try { ws?.close(); } catch {} };
	const finish = async (out) => {
		console.log(JSON.stringify(out, null, 1));
		process.exitCode = out.verdict === 'PASS' ? 0 : 1;
		disconnect();
		proc.kill();
		await sleep(500);
		rmSync(prof, { recursive: true, force: true, maxRetries: 5 });
	};
	return { send, ev, http, connect, connectFirstPage, disconnect, finish };
}
