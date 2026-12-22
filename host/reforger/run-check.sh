#!/usr/bin/env bash
# Host side of `mod-check`. Runs on the game host under the operator's account,
# needs only bash, coreutils, flock and rootless Podman, and prints exactly one
# JSON document on stdout. Installed to ~/stavka/bin/run-check by mod-check,
# with test-slot beside it, which also put the sources in the run directory.
#
# It owns what only the host can do: the lock or a test slot, the run directory,
# the throwaway container, an outer deadline and the teardown. The check itself
# (start the server, watch the log, build the document) is the image's `check`
# command, host/reforger/check.sh, which the host agent runs too.
#
# Usage: run-check --run-id ID [--scenario smoke|chain|compile|capture|seize|combat|stats]
#                  [--timeout SECONDS] [--slot-wait SECONDS] [--sync-ms N] [--expect-hash sha256:HEX]
#                  [--expect-tools-hash sha256:HEX] [--fail] [--groups N] [--duration SECONDS] [--ai-limit N]
set -u
export LC_ALL=C

ROOT="${STAVKA_HOST_ROOT:-$HOME/stavka}"
IMAGE="${STAVKA_IMAGE:-localhost/stavka/reforger-server:latest}"
VOLUME="${STAVKA_VOLUME:-stavka-reforger-server}"
# One name per slot: whoever holds the slot, or the lock, owns the container.
CONTAINER="reforger-test${STAVKA_TEST_SLOT:+.$STAVKA_TEST_SLOT}"
KEEP_RUNS=20

arguments=("$@")
run_id=""; scenario="smoke"; timeout_s=240; slot_wait_s=1800; sync_ms=0; expect_hash=""; passthrough=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --run-id) run_id="$2"; shift 2 ;;
    --scenario) scenario="$2"; shift 2 ;;
    --timeout) timeout_s="$2"; shift 2 ;;
    --slot-wait) slot_wait_s="$2"; shift 2 ;;
    --sync-ms) sync_ms="$2"; shift 2 ;;
    --expect-hash) expect_hash="$2"; shift 2 ;;
    --groups|--duration|--ai-limit|--expect-tools-hash) passthrough+=("$1" "$2"); shift 2 ;;
    --fail) passthrough+=("$1"); shift ;;
    *) echo "run-check: unknown argument $1" >&2; exit 64 ;;
  esac
done

now_ms() { date +%s%3N; }
t0="$(now_ms)"
case "$run_id" in ''|*[!A-Za-z0-9._-]*) run_id="invalid" ; bad_args="run id must match [A-Za-z0-9._-]+" ;; esac
run_dir="$ROOT/runs/$run_id"
case "$scenario" in smoke|chain|compile|capture|seize|combat|stats) ;; *) bad_args="unknown scenario" ;; esac
case "$timeout_s$slot_wait_s$sync_ms" in *[!0-9]*) bad_args="numeric argument expected" ;; esac
case "$expect_hash" in *[!A-Za-z0-9:]*) bad_args="malformed source hash" ;; esac

json_string() { # minimal JSON string escaper for short ASCII diagnostics
  printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

blocked() { # reason, message — used when the check container produced no document
  local total=$(( $(now_ms) - t0 + sync_ms ))
  [ -e "$run_dir/out" ] || rm -rf "$run_dir" # nothing ran: only the synced sources
  printf '{"schema_version":1,"tool":"mod-check","run_id":"%s","scenario":"%s","status":"blocked","reason":"%s","message":"%s","source_hash":%s,"game_version":null,"game":null,"diagnostics":[],"assertions":[],"timings":[],"timings_ms":{"sync":%s,"total":%s},"container_removed":true}\n' \
    "$(json_string "$run_id")" "$(json_string "$scenario")" "$1" "$(json_string "$2")" \
    "$( [ -n "$expect_hash" ] && printf '"%s"' "$(json_string "$expect_hash")" || printf null )" \
    "$sync_ms" "$total"
  exit 0
}

[ -z "${bad_args:-}" ] || blocked invalid_arguments "$bad_args"
command -v podman >/dev/null 2>&1 || blocked podman_missing "podman is not available on the host"
mkdir -p "$ROOT/runs" || blocked host_not_writable "cannot create $ROOT/runs"

case "$scenario" in
  smoke|chain|compile)
    # No network at all: with -noBackend the engine has no REST API either.
    # Such checks run side by side, each in a test slot, which this script
    # waits for and then runs itself in.
    network=none
    if [ -z "${STAVKA_TEST_SLOT:-}" ]; then
      "$(dirname "$0")/test-slot" --wait "$slot_wait_s" bash "$0" "${arguments[@]}"; code=$?
      [ "$code" != 75 ] || blocked lock_held "no test slot came free within $slot_wait_s s"
      exit "$code"
    fi ;;
  capture|seize|combat|stats)
    # Outbound only, through rootless pasta, and no published port: the engine
    # needs Bohemia's backend for its REST API. See check.sh and entrypoint.sh
    # for how the bridge is kept on loopback. These have the host to
    # themselves: a run that finds it in use reports `blocked`.
    network=pasta
    exec 9>"$ROOT/lock"
    flock -n 9 || blocked lock_held "$ROOT/lock is held: $(cat "$ROOT/lock.owner" "$ROOT"/slots/* 2>/dev/null | head -n 1)"
    printf 'run_id=%s pid=%s started=%s\n' "$run_id" "$$" "$(date -u +%FT%TZ)" > "$ROOT/lock.owner"
    trap 'rm -f "$ROOT/lock.owner"' EXIT ;;
