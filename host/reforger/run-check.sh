#!/usr/bin/env bash
# Host side of `mod-check`. Runs on the game host under the operator's account,
# needs only bash, coreutils, flock and rootless Podman, and prints exactly one
# JSON document on stdout. Installed to ~/stavka/bin/run-check by mod-check.
#
# Usage: run-check --run-id ID [--scenario smoke|compile|capture|stats]
#                  [--timeout SECONDS] [--sync-ms N] [--expect-hash sha256:HEX]
#                  [--fail] [--groups N] [--duration SECONDS] [--ai-limit N]
set -u
export LC_ALL=C

ROOT="${STAVKA_HOST_ROOT:-$HOME/stavka}"
IMAGE="${STAVKA_IMAGE:-localhost/stavka/reforger-server:dev}"
VOLUME="${STAVKA_VOLUME:-stavka-reforger-server}"
CONTAINER="reforger-test"
ADDON_GUID="6A4B4D6187F605E0"
# The addon's own development world: a child of the base Game Master Arland,
# the smallest official terrain (about 5 s to load on the host).
WORLD='{EC9A501F17BF46E8}Worlds/StavkaGM_Arland.ent'
KEEP_RUNS=20

run_id=""; scenario="smoke"; timeout_s=240; sync_ms=0; expect_hash=""
deliberate_fail=0; groups=4; duration_s=60; ai_limit=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --run-id) run_id="$2"; shift 2 ;;
    --scenario) scenario="$2"; shift 2 ;;
    --timeout) timeout_s="$2"; shift 2 ;;
    --sync-ms) sync_ms="$2"; shift 2 ;;
    --expect-hash) expect_hash="$2"; shift 2 ;;
    --groups) groups="$2"; shift 2 ;;
    --duration) duration_s="$2"; shift 2 ;;
    --ai-limit) ai_limit="$2"; shift 2 ;;
    --fail) deliberate_fail=1; shift ;;
    *) echo "run-check: unknown argument $1" >&2; exit 64 ;;
  esac
done

now_ms() { date +%s%3N; }
t0="$(now_ms)"
case "$run_id" in ''|*[!A-Za-z0-9._-]*) run_id="invalid" ; bad_args="run id must match [A-Za-z0-9._-]+" ;; esac
case "$scenario" in smoke|compile|capture|stats) ;; *) bad_args="unknown scenario" ;; esac
case "$timeout_s$sync_ms$groups$duration_s$ai_limit" in *[!0-9]*) bad_args="numeric argument expected" ;; esac

