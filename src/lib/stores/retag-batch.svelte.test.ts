// RETAG-RESUME-GATE — a batch tagging run can be stopped and resumed without redoing or losing a
// file (conv-663), and a fully tagged song is never touched (conv-665).
//
// Everything that decides those two rules is REAL here: the queue store, `retagOne`, the wasm tag
// codec, and audio files on disk. Only the edges are stand-ins: blob-store reads/writes a temp
// folder (so mtime and bytes are the filesystem's own), artwork is a counter, consent says yes.
// "Kill" = a fresh module graph over the same localStorage and folder, while the old run is frozen
// at an await for ever — what a killed tab or a swiped-away app leaves behind.
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RetagEntry } from '$lib/services/retag';
import { warmModuleGraph } from '$lib/testing/warm-imports';

vi.mock('$app/environment', () => ({ browser: true }));

type Point = 'before-write' | 'after-write';
const io = vi.hoisted(() => ({
	dir: '',
	reads: [] as string[],
	writes: [] as string[],
	artFetches: 0,
	artUrl: null as string | null,
	/** Freeze the named file at this point until released (or for ever, for a kill). */
	hold: null as { uid: string; at: string; reached: () => void; gate: Promise<void> } | null
}));

const holdAt = vi.hoisted(() => async (uid: string, at: string) => {
	if (io.hold?.uid === uid && io.hold.at === at) {
		io.hold.reached();
		await io.hold.gate;
	}
});

vi.mock('$lib/services/blob-store', async () => {
	const fs = await import('node:fs');
	const path = await import('node:path');
	return {
		blobStore: {
			get: async (uid: string) => {
				io.reads.push(uid);
				const f = path.join(io.dir, uid);
				return fs.existsSync(f) ? new Blob([new Uint8Array(fs.readFileSync(f))]) : null;
			},
			put: async (uid: string, blob: Blob) => {
				await holdAt(uid, 'before-write');
				fs.writeFileSync(path.join(io.dir, uid), new Uint8Array(await blob.arrayBuffer()));
				io.writes.push(uid);
				await holdAt(uid, 'after-write');
				return true;
			}
		},
		getStoredName: () => null,
		setStoredName: () => {},
		overwriteDeviceFile: async () => 'unsupported',
		contentFingerprint: async () => null
	};
});
vi.mock('$lib/services/media-artwork', () => ({
	resolveArtworkDataUrl: async () => {
		io.artFetches++;
		return io.artUrl;
	}
}));
vi.mock('$lib/services/media-store', () => ({ requestDeviceWriteConsent: async () => true }));
vi.mock('$lib/services/local-tags', () => ({ forgetLocalEnrichment: () => {} }));

const disk = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => disk.get(k) ?? null,
	setItem: (k: string, v: string) => void disk.set(k, v),
	removeItem: (k: string) => void disk.delete(k)
});

// The queue's module graph and the wasm tag codec load lazily. Cold, that was ~2 s of the first
// test's 5 s budget, and past it on a loaded host. The timed-out run then kept writing into the
// tests after it. Reading one file here loads the codec as well.
warmModuleGraph(
	() => import('./retag-queue.svelte'),
	async () => {
		const { readAudioTags } = await import('$lib/services/audio-tags');
		await readAudioTags(new Uint8Array(readFileSync(new URL('../services/__fixtures__/tiny.mp3', import.meta.url))));
	}
);