esac

podman image exists "$IMAGE" || blocked image_missing "image $IMAGE is not built; run host/bin/host-setup"
podman volume exists "$VOLUME" \
  || blocked game_not_installed "volume $VOLUME does not exist; run host/bin/host-setup --install-game"
[ -f "$run_dir/addons/Stavka/addon.gproj" ] || blocked sources_missing "no synced addon at $run_dir/addons/Stavka"
[ -f "$run_dir/addons/StavkaTools/addon.gproj" ] || blocked sources_missing "no synced acceptance addon at $run_dir/addons/StavkaTools"
[ ! -e "$run_dir/out" ] || blocked run_exists "run directory $run_dir was already used"

if podman container exists "$CONTAINER"; then
  # The lock or the slot is ours, so any container with this name is a leftover.
  podman rm -f -t 0 "$CONTAINER" >/dev/null 2>&1
fi

mkdir -p "$run_dir/out"

check_args=(check "$scenario" --run-id "$run_id" --timeout "$timeout_s" --t0 "$t0"
  --sync-ms "$sync_ms" --artifacts "$run_dir")
[ -n "$expect_hash" ] && check_args+=(--expect-hash "$expect_hash")
[ "${#passthrough[@]}" -gt 0 ] && check_args+=("${passthrough[@]}")
podman_args=(--name "$CONTAINER" --pull never --network "$network"
  --label "stavka.role=check" --label "stavka.run=$run_id" --stop-timeout 2
  --memory 8g # twice what a check needs: not the memory of the servers beside it
  -v "$VOLUME:/reforger:ro"
  -v "$run_dir/addons:/addons:ro,Z"
  -v "$run_dir:/run/stavka:Z")

removed=false
cleanup() {
  podman rm -f -t 0 "$CONTAINER" >/dev/null 2>&1
  podman container exists "$CONTAINER" || removed=true
  rm -f "$ROOT/lock.owner"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

if ! podman run -d "${podman_args[@]}" "$IMAGE" "${check_args[@]}" >"$run_dir/out/podman-run.log" 2>&1; then
  msg="$(tail -n 1 "$run_dir/out/podman-run.log")"
  cleanup; trap - EXIT
  blocked container_start_failed "$msg"
fi

# The check enforces the deadline itself; this outer limit only covers a check
# that hangs, and still ends with the container removed.
remaining_s=$(( timeout_s + 30 - ( $(now_ms) - t0 ) / 1000 ))
[ "$remaining_s" -gt 1 ] || remaining_s=1
timeout "$remaining_s" podman wait "$CONTAINER" >/dev/null 2>&1; waited=$?
podman logs "$CONTAINER" >"$run_dir/out/check.log" 2>&1
cleanup; trap - EXIT
trap 'rm -f "$ROOT/lock.owner"' EXIT

report_file="$run_dir/out/report.json"
if [ ! -s "$report_file" ]; then
  if [ "$waited" = 124 ]; then
    blocked check_hung "the check did not finish $(( timeout_s + 30 )) s after it started; the container was removed"
  fi
  blocked report_failed "the check wrote no document: $(tail -n 1 "$run_dir/out/check.log")"
fi
t_wait_end="$(sed -n 's/^t_wait_end=//p' "$run_dir/out/meta.env" 2>/dev/null | head -n 1)"
t_end="$(now_ms)"
report="$(cat "$report_file")"
report="${report//__COLLECT_MS__/$(( t_end - ${t_wait_end:-$t_end} ))}"
report="${report//__TOTAL_MS__/$(( t_end - t0 + sync_ms ))}"
report="${report//__CONTAINER_REMOVED__/$removed}"
printf '%s\n' "$report" >"$run_dir/result.json"

# Keep the newest runs only so the host stays far below its disk budget. An
# older one without a result still waits or runs, unless it is a day old.
# shellcheck disable=SC2012
ls -1dt "$ROOT"/runs/*/ 2>/dev/null | tail -n +"$((KEEP_RUNS + 1))" | while read -r old; do
  if [ -e "$old/result.json" ] || [ -n "$(find "$old" -maxdepth 0 -mtime +0)" ]; then rm -rf "$old"; fi
done
# Last: when the link to the caller has dropped, printing ends this script, and
# mod-check then looks for the file.
printf '%s\n' "$report"
exit 0
