#!/usr/bin/env bash
# Pseudonymous analytics LAUNCH (quick-261207-pseudolaunch; Hector's ruling 2026-11-20).
#
# One command, in the ruling's order: schema → read secret → promise+collection
# flip (one commit, one deploy) → live verify. Every step is idempotent; a failed
# step stops the script before anything later happens, so collection can never
# start before the table exists or before the promise copy ships.
#
# Needs (Hector's hands — this repo has no stored credentials):
#   CLOUDFLARE_API_TOKEN   token with D1:Edit + Pages:Edit on the account owning
#   CLOUDFLARE_ACCOUNT_ID  the `openmusic` Pages project / `openmusic-analytics` D1
#   gh logged in as hectorchanht (used only via GH_TOKEN, never switched)
#
# Run from a clean checkout of main:   bash scripts/pseudo-analytics/launch.sh
# Dry run (prints, changes nothing):   DRY_RUN=1 bash scripts/pseudo-analytics/launch.sh
set -euo pipefail

SITE="${SITE:-https://openmusic.lol}"
REPO="hectorchanht/openmusic"
DB="openmusic-analytics"
PROJECT="openmusic"
FLAG_FILE="src/lib/config/pseudo-analytics.ts"
TOKEN_FILE="${HOME}/.config/openmusic/analytics-read-token"
cd "$(git rev-parse --show-toplevel)"

say() { printf '\n▶ %s\n' "$*"; }
die() { printf '\n✖ %s\n' "$*" >&2; exit 1; }
run() { if [ -n "${DRY_RUN:-}" ]; then echo "  (dry) $*"; else "$@"; fi; }

# ── 0. preflight ─────────────────────────────────────────────────────────────
say "preflight"
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || die "CLOUDFLARE_API_TOKEN is not set"
[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || die "CLOUDFLARE_ACCOUNT_ID is not set"
GH_TOKEN="$(gh auth token --user hectorchanht 2>/dev/null)" || die "gh has no hectorchanht login"
export GH_TOKEN
[ "$(git branch --show-current)" = "main" ] || die "run on main"
git diff --quiet && git diff --cached --quiet || die "working tree is dirty"
git pull --ff-only -q origin main
npx wrangler d1 execute "$DB" --remote --command "SELECT 1" >/dev/null || die "wrangler cannot reach D1 $DB"

# ── 1. schema (idempotent; never touches play_events / metric_counters) ──────
say "1/5 apply pseudo_events schema to $DB"
run npx wrangler d1 execute "$DB" --remote --file scripts/pseudo-analytics/pseudo-events.sql
if [ -z "${DRY_RUN:-}" ]; then
	npx wrangler d1 execute "$DB" --remote --json \
		--command "SELECT name FROM sqlite_master WHERE type='table' AND name='pseudo_events'" \
		| grep -q '"pseudo_events"' || die "pseudo_events table not present after DDL"
fi

# ── 2. report read token (Pages secret; kept locally for the /analytics page) ─
say "2/5 ANALYTICS_READ_TOKEN"
mkdir -p "$(dirname "$TOKEN_FILE")"
if [ ! -s "$TOKEN_FILE" ]; then (umask 077; openssl rand -hex 32 >"$TOKEN_FILE"); fi
chmod 600 "$TOKEN_FILE"
if [ -n "${DRY_RUN:-}" ]; then echo "  (dry) wrangler pages secret put ANALYTICS_READ_TOKEN"; else
	# printf %s: no trailing newline may reach the secret (bearerMatches is exact).
	printf %s "$(tr -d '\n' <"$TOKEN_FILE")" | npx wrangler pages secret put ANALYTICS_READ_TOKEN --project-name "$PROJECT"
fi

# ── 3. flip promise + collection together (one commit) ───────────────────────
say "3/5 flip PSEUDO_ANALYTICS_LIVE → true"
if grep -q 'PSEUDO_ANALYTICS_LIVE: boolean = true' "$FLAG_FILE"; then
	echo "  already true on main"
else
	run sed -i.bak 's/PSEUDO_ANALYTICS_LIVE: boolean = false/PSEUDO_ANALYTICS_LIVE: boolean = true/' "$FLAG_FILE"
	rm -f "$FLAG_FILE.bak"
	if [ -z "${DRY_RUN:-}" ]; then
		grep -q 'PSEUDO_ANALYTICS_LIVE: boolean = true' "$FLAG_FILE" || die "flag did not flip"
		npx vitest --run src/lib/services/ src/lib/pseudo-id.test.ts src/routes/api/analytics/ \
			|| { git checkout -- "$FLAG_FILE"; die "pseudo tests fail with the flag on — not launching"; }
		pnpm test:gate || { git checkout -- "$FLAG_FILE"; die "deploy gate fails"; }
		git add "$FLAG_FILE"
		git commit -q -m "feat(analytics): launch pseudonymous analytics — promise + collection together (quick-261207-pseudolaunch)"
		git push -q origin main
	fi
fi

# ── 4. deploy (the repo's own manual workflow) ───────────────────────────────
say "4/5 dispatch web-deploy"
if [ -z "${DRY_RUN:-}" ]; then
	gh workflow run web-deploy.yml -R "$REPO" --ref main
	sleep 8
	RUN_ID="$(gh run list -R "$REPO" -w web-deploy.yml -L 1 --json databaseId -q '.[0].databaseId')"
	gh run watch "$RUN_ID" -R "$REPO" --exit-status || die "web-deploy run $RUN_ID failed"
fi

# ── 5. live verify (against the live site, not the repo) ─────────────────────
say "5/5 live verify $SITE"
[ -n "${DRY_RUN:-}" ] && { echo "  (dry) skip"; exit 0; }
sleep 20
curl -fsS "$SITE/free" | grep -q 'random anonymous ID' || die "/free does not show the new promise yet (cache?)"
PID="$(node -e 'console.log(crypto.randomUUID())')"
R="$(curl -fsS -X POST "$SITE/api/analytics/event" -H 'content-type: application/json' \
	-d "{\"pseudo_id\":\"$PID\",\"action\":\"session_start\",\"app_version\":\"launch-check\",\"platform\":\"desktop\"}")"
echo "  event → $R"
echo "$R" | grep -q '"ok":true' || die "event endpoint did not record"
REP="$(curl -fsS -H "authorization: Bearer $(cat "$TOKEN_FILE")" "$SITE/api/analytics/report")"
node -e 'const r=JSON.parse(process.argv[1]); if(!r.ok||!(r.report.users.total>=1)) process.exit(1); console.log("  distinct users total:", r.report.users.total)' "$REP" \
	|| die "report shows no distinct user"
say "LAUNCHED — /analytics token is in $TOKEN_FILE"