const EXT = ['mp3', 'm4a', 'flac'] as const;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const uidOf = (n: number) => `kuwo-${n}`;
const file = (uid: string) => join(io.dir, uid);
const entry = (n: number, over: Partial<RetagEntry> = {}): RetagEntry => ({
	uid: uidOf(n), title: `歌 ${n}`, artist: 'AC/DC', album: `Album ${n}`, cover: null, lyrics: `[00:01.00]line ${n}`, ...over
});
/** `n` untagged songs on disk, containers in rotation. */
function songs(n: number): RetagEntry[] {
	return Array.from({ length: n }, (_, i) => {
		const src = new URL(`../services/__fixtures__/tiny.${EXT[i % 3]}`, import.meta.url);
		writeFileSync(file(uidOf(i + 1)), readFileSync(src));
		return entry(i + 1);
	});
}
/** A new app start: fresh modules, same storage and files. */
async function boot() {
	vi.resetModules();
	return (await import('./retag-queue.svelte')).retagQueue;
}
type Queue = Awaited<ReturnType<typeof boot>>;
const finished = (q: Queue) => vi.waitFor(() => expect(q.lastReport).not.toBeNull(), { timeout: 10_000 });
function hold(uid: string, at: Point) {
	let release!: () => void;
	let reached!: () => void;
	const arrived = new Promise<void>((r) => (reached = r));
	io.hold = { uid, at, reached, gate: new Promise<void>((r) => (release = r)) };
	return { arrived, release };
}
async function titleOnDisk(uid: string) {
	const { readAudioTags } = await import('$lib/services/audio-tags');
	return (await readAudioTags(new Uint8Array(readFileSync(file(uid)))))?.title;
}
async function expectAllTagged(entries: RetagEntry[]) {
	for (const e of entries) expect(await titleOnDisk(e.uid)).toBe(e.title);
}

beforeEach(() => {
	io.dir = mkdtempSync(join(tmpdir(), 'retag-batch-'));
	Object.assign(io, { reads: [], writes: [], artFetches: 0, artUrl: null, hold: null });
	disk.clear();
});
afterEach(() => {
	if (existsSync(io.dir)) rmSync(io.dir, { recursive: true });
});

describe('RETAG-RESUME-GATE: stop and resume (conv-663)', () => {
	for (const at of ['before-write', 'after-write'] as const) {
		it(`killed ${at} of file 3 of 6: resume writes every file exactly once and keeps the counts`, async () => {
			const list = songs(6);
			const first = await boot();
			const h = hold(uidOf(3), at);
			first.enqueue(list);
			await h.arrived; // the process dies here: this run never moves again
			io.hold = null;

			const second = await boot();
			second.resume();
			expect([second.done, second.total]).toEqual([2, 6]); // carries on from 2/6, not 0/4
			await finished(second);

			expect(io.writes).toEqual(list.map((e) => e.uid)); // none twice, none skipped
			await expectAllTagged(list);
			expect(second.done).toBe(6);
			const r = second.lastReport!;
			expect(r.total).toBe(6);
			expect(r.tagged + (r.skipped['already-tagged'] ?? 0)).toBe(6);
		});
	}

	it('stopped while a file is being written: that file counts, and resume does not process it again', async () => {
		const list = songs(5);
		const q = await boot();
		const h = hold(uidOf(2), 'before-write');
		q.enqueue(list);
		await h.arrived;
		q.pause();
		h.release();
		await vi.waitFor(() => expect(q.done).toBe(2));
		expect(q.phase).toBe('paused');
		expect(io.writes).toEqual([uidOf(1), uidOf(2)]); // stopped: nothing after the file in hand

		q.resume();
		await finished(q);
		expect(io.reads).toEqual(list.map((e) => e.uid)); // each file opened once in the whole run
		expect(io.writes).toEqual(list.map((e) => e.uid));
		expect(q.lastReport).toEqual({ total: 5, tagged: 5, skipped: {} });
	});

	it('stop then resume before the file in hand is done: still once each, and stop works again', async () => {
		const list = songs(4);
		const q = await boot();
		const h = hold(uidOf(2), 'before-write');
		q.enqueue(list);
		await h.arrived;
		q.pause();
		q.resume();
		expect(q.phase).toBe('running');
		q.pause();
		expect(q.phase).toBe('paused');
		q.resume();
		h.release();
		await finished(q);
		expect(io.reads).toEqual(list.map((e) => e.uid));
		expect(q.lastReport).toEqual({ total: 4, tagged: 4, skipped: {} });
	});

	it('stopped on the last file: the run is complete, nothing is left hanging', async () => {
		const list = songs(2);
		const q = await boot();
		const h = hold(uidOf(2), 'before-write');
		q.enqueue(list);
		await h.arrived;
		q.pause();
		h.release();
		await finished(q);
		expect(q.phase).toBe('idle');
		expect(q.lastReport).toEqual({ total: 2, tagged: 2, skipped: {} });
	});

	it('a stopped run stays stopped over an app restart, then resumes with its counts', async () => {
		const list = songs(4);
		const first = await boot();
		const h = hold(uidOf(2), 'before-write');
		first.enqueue(list);
		await h.arrived;
		first.pause();
		h.release();
		await vi.waitFor(() => expect(first.done).toBe(2));

		const second = await boot();
		second.resume(); // the boot hook
		expect([second.phase, second.done, second.total]).toEqual(['paused', 2, 4]);
		second.resume(); // the user's tap
		await finished(second);
		expect(io.writes).toEqual(list.map((e) => e.uid));
		expect(second.lastReport).toEqual({ total: 4, tagged: 4, skipped: {} });
	});

	it('a new batch over a stopped one is a running batch: a kill then resumes it by itself', async () => {
		const list = songs(3);
		const first = await boot();
		let h = hold(uidOf(1), 'before-write');
		first.enqueue(list);
		await h.arrived;
		first.pause();
		h.release();
		await vi.waitFor(() => expect(first.done).toBe(1));
		h = hold(uidOf(2), 'before-write');
		first.enqueue(list.slice(1));
		await h.arrived; // killed here, on the new batch's first file
		io.hold = null;

		const second = await boot();
		second.resume();
		await finished(second);
		await expectAllTagged(list);
	});

	it('a new batch started while a file is in hand is never credited with the old file', async () => {
		const [a, b, c] = songs(3);
		const q = await boot();
		const h = hold(a.uid, 'before-write');
		q.enqueue([a]);
		await h.arrived;
		q.enqueue([b, c]);
		const next = hold(b.uid, 'before-write');
		h.release();
		await next.arrived;
		expect([q.phase, q.done, q.total, q.lastReport]).toEqual(['running', 0, 2, null]);
		next.release();
		await finished(q);
		expect(q.lastReport).toEqual({ total: 2, tagged: 2, skipped: {} });
		await expectAllTagged([b, c]);
	});
});