json_string() { # minimal JSON string escaper for short ASCII diagnostics
  printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

blocked() { # reason, message — used before a run directory or container exists
  local total=$(( $(now_ms) - t0 + sync_ms ))
  printf '{"schema_version":1,"tool":"mod-check","run_id":"%s","scenario":"%s","status":"blocked","reason":"%s","message":"%s","source_hash":%s,"game":null,"timings_ms":{"sync":%s,"total":%s},"container_removed":true}\n' \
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

podman image exists "$IMAGE" || blocked image_missing "image $IMAGE is not built; run host/bin/host-setup"
volume_dir="$(podman volume inspect "$VOLUME" --format '{{.Mountpoint}}' 2>/dev/null)" \
  || blocked game_not_installed "volume $VOLUME does not exist; run host/bin/host-setup --install-game"
manifest="$volume_dir/steamapps/appmanifest_1874900.acf"
[ -x "$volume_dir/ArmaReforgerServer" ] && [ -f "$manifest" ] \
  || blocked game_not_installed "the dedicated server is not installed in volume $VOLUME"
build_id="$(sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' "$manifest" | head -n 1)"
state_flags="$(sed -n 's/^[[:space:]]*"StateFlags"[[:space:]]*"\([0-9]*\)".*/\1/p' "$manifest" | head -n 1)"
[ "$state_flags" = "4" ] || blocked game_not_installed "Steam reports an incomplete install (StateFlags=$state_flags)"
pinned_build=""
[ -f "$ROOT/src/game.lock" ] && pinned_build="$(sed -n 's/^BUILD_ID=//p' "$ROOT/src/game.lock" | head -n 1)"
if [ -n "$pinned_build" ] && [ "$pinned_build" != "$build_id" ]; then
  blocked game_version_mismatch "volume has Steam build $build_id but host/reforger/game.lock pins $pinned_build"
fi
[ -f "$ROOT/src/Stavka/addon.gproj" ] || blocked sources_missing "no synced addon at $ROOT/src/Stavka"

if podman container exists "$CONTAINER"; then
  # The lock is ours, so any container with this name is a leftover.
  podman rm -f -t 0 "$CONTAINER" >/dev/null 2>&1
fi

run_dir="$ROOT/runs/$run_id"
[ ! -e "$run_dir" ] || blocked run_exists "run directory $run_dir already exists"
mkdir -p "$run_dir/addons" "$run_dir/profile" "$run_dir/out"
cp -a "$ROOT/src/Stavka" "$run_dir/addons/Stavka"

# Source hash: sha256 over the sorted "<sha256>  <path>" list of native sources.
source_hash="sha256:$(cd "$run_dir/addons/Stavka" && find . -type f \
  \( -name '*.c' -o -name '*.gproj' -o -name '*.conf' -o -name '*.meta' -o -name '*.ent' -o -name '*.layer' \) \
  | sort | xargs -d '\n' sha256sum | sha256sum | cut -d' ' -f1)"
if [ -n "$expect_hash" ] && [ "$expect_hash" != "$source_hash" ]; then
  rm -rf "$run_dir"
  blocked sync_mismatch "host sources hash to $source_hash but the caller sent $expect_hash"
fi

# `-server <world>` starts the world directly: no server config file (the
# engine refuses -config together with -addons) and no scenario download.
# `-noBackend` keeps the engine off Bohemia's backend so the container can run
# with no network at all; it also disables the engine REST API, which is what
# makes a smoke or compile check unable to reach any backend.
# The load scenario lifts the frame cap so the reported FPS shows the real cost.
max_fps=60; [ "$scenario" = stats ] && max_fps=1000
server_args=(server -server "$WORLD" -profile /profile
  -addonsDir /addons -addons "$ADDON_GUID" -maxFPS "$max_fps"
  -stavkaRunId "$run_id" -stavkaSourceHash "$source_hash")
podman_args=(--name "$CONTAINER" --pull never
  --label "stavka.run=$run_id" --stop-timeout 2
  -v "$VOLUME:/reforger:ro"
  -v "$run_dir/addons:/addons:ro,Z"
  -v "$run_dir/profile:/profile:Z"
  -v "$run_dir:/run/stavka:Z")
done_file=""
case "$scenario" in
  smoke)
    podman_args+=(--network none); server_args+=(-noBackend -stavkaSmoke 1)
    [ "$deliberate_fail" = 1 ] && server_args+=(-stavkaSmokeFailure 1)
    done_file="$run_dir/profile/profile/stavka-smoke-result.json" ;;
  compile)
    podman_args+=(--network none); server_args+=(-noBackend -stavkaSmoke 1) ;;
  capture)
    # The bridge needs the engine REST API, which exists only with Bohemia's
    # backend reachable (offline without -noBackend the server waits 60 s and
    # exits). So this scenario has outbound network through rootless pasta, no
    # published port, and the entrypoint pins stavka.sands.red to loopback and
    # refuses to start the server unless that pin resolves.
    podman_args+=(--network pasta
      --env STAVKA_CAPTURE=1 --env STAVKA_CAPTURE_PLAN=tour --env STAVKA_CAPTURE_TICKS=40)
    done_file="$run_dir/out/capture-done.json" ;;
  stats)
    # Spike S8: the real bridge spawns N squads on the scripted commander's
    # orders while the server logs its own statistics every 5 seconds.
    podman_args+=(--network pasta
      --env STAVKA_CAPTURE=1 --env STAVKA_CAPTURE_PLAN=load
      --env "STAVKA_CAPTURE_GROUPS=$groups" --env "STAVKA_CAPTURE_TICKS=$(( groups + 15 + duration_s ))"
      --env "STAVKA_CAPTURE_MAX_GROUPS=$groups" --env "STAVKA_CAPTURE_MANPOWER=$(( groups * 6 ))")
    server_args+=(-logStats 5000)
    [ -n "$ai_limit" ] && server_args+=(-aiLimit "$ai_limit")
    done_file="$run_dir/out/capture-done.json" ;;
