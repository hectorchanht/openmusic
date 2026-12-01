// Test-only D1Database stand-in over a REAL in-memory SQLite (node:sqlite) — the metric-counter
// harness, widened to first()/all() so the boost ledger's verbatim SQL runs unmodified.
// Imported only by *.test.ts files (never by app code).
import { DatabaseSync } from 'node:sqlite';

export function sqliteD1(ddl: readonly string[] = []) {
	const sqlite = new DatabaseSync(':memory:');
	for (const s of ddl) sqlite.exec(s);
	const db = {
		prepare(sql: string) {
			let params: unknown[] = [];
			const stmt = {
				bind(...p: unknown[]) {
					params = p;
					return stmt;
				},
				async run() {
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					const r = sqlite.prepare(sql).run(...(params as any[]));
					return { success: true, meta: { changes: Number(r.changes) } };
				},
				async first<T>() {
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					return (sqlite.prepare(sql).get(...(params as any[])) ?? null) as T | null;
				},
				async all<T>() {
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					return { results: sqlite.prepare(sql).all(...(params as any[])) as T[], success: true };
				}
			};
			return stmt;
		}
	};
	return { db: db as unknown as D1Database, sqlite };
}
