#!/usr/bin/env bash
# Host side of `mod-check`. Runs on the game host under the operator's account,
# needs only bash, coreutils, flock and rootless Podman, and prints exactly one
# JSON document on stdout. Installed to ~/stavka/bin/run-check by mod-check.
#
# It owns what only the host can do: the lock, a fresh run directory, the
# throwaway container, an outer deadline and the teardown. The check itself
# (start the server, watch the log, build the document) is the image's
# `check` command, host/reforger/check.sh, which the host agent runs too.
#
# Usage: run-check --run-id ID [--scenario smoke|chain|compile|capture|seize|combat|stats]
#                  [--timeout SECONDS] [--sync-ms N] [--expect-hash sha256:HEX]
#                  [--fail] [--groups N] [--duration SECONDS] [--ai-limit N]
set -u
export LC_ALL=C

ROOT="${STAVKA_HOST_ROOT:-$HOME/stavka}"
IMAGE="${STAVKA_IMAGE:-localhost/stavka/reforger-server:latest}"
VOLUME="${STAVKA_VOLUME:-stavka-reforger-server}"
# The sources mod-check synced: the host agent's `sources` directory, so an
# agent check with no build named runs the same tree.
SOURCES="$ROOT/agent/sources"
CONTAINER="reforger-test"
KEEP_RUNS=20

run_id=""; scenario="smoke"; timeout_s=240; sync_ms=0; expect_hash=""; passthrough=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --run-id) run_id="$2"; shift 2 ;;
    --scenario) scenario="$2"; shift 2 ;;
    --timeout) timeout_s="$2"; shift 2 ;;
    --sync-ms) sync_ms="$2"; shift 2 ;;
    --expect-hash) expect_hash="$2"; shift 2 ;;
    --groups|--duration|--ai-limit) passthrough+=("$1" "$2"); shift 2 ;;
    --fail) passthrough+=("$1"); shift ;;
    *) echo "run-check: unknown argument $1" >&2; exit 64 ;;
  esac
done

now_ms() { date +%s%3N; }
t0="$(now_ms)"
case "$run_id" in ''|*[!A-Za-z0-9._-]*) run_id="invalid" ; bad_args="run id must match [A-Za-z0-9._-]+" ;; esac
case "$scenario" in smoke|chain|compile|capture|seize|combat|stats) ;; *) bad_args="unknown scenario" ;; esac
case "$timeout_s$sync_ms" in *[!0-9]*) bad_args="numeric argument expected" ;; esac
case "$expect_hash" in *[!A-Za-z0-9:]*) bad_args="malformed source hash" ;; esac

json_string() { # minimal JSON string escaper for short ASCII diagnostics
  printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

blocked() { # reason, message — used when the check container produced no document
  local total=$(( $(now_ms) - t0 + sync_ms ))
  printf '{"schema_version":1,"tool":"mod-check","run_id":"%s","scenario":"%s","status":"blocked","reason":"%s","message":"%s","source_hash":%s,"game_version":null,"game":null,"diagnostics":[],"assertions":[],"timings":[],"timings_ms":{"sync":%s,"total":%s},"container_removed":true}\n' \
    "$(json_string "$run_id")" "$(json_string "$scenario")" "$1" "$(json_string "$2")" \
    "$( [ -n "$expect_hash" ] && printf '"%s"' "$(json_string "$expect_hash")" || printf null )" \
    "$sync_ms" "$total"
  exit 0
}

[ -z "${bad_args:-}" ] || blocked invalid_arguments "$bad_args"
command -v podman >/dev/null 2>&1 || blocked podman_missing "podman is not available on the host"
mkdir -p "$ROOT/runs" || blocked host_not_writable "cannot create $ROOT/runs"

# One host-wide lock: a second run reports `blocked` instead of colliding.
exec 9>"$ROOT/lock"
if ! flock -n 9; then
  blocked lock_held "another check holds $ROOT/lock: $(cat "$ROOT/lock.owner" 2>/dev/null || echo unknown)"
fi
printf 'run_id=%s pid=%s started=%s\n' "$run_id" "$$" "$(date -u +%FT%TZ)" > "$ROOT/lock.owner"
trap 'rm -f "$ROOT/lock.owner"' EXIT

podman image exists "$IMAGE" || blocked image_missing "image $IMAGE is not built; run host/bin/host-setup"
podman volume exists "$VOLUME" \
  || blocked game_not_installed "volume $VOLUME does not exist; run host/bin/host-setup --install-game"
[ -f "$SOURCES/addon.gproj" ] || blocked sources_missing "no synced addon at $SOURCES"

if podman container exists "$CONTAINER"; then
  # The lock is ours, so any container with this name is a leftover.
  podman rm -f -t 0 "$CONTAINER" >/dev/null 2>&1
fi

run_dir="$ROOT/runs/$run_id"
[ ! -e "$run_dir" ] || blocked run_exists "run directory $run_dir already exists"
mkdir -p "$run_dir/addons" "$run_dir/out"
cp -a "$SOURCES" "$run_dir/addons/Stavka"

check_args=(check "$scenario" --run-id "$run_id" --timeout "$timeout_s" --t0 "$t0"
  --sync-ms "$sync_ms" --artifacts "$run_dir")
[ -n "$expect_hash" ] && check_args+=(--expect-hash "$expect_hash")
[ "${#passthrough[@]}" -gt 0 ] && check_args+=("${passthrough[@]}")
podman_args=(--name "$CONTAINER" --pull never
  --label "stavka.role=check" --label "stavka.run=$run_id" --stop-timeout 2
  -v "$VOLUME:/reforger:ro"
  -v "$run_dir/addons:/addons:ro,Z"
  -v "$run_dir:/run/stavka:Z")
case "$scenario" in
  # No network at all: with -noBackend the engine has no REST API either.
  smoke|chain|compile) podman_args+=(--network none) ;;
  # Outbound only, through rootless pasta, and no published port: the engine
  # needs Bohemia's backend for its REST API. See check.sh and entrypoint.sh
  # for how the bridge is kept on loopback.
  capture|seize|combat|stats) podman_args+=(--network pasta) ;;
esac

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

# Keep the newest runs only so the host stays far below its disk budget.
# shellcheck disable=SC2012
ls -1dt "$ROOT"/runs/*/ 2>/dev/null | tail -n +"$((KEEP_RUNS + 1))" | xargs -r rm -rf
# Last: when the link to the caller has dropped, printing ends this script, and
# mod-check then looks for the file.
printf '%s\n' "$report"
exit 0