describe('RETAG-RESUME-GATE: a fully tagged song is not touched (conv-665)', () => {
	const OLD = new Date('2020-01-02T03:04:05Z');

	it('second run over a finished batch: same bytes, same mtime, no write, no art fetch', async () => {
		io.artUrl = PNG;
		const list = songs(3).map((e) => ({ ...e, cover: 'https://cover/x.png', lyrics: '[00:01.00][00:03.00]雨\r\n[00:04.00]b\n' }));
		const q = await boot();
		q.enqueue(list);
		await finished(q);
		expect(q.lastReport).toEqual({ total: 3, tagged: 3, skipped: {} });
		for (const e of list) utimesSync(file(e.uid), OLD, OLD);
		const before = list.map((e) => readFileSync(file(e.uid)));
		io.writes = [];
		io.artFetches = 0;

		// One untagged song joins the batch, so the skip is proven inside a run that does write.
		writeFileSync(file(uidOf(9)), readFileSync(new URL('../services/__fixtures__/tiny.mp3', import.meta.url)));
		q.enqueue([list[0], entry(9), list[1], list[2]]);
		await finished(q);

		expect(q.lastReport).toEqual({ total: 4, tagged: 1, skipped: { 'already-tagged': 3 } });
		expect(io.writes).toEqual([uidOf(9)]);
		expect(io.artFetches).toBe(1); // the untagged song only
		list.forEach((e, i) => {
			expect(statSync(file(e.uid)).mtimeMs).toBe(OLD.getTime());
			expect(readFileSync(file(e.uid)).equals(before[i])).toBe(true);
		});
	});

	it('a cover that cannot be fetched is no reason to rewrite a file whose tags all match', async () => {
		const list = songs(3).map((e) => ({ ...e, cover: 'https://cover/gone.png' }));
		const q = await boot();
		q.enqueue(list);
		await finished(q);
		io.writes = [];
		q.enqueue(list);
		await finished(q);
		expect(io.writes).toEqual([]);
		expect(q.lastReport).toEqual({ total: 3, tagged: 0, skipped: { 'already-tagged': 3 } });

		io.artUrl = PNG; // the cover comes back → now there is something to write
		q.enqueue(list);
		await finished(q);
		expect(q.lastReport).toEqual({ total: 3, tagged: 3, skipped: {} });
	});
});
