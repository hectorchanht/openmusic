---
name: verify
description: OpenMusic pre-ship verification — build, real boot in headless Chrome, break attempts, never-stop red line, size budgets, evidence. Run before every deploy; a red verify blocks shipping.
---

# OpenMusic verify (Hector 2026-12-28)

Dawn Checklist Gate (Dawn-Poteto-Standard §8): checklist written before work,
every item passes before DONE, real boot, tap test （水龍頭測試）, evidence
archived, builder ≠ verifier. This skill is the verifier. Never report DONE
from "build passed / HTTP 200 / agent said so" — only from this checklist,
item by item, with numbers.

## Run

```sh
pnpm verify            # build + boot + break + budgets + evidence
node scripts/verify.mjs --no-build   # reuse existing prod build
```

Exit 0 = every item passed. Exit 1 = do not ship; the failing items print
with their numbers. Evidence (screenshots `01-home.png` … `08-legacy-storage.png`,
`report.json`, `report.md`) lands in `evidence/verify-<date>/` (gitignored —
archive it with the release record, do not commit screenshots).

## Checklist (what the script proves, in order)

1. **Build** — `pnpm build` (vite + size-budget + deploy-gate) succeeds.
2. **Budgets** — first download ≤ 370 KB gz, SW precache ≤ 1200 KB gz,
   re-measured on the real client output, reported against the 2026-12-28
   baseline (349.8 / 1048.3 KB gz). Ratchet only moves down.
3. **Real boot** — prod build served locally, headless Chrome at phone size:
   home renders → seeded library track → tap it → nowbar + `<audio>` engaged
   → NowPlaying expands (lazy chunk loads). Screenshot each step.
4. **Break attempts** — Escape mid-NowPlaying; double-tap the same track;
   weird search input (`<script>`, emoji, 300-char junk, SQL-ish quotes) then
   Escape; legacy-shaped + corrupt-JSON localStorage reload. Shell must
   survive, zero uncaught page errors.
5. **Red line** — after every step: no 「播放已停止」 / "playback stopped"
   anywhere, and the persisted queue (`openmusic:player:v1`) still holds the
   track. Playback stopping is never legal; offline `/api/*` is failed
   locally on purpose, so resolution retrying is expected — stopped is not.

## Deploy wiring (verify red = no ship)

- `pnpm deploy` runs `pnpm test:gate && pnpm verify` before the gated build
  and wrangler.
- `.github/workflows/web-deploy.yml` runs `pnpm verify` before build/deploy
  (runner Chrome auto-discovered; `CHROME=<path>` overrides).
- Cloudflare Pages builds cannot boot Chrome, so there the gate is
  `test:gate`'s VERIFY-GATE wiring pin (`src/lib/verify-gate.test.ts`) plus
  the size budget inside `pnpm build`. A push to main therefore still cannot
  silently drop verify from the deploy paths.
- Failing-fixture proof the gate really fails:
  `VERIFY_BUDGET_FIRST_KB=1 node scripts/verify.mjs --no-build` must exit 1
  with the budget item red. Run it whenever the script changes.

## Live equivalence note

VM Chrome cannot reach the public internet (egress proxy), so boot evidence
is the local prod build; `report.json` records the served `_worker.js`
sha256 + byte size — the exact artifact the Pages deploy serves. Compare
that hash against live after deploy; a mismatch means live ≠ verified.
Hector's device glance remains the final human check.
