// openmusic-academy-tap-to-define — the ONE definition sheet's state + the words the user has met.
//
// open(id) is the single way any surface explains a word: it shows the sheet (mounted once in the
// app layout) and records the word for the Academy's review. Every rule lives in the pure
// services/glossary-learn.ts; this wrapper owns only storage.
import { browser } from '$app/environment';
import type { TermId } from '$lib/data/glossary';
import { GLOSSARY_LEARN_KEY, cleanRecord, emptyRecord, grade, meet, type LearnRecord } from '$lib/services/glossary-learn';

class Glossary {
	/** The word on the open sheet, or null. */
	openId = $state<TermId | null>(null);
	record = $state.raw<LearnRecord>(emptyRecord());
	private loaded = false;

	load() {
		if (this.loaded || !browser) return;
		this.loaded = true;
		try {
			this.record = cleanRecord(JSON.parse(localStorage.getItem(GLOSSARY_LEARN_KEY) ?? 'null')) ?? emptyRecord();
		} catch {
			/* corrupt: start empty */
		}
	}
	open(id: TermId) {
		this.openId = id;
		this.met(id);
	}
	close() {
		this.openId = null;
	}
	met(id: TermId) {
		this.load();
		this.save(meet(this.record, id, Date.now()));
	}
	grade(id: TermId, passed: boolean) {
		this.load();
		this.save(grade(this.record, id, passed, Date.now()));
	}
	private save(next: LearnRecord) {
		if (next === this.record) return;
		this.record = next;
		if (!browser) return;
		try {
			localStorage.setItem(GLOSSARY_LEARN_KEY, JSON.stringify(next));
		} catch {
			/* quota: the sheet still works, the word is kept for this visit */
		}
	}
}

export const glossary = new Glossary();
