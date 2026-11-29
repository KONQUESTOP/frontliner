#!/usr/bin/env bash
# The deploy workflow's live-games gate (docs/Frontliner-Cloudflare.md §9):
# a deploy restarts every Durable Object and drops the games in them, so it
# may only go ahead while GET /papi/admin/live reports 0 rooms.
#
# Env: ORIGIN (https://frontliner.<acct>.workers.dev), ADMIN_TOKEN (an admin
# API key; never printed), FORCE ("true" skips the gate).
set -euo pipefail

if [ "${FORCE:-false}" = "true" ]; then
  echo "::warning::force is set: skipping the live-games gate (live games will be dropped)"
  exit 0
fi
: "${ORIGIN:?ORIGIN is not set}"
: "${ADMIN_TOKEN:?ADMIN_TOKEN is not set}"

body=$(mktemp)
trap 'rm -f "$body"' EXIT
status=$(curl -sS -o "$body" -w "%{http_code}" --max-time 30 \
  -H "Authorization: Bearer $ADMIN_TOKEN" "$ORIGIN/papi/admin/live" || echo 000)
if [ "$status" != "200" ]; then
  echo "::error::GET $ORIGIN/papi/admin/live answered HTTP $status. Refusing to deploy. (First deploy? Re-run with force ticked.)"
  exit 1
fi
count=$(jq -r '.count' "$body")
if ! [[ "$count" =~ ^[0-9]+$ ]]; then
  echo "::error::unexpected /papi/admin/live response; refusing to deploy"
  exit 1
fi
if [ "$count" -ne 0 ]; then
  echo "::error::$count game(s) are live right now. Refusing to deploy; try again when they have finished (or re-run with force to drop them)."
  jq -r '.rooms[] | "  \(.gameId) \(.phase) \(.clients) players"' "$body" || true
  exit 1
fi
echo "No live games: OK to deploy."
