// retag-gate — conv-523 (Dawn-App-Playbook §F "Retag only with real metadata", Hector 2026-10-06:
// "only tag songs that we have meta info of").
//
// THE RULE. A file is retagged ONLY when a metadata SOURCE RECORD exists for it. A row with no
// source is SKIPPED and COUNTED — never guessed, never filled from what little the file name says.
//
// WHAT COUNTS AS A SOURCE RECORD (one owner per fact — the record the entry was built from):
//  - 'catalog'      an app download (non-`device:` uid): the catalog row it was downloaded from
//                   carries a real title AND artist.
//  - 'device-tags'  an imported `device:` file: device-track.rowToTrack gave it a title AND an
//                   artist from its embedded tags or a parsed `Artist - Title` file name, and the
//                   title is not a non-song stem (PTT-/Recording/…, non-song.ts). An imported file
//                   whose only "title" is the bare file stem has NO artist (rowToTrack's last-resort
//                   branch) — that is a guess, so it has no source.
//  - null           anything else: blank title, blank artist, non-song stem.
//
// WHERE IT RUNS. The background retag queue (stores/retag-queue) gates EVERY pump start — the
// Settings sweep, boot-resume of a persisted queue, a manual resume — so a no-source row can never
// reach `retagOne` through the pipeline, whatever built the list. The single-song editor Save is NOT
// gated here: the user typing the fields IS the source record.
//
// PURE: no store, no i18n, no I/O — node-testable, and the queue's report counts what it dropped.
import { isDeviceUid } from '$lib/services/device-track';
import { isNonSongFile } from '$lib/services/non-song';

export type MetadataSource = 'catalog' | 'device-tags';

export interface GateableEntry {
	uid: string;
	title?: string | null;
	artist?: string | null;
}

const filled = (s: string | null | undefined): boolean => typeof s === 'string' && s.trim().length > 0;

/** The metadata source record behind this entry, or null when there is none (skip, never guess). */
export function metadataSourceOf(entry: GateableEntry | null | undefined): MetadataSource | null {
	if (!entry || typeof entry.uid !== 'string' || !entry.uid) return null;
	if (!filled(entry.title) || !filled(entry.artist)) return null;
	if (!isDeviceUid(entry.uid)) return 'catalog';
	return isNonSongFile((entry.title ?? '').trim(), '') ? null : 'device-tags';
}

/** Split a batch: `eligible` keeps input order; `noMetadata` is every row with no source record. */
export function gateRetagEntries<T extends GateableEntry>(entries: readonly T[]): { eligible: T[]; noMetadata: T[] } {
	const eligible: T[] = [];
	const noMetadata: T[] = [];
	for (const e of entries ?? []) (metadataSourceOf(e) ? eligible : noMetadata).push(e);
	return { eligible, noMetadata };
}
