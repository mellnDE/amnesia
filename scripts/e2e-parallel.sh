#!/bin/sh
# Runs the whole E2E suite in N shards side by side (default 4). Each shard starts its own server (port 5300+i),
# its own data directory and sandbox runner, so the isolation is the same as in the serial run.
# Failed tests are run once more alone (serially) to tell real errors from flakes under load; both are reported.
# Usage: sh scripts/e2e-parallel.sh [shards]   (needs a fresh `npm run build`)
set -u
cd "$(dirname "$0")/.."
N="${1:-4}"
OUT="test-results/parallel"
rm -rf "$OUT"; mkdir -p "$OUT"
start=$(date +%s)
i=1
while [ "$i" -le "$N" ]; do
  E2E_PORT=$((5300 + i)) npx playwright test --shard="$i/$N" --output "$OUT/shard-$i" --reporter=line > "$OUT/shard-$i.log" 2>&1 &
  i=$((i + 1))
done
wait
end=$(date +%s)
echo "Shards fertig nach $(( (end - start) / 60 )) min $(( (end - start) % 60 )) s"
fail=0
i=1
while [ "$i" -le "$N" ]; do
  echo "--- Shard $i: $(grep -E '^\s+[0-9]+ (passed|failed|flaky|did not run|skipped)' "$OUT/shard-$i.log" | tr -s ' ' | tr '\n' ' ')"
  grep -qE '^\s+[0-9]+ failed' "$OUT/shard-$i.log" && fail=1
  i=$((i + 1))
done
# Spec files with failures (from the "  1) e2e/x.spec.ts:12:1 › …" lines) are run again serially.
files=$(grep -hoE '^\s+[0-9]+\) e2e/[^:]+' "$OUT"/shard-*.log | sed -E 's/^ +[0-9]+\) //' | sort -u)
if [ "$fail" = 0 ] && [ -z "$files" ]; then echo "Alle Shards grün."; exit 0; fi
echo "Rote Specs, einzeln wiederholt: $files"
# shellcheck disable=SC2086
E2E_PORT=5399 npx playwright test $files --output "$OUT/rerun" --reporter=line > "$OUT/rerun.log" 2>&1
rc=$?
grep -E '^\s+[0-9]+ (passed|failed|flaky|did not run)|^\s+[0-9]+\) ' "$OUT/rerun.log"
[ "$rc" = 0 ] && echo "Wiederholung grün: nur Wackler unter Last (siehe Logs in $OUT)." || echo "Wiederholung rot: echte Fehler (siehe $OUT/rerun.log)."
exit "$rc"
