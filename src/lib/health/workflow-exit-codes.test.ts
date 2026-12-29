// A scheduled check is worth something only if it can turn red. GitHub runs a `run:` block with
// `bash -e`, without pipefail: in `node check.mjs | tee out.txt` the exit code is tee's, always 0.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = '.github/workflows';
/** One entry per step: its workflow and text. */
const steps = readdirSync(DIR)
	.filter((f) => /\.ya?ml$/.test(f))
	.flatMap((file) => readFileSync(`${DIR}/${file}`, 'utf8').split(/^\s*- (?=name:|uses:|run:|if:)/m).slice(1).map((text) => ({ file, text })));
/** Comment lines out, then: a pipe into tee with nothing that keeps the first exit code. */
const hidesFailure = (text: string) => {
	const code = text.replace(/^\s*#.*$/gm, '');
	return /\|\s*tee\b/.test(code) && !/pipefail|shell:\s*bash\b/.test(code);
};

describe('scheduled checks can fail', () => {
	it('the rule tells a hidden exit code from a kept one', () => {
		expect(steps.length).toBeGreaterThan(20);
		expect(hidesFailure('run: |\n  node a.mjs \\\n    | tee out.txt')).toBe(true);
		expect(hidesFailure('run: |\n  set -o pipefail\n  node a.mjs | tee out.txt')).toBe(false);
		expect(hidesFailure('shell: bash\nrun: node a.mjs | tee out.txt')).toBe(false);
	});

	// KNOWN BUG: upstream-health.yml pipes its probe into tee, so the job is green on critical failures.
	// `it.fails` turns red once fixed: make it a plain `it` then.
	it.fails('no step hides the exit code of its check behind tee', () => {
		expect(steps.filter((s) => hidesFailure(s.text)).map((s) => s.file)).toEqual([]);
	});
});
