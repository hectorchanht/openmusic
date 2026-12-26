/** An in-memory `localStorage` for tests: stub `storage`, read or seed `mem` directly. */
export function memStorage(): { mem: Map<string, string>; storage: Storage } {
	const mem = new Map<string, string>();
	const storage = {
		get length() { return mem.size; },
		clear: () => mem.clear(),
		getItem: (k: string) => mem.get(k) ?? null,
		key: (i: number) => [...mem.keys()][i] ?? null,
		removeItem: (k: string) => void mem.delete(k),
		setItem: (k: string, v: string) => void mem.set(k, String(v))
	} satisfies Storage;
	return { mem, storage };
}
