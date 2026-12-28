---
name: settings-field-added
description: Unit tests went red after a field was added to the settings store. Which of the two known causes it is, and what to change.
symptoms: Cannot read properties of undefined in ai-engine.svelte.ts or names.svelte.ts, names.test.ts red, settings-parity-gate lists a field as missing, new settings field, suite red but deploy green
---

# A new settings field turned tests red

| Red | Cause | Do |
|---|---|---|
| `Cannot read properties of undefined` on `settings.<field>` in a test | The test's settings stub is written by hand and has no such field. The real store always sets it (constructor default and hydrate). | Build the stub on `TRANSLATION_DEFAULTS`, as `src/lib/stores/names.test.ts` does. Do not add `?.` to the store. |
| `SETTINGS-PARITY-GATE` lists the field | No `.svelte` file names it. | No control exists: that is the bug, add one. The control goes through a store method: add the field to `VIA_STORE` in `settings-parity-gate.test.ts` with the exact call. Withdrawn on purpose: `RETIRED`, with the ruling. |

Only tests listed in `pnpm test:gate` stop a deploy, and it filters by title: a new gate test needs its file **and** its
title tag in that script. A file without a matching tag is skipped silently.