esac

removed=false
cleanup() {
  podman rm -f -t 0 "$CONTAINER" >/dev/null 2>&1
  podman container exists "$CONTAINER" || removed=true
  rm -f "$ROOT/lock.owner"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

t_start="$(now_ms)"
if ! podman run -d "${podman_args[@]}" "$IMAGE" "${server_args[@]}" >"$run_dir/out/podman-run.log" 2>&1; then
  msg="$(tail -n 1 "$run_dir/out/podman-run.log")"
  cleanup; trap - EXIT
  blocked container_start_failed "$msg"
fi

deadline=$(( t0 + timeout_s * 1000 ))
t_compiled=0; t_world=0; t_done=0; outcome="timeout"
log_glob="$run_dir/profile/logs/*/console.log"
seen() { # fixed string, any console log
  # shellcheck disable=SC2086
  grep -qsF -- "$1" $log_glob
}
while :; do
  now="$(now_ms)"
  if [ "$t_compiled" = 0 ]; then
    # shellcheck disable=SC2086
    if grep -qsE 'SCRIPT +\(E\): @"|Can.t compile "' $log_glob; then
      # Give the compiler a moment to flush every diagnostic of the module.
      sleep 0.5; outcome="compile_error"; t_compiled="$(now_ms)"; break
    fi
    if seen 'Game successfully created'; then t_compiled="$now"; fi
  fi
  if [ "$t_compiled" != 0 ] && [ "$scenario" = compile ]; then outcome="finished"; t_done="$now"; break; fi
  if [ "$t_world" = 0 ] && seen 'Entered online game state'; then t_world="$now"; fi
  if [ -n "$done_file" ] && [ -s "$done_file" ]; then outcome="finished"; t_done="$now"; break; fi
  if [ "$(podman inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" != "true" ]; then outcome="server_exited"; break; fi
  if [ "$now" -ge "$deadline" ]; then outcome="timeout"; break; fi
  sleep 0.2
done
t_wait_end="$(now_ms)"

podman logs "$CONTAINER" >"$run_dir/out/container.log" 2>&1
exit_code="$(podman inspect -f '{{.State.ExitCode}}' "$CONTAINER" 2>/dev/null || echo -1)"
cleanup; trap - EXIT
trap 'rm -f "$ROOT/lock.owner"' EXIT

cat > "$run_dir/out/meta.env" <<EOF
run_id=$run_id
scenario=$scenario
outcome=$outcome
source_hash=$source_hash
build_id=$build_id
pinned_build=$pinned_build
pinned_version=$(sed -n 's/^GAME_VERSION=//p' "$ROOT/src/game.lock" 2>/dev/null | head -n 1)
image=$IMAGE
timeout_s=$timeout_s
deliberate_fail=$deliberate_fail
sync_ms=$sync_ms
t0=$t0
t_start=$t_start
t_compiled=$t_compiled
t_world=$t_world
t_done=$t_done
t_wait_end=$t_wait_end
exit_code=$exit_code
container_removed=$removed
run_dir=$run_dir
EOF

report="$(podman run --rm --network none --pull never -v "$run_dir:/run/stavka:ro,Z" "$IMAGE" report /run/stavka 2>"$run_dir/out/report.err")"
if [ -z "$report" ]; then
  blocked report_failed "$(tail -n 1 "$run_dir/out/report.err")"
fi
t_end="$(now_ms)"
report="${report//__COLLECT_MS__/$(( t_end - t_wait_end ))}"
report="${report//__TOTAL_MS__/$(( t_end - t0 + sync_ms ))}"
printf '%s\n' "$report" | tee "$run_dir/result.json"

# Keep the newest runs only so the host stays far below its disk budget.
# shellcheck disable=SC2012
ls -1dt "$ROOT"/runs/*/ 2>/dev/null | tail -n +"$((KEEP_RUNS + 1))" | xargs -r rm -rf
exit 0
