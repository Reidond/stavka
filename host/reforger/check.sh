#!/usr/bin/env bash
# The check itself, inside a throwaway container of the reforger-server image:
# start the dedicated server on the addon at /addons/Stavka, watch its log,
# stop it and build the one result document. `reforger check` runs this.
#
# compile, smoke and chain also load the development-only addon at
# /addons/StavkaTools, which holds the smoke runner, after compiling the
# playable addon on its own. The other scenarios run what ships: the playable
# addon alone.
#
#   check <compile|smoke|chain|capture|seize|combat|stats> [--run-id ID] [--timeout SECONDS]
#         [--t0 MS] [--sync-ms N] [--expect-hash sha256:HEX]
#         [--expect-tools-hash sha256:HEX] [--artifacts DIR]
#         [--fail] [--groups N] [--duration SECONDS] [--ai-limit N]
#
# Two callers, one implementation:
# - the host agent creates the container with `check <compile|smoke>`, the run
#   id in STAVKA_CHECK_RUN and a writable /result; the document is written to
#   /result/result.json;
# - host/reforger/run-check.sh (behind host/bin/mod-check) mounts the run
#   directory at /run/stavka; the document is left in /run/stavka/out/report.json
#   for it to finish and print.
# Always exits 0 once a document is written; the status is in the document.
set -u
export LC_ALL=C

RUN=/run/stavka
ADDON=/addons/Stavka
TOOLS=/addons/StavkaTools
GAME=/reforger
RESULT=/result
LOCK=/opt/stavka/game.lock
ADDON_GUID="6A4B4D6187F605E0"
TOOLS_GUID="FC679038AE413B23"
# The addon's Conflict world, the one the long-running server plays: a child of
# the base game's Conflict on Arland, the smallest official terrain (about 7 s
# to load on the host). The campaign's bases are the objectives the bridge
# reports, so the smoke and capture scenarios see them.
WORLD='{F60F217EAAAC47FA}Worlds/StavkaConflict_Arland.ent'
# A build from before that world existed is checked on the Game Master world
# it shipped, where no bases exist and the smoke runner skips them.
# A packed build (data.pak, from Workbench) has no loose world file, and every
# packed build is newer than that world.
[ -f "$ADDON/Worlds/StavkaConflict_Arland.ent" ] || [ -f "$ADDON/data.pak" ] \
  || WORLD='{EC9A501F17BF46E8}Worlds/StavkaGM_Arland.ent'

now_ms() { date +%s%3N; }
t_begin="$(now_ms)"

scenario="${1:-}"; [ "$#" -gt 0 ] && shift
run_id="${STAVKA_CHECK_RUN:-}"; timeout_s=150; t0="$t_begin"; sync_ms=0
expect_hash=""; expect_tools_hash=""; artifacts=""; deliberate_fail=0; groups=4; duration_s=60; ai_limit=""
bad_args=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --run-id) run_id="$2"; shift 2 ;;
    --timeout) timeout_s="$2"; shift 2 ;;
    --t0) t0="$2"; shift 2 ;;
    --sync-ms) sync_ms="$2"; shift 2 ;;
    --expect-hash) expect_hash="$2"; shift 2 ;;
    --expect-tools-hash) expect_tools_hash="$2"; shift 2 ;;
    --artifacts) artifacts="$2"; shift 2 ;;
    --groups) groups="$2"; shift 2 ;;
    --duration) duration_s="$2"; shift 2 ;;
    --ai-limit) ai_limit="$2"; shift 2 ;;
    --fail) deliberate_fail=1; shift ;;
    *) bad_args="unknown argument $1"; break ;;
  esac
done
[ -n "$run_id" ] || run_id="check-$t_begin"
case "$run_id" in *[!A-Za-z0-9._-]*) run_id="invalid"; bad_args="run id must match [A-Za-z0-9._-]+" ;; esac
case "$scenario" in smoke|chain|compile|capture|seize|combat|stats) ;; *) bad_args="${bad_args:-scenario must be compile, smoke, chain, capture, seize, combat or stats}" ;; esac
case "$timeout_s$t0$sync_ms$groups$duration_s$ai_limit" in *[!0-9]*) bad_args="${bad_args:-numeric argument expected}" ;; esac

mkdir -p "$RUN/out" "$RUN/profile"

build_id=""; source_hash=""; tools_hash=""; tools_dir=""; outcome="timeout"; exit_code=-1
blocked_reason=""; blocked_message=""
t_start=0; t_compiled=0; t_world=0; t_done=0; t_wait_end=0

# Write what report.py reads, build the document and deliver it.
finish() {
  [ "$t_wait_end" != 0 ] || t_wait_end="$(now_ms)"
  cat > "$RUN/out/meta.env" <<EOF
run_id=$run_id
scenario=$scenario
outcome=$outcome
blocked_reason=$blocked_reason
blocked_message=$blocked_message
source_hash=$source_hash
tools_hash=$tools_hash
tools_dir=$tools_dir
build_id=$build_id
pinned_build=$(sed -n 's/^BUILD_ID=//p' "$LOCK" 2>/dev/null | head -n 1)
pinned_version=$(sed -n 's/^GAME_VERSION=//p' "$LOCK" 2>/dev/null | head -n 1)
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
addon_dir=$ADDON
run_dir=$artifacts
EOF
  uv run --script /opt/stavka/report.py "$RUN" >"$RUN/out/report.json.tmp" 2>"$RUN/out/report.err" \
    || { cat "$RUN/out/report.err" >&2; exit 70; }
  if [ -d "$RESULT" ]; then
    # The agent's run: nobody finishes the document after this container, so
    # the last two timings end here, and the agent removes the container.
    local end; end="$(now_ms)"
    sed -e "s/__COLLECT_MS__/$(( end - t_wait_end ))/g" \
        -e "s/__TOTAL_MS__/$(( end - t0 + sync_ms ))/g" \
        -e 's/__CONTAINER_REMOVED__/null/g' "$RUN/out/report.json.tmp" >"$RESULT/result.json.tmp" \
      && mv "$RESULT/result.json.tmp" "$RESULT/result.json"
  fi
  mv "$RUN/out/report.json.tmp" "$RUN/out/report.json"
  exit 0
}

blocked() { # reason, message
  outcome="blocked"; blocked_reason="$1"
  blocked_message="$(printf '%s' "$2" | tr -d '\000-\037')"
  echo "check: blocked ($1): $blocked_message" >&2
  finish
}

[ -z "$bad_args" ] || blocked invalid_arguments "$bad_args"

manifest="$GAME/steamapps/appmanifest_1874900.acf"
[ -x "$GAME/ArmaReforgerServer" ] && [ -f "$manifest" ] \
  || blocked game_not_installed "the dedicated server is not installed in the game volume; run host/bin/host-setup --install-game"
build_id="$(sed -n 's/^[[:space:]]*"buildid"[[:space:]]*"\([0-9]*\)".*/\1/p' "$manifest" | head -n 1)"
state_flags="$(sed -n 's/^[[:space:]]*"StateFlags"[[:space:]]*"\([0-9]*\)".*/\1/p' "$manifest" | head -n 1)"
[ "$state_flags" = "4" ] || blocked game_not_installed "Steam reports an incomplete install (StateFlags=$state_flags)"
pinned_build="$(sed -n 's/^BUILD_ID=//p' "$LOCK" 2>/dev/null | head -n 1)"
if [ -n "$pinned_build" ] && [ "$pinned_build" != "$build_id" ]; then
  blocked game_version_mismatch "the volume has Steam build $build_id but the image was built with host/reforger/game.lock pinning $pinned_build"
fi
[ -f "$ADDON/addon.gproj" ] || blocked sources_missing "no addon at $ADDON (addon.gproj not found)"

# Source hash: sha256 over the sorted "<sha256>  <path>" list of native sources.
# host/bin/mod-check computes the same on the developer machine.
hash_sources() {
  echo "sha256:$(cd "$1" && find . -type f \
    \( -name '*.c' -o -name '*.gproj' -o -name '*.conf' -o -name '*.meta' -o -name '*.ent' -o -name '*.layer' \) \
    | sort | xargs -d '\n' sha256sum | sha256sum | cut -d' ' -f1)"
}
source_hash="$(hash_sources "$ADDON")"
if [ -n "$expect_hash" ] && [ "$expect_hash" != "$source_hash" ]; then
  blocked sync_mismatch "host sources hash to $source_hash but the caller sent $expect_hash"
fi

# The acceptance addon, for the scenarios that use it. A build from before the
# smoke runner had an addon of its own carries it, and is checked alone; a
# pack's index names its files in plain text.
carries_runner() {
  [ -f "$ADDON/scripts/Game/Stavka/StavkaSmoke.c" ] || grep -qsaF StavkaSmoke.c "$ADDON/data.pak"
}
addons="$ADDON_GUID"
case "$scenario" in
  compile|smoke|chain)
    if ! carries_runner; then
      if [ -f "$TOOLS/addon.gproj" ]; then
        tools_dir="$TOOLS"; tools_hash="$(hash_sources "$TOOLS")"; addons="$ADDON_GUID,$TOOLS_GUID"
        if [ -n "$expect_tools_hash" ] && [ "$expect_tools_hash" != "$tools_hash" ]; then
          blocked sync_mismatch "host acceptance sources hash to $tools_hash but the caller sent $expect_tools_hash"
        fi
      elif [ "$scenario" != compile ]; then
        blocked sources_missing "no acceptance addon at $TOOLS (addon.gproj not found); pnpm mod:check syncs it"
      fi
    fi ;;
esac

# `-server <world>` starts the world directly: no server config file (the
# engine refuses -config together with -addons) and no scenario download.
# `-noBackend` keeps the engine off Bohemia's backend so the container can run
# with no network at all; it also disables the engine REST API, which is what
# makes a smoke or compile check unable to reach any backend.
# The load scenario lifts the frame cap so the reported FPS shows the real cost.
max_fps=60; [ "$scenario" = stats ] && max_fps=1000
export STAVKA_PROFILE_DIR="$RUN/profile"
server_args=(-server "$WORLD" -profile "$STAVKA_PROFILE_DIR"
  -addonsDir "$(dirname "$ADDON")" -addons "$addons" -maxFPS "$max_fps"
  -stavkaRunId "$run_id" -stavkaSourceHash "$source_hash")
done_file=""
case "$scenario" in
  smoke)
    server_args+=(-noBackend -stavkaSmoke 1)
    [ "$deliberate_fail" = 1 ] && server_args+=(-stavkaSmokeFailure 1)
    done_file="$RUN/profile/profile/stavka-smoke-result.json" ;;
  chain)
    # The smoke runner with its radio chain: after the first base it takes two
    # more that were out of radio range at the start. About 90 s longer than
    # the smoke, which is why it is not part of it (the host agent's check
    # stops at 180 s).
    server_args+=(-noBackend -stavkaSmoke 1 -stavkaSmokeChain 1)
    [ "$deliberate_fail" = 1 ] && server_args+=(-stavkaSmokeFailure 1)
    done_file="$RUN/profile/profile/stavka-smoke-result.json" ;;
  compile)
    server_args+=(-noBackend -stavkaSmoke 1) ;;
  capture)
    # The bridge needs the engine REST API, which exists only with Bohemia's
    # backend reachable (offline without -noBackend the server waits 60 s and
    # exits). So the caller gives this scenario outbound network and no
    # published port, and the entrypoint pins stavka.sands.red to loopback and
    # refuses to start the server unless that pin resolves.
    export STAVKA_CAPTURE=1 STAVKA_CAPTURE_PLAN=tour STAVKA_CAPTURE_TICKS=40
    done_file="$RUN/out/capture-done.json" ;;
  seize)
    # The capture scenario with another script: two squads are spawned on the
    # way from the headquarters to the enemy base nearest it and ordered to
    # attack that base; the run ends when it is reported friendly, or at the
    # tick limit. The game picks the headquarters: from HQWest the squads walk
    # 190 m to Airport Base and had it after 41 ticks, from HQEast 490 m to
    # Moss Hill and had it after 118, as fire teams of the US (about 2.1 s a
    # tick, so the limit of 150 is inside the scenario's 400 s).
    export STAVKA_CAPTURE=1 STAVKA_CAPTURE_PLAN=seize STAVKA_CAPTURE_TICKS=150
    done_file="$RUN/out/capture-done.json" ;;
  combat)
    # A defended base, fought the way the Commander's rules fight it: the
    # profile turns the opposition on, so the squads wake the engine's FIA
    # patrols at the base and have to fight for it. They gather at the held
    # base nearest it, about 440 m from Airport Base, so the walk is part of
    # the run. Ends when the base is reported friendly or at the tick limit
    # (about 2.2 s a tick, inside the scenario's 900 s); either way the
    # document says what the tick bodies and the server log recorded of the
    # fight.
    export STAVKA_CAPTURE=1 STAVKA_CAPTURE_PLAN=combat STAVKA_CAPTURE_TICKS=330
    export STAVKA_CAPTURE_OPPOSITION=true
    done_file="$RUN/out/capture-done.json" ;;
  stats)
    # Spike S8: the real bridge spawns N squads on the scripted commander's
    # orders while the server logs its own statistics every 5 seconds.
    export STAVKA_CAPTURE=1 STAVKA_CAPTURE_PLAN=load
    export STAVKA_CAPTURE_GROUPS="$groups" STAVKA_CAPTURE_TICKS="$(( groups + 15 + duration_s ))"
    export STAVKA_CAPTURE_MAX_GROUPS="$groups" STAVKA_CAPTURE_MANPOWER="$(( groups * 6 ))"
    server_args+=(-logStats 5000)
    [ -n "$ai_limit" ] && server_args+=(-aiLimit "$ai_limit")
    done_file="$RUN/out/capture-done.json" ;;
esac

# The server's output goes to a file the report can fall back on and, through
# tail, to the container log, which is what the host agent keeps for a run.
: >"$RUN/out/container.log"
tail -n +1 -F "$RUN/out/container.log" 2>/dev/null &
tail_pid=$!
t_start="$(now_ms)"
server_pid=""
stop_server() { # a throwaway server: no graceful shutdown, as `podman rm -f -t 0` did
  kill -KILL "$server_pid" 2>/dev/null
  wait "$server_pid" 2>/dev/null
  sleep 0.2; kill "$tail_pid" 2>/dev/null; wait "$tail_pid" 2>/dev/null
}
trap 'stop_server; exit 130' INT TERM HUP

deadline=$(( t0 + timeout_s * 1000 ))
log_glob="$RUN/profile/logs/*/console.log"
seen() { # fixed string, any console log
  # shellcheck disable=SC2086
  grep -qsF -- "$1" $log_glob
}
compile_failed() {
  # shellcheck disable=SC2086
  grep -qsE 'SCRIPT +\(E\): @"|Can.t compile "' $log_glob
}

# The playable addon ships without the acceptance addon, so it has to compile
# without it: a class only the acceptance addon has would otherwise pass here
# and stop the game server. Its log is the run's log only when it fails.
if [ -n "$tools_dir" ]; then
  /usr/local/bin/reforger server -server "$WORLD" -profile "$STAVKA_PROFILE_DIR" \
    -addonsDir "$(dirname "$ADDON")" -addons "$ADDON_GUID" -noBackend >>"$RUN/out/container.log" 2>&1 &
  server_pid=$!
  until seen 'Game successfully created' || compile_failed; do
    kill -0 "$server_pid" 2>/dev/null && [ "$(now_ms)" -lt "$deadline" ] || break
    sleep 0.2
  done
  if ! seen 'Game successfully created' || compile_failed; then
    outcome="timeout"
    if compile_failed; then sleep 0.5; outcome="compile_error"; t_compiled="$(now_ms)"
    elif ! kill -0 "$server_pid" 2>/dev/null; then outcome="server_exited"; wait "$server_pid"; exit_code=$?; fi
    stop_server
    trap - INT TERM HUP
    tools_dir=""; tools_hash=""
    finish
  fi
  kill -KILL "$server_pid" 2>/dev/null; wait "$server_pid" 2>/dev/null
  mv "$RUN/profile" "$RUN/profile-alone"; mkdir -p "$RUN/profile"
fi

/usr/local/bin/reforger server "${server_args[@]}" >>"$RUN/out/container.log" 2>&1 &
server_pid=$!
while :; do
  now="$(now_ms)"
  if [ "$t_compiled" = 0 ]; then
    if compile_failed; then
      # Give the compiler a moment to flush every diagnostic of the module.
      sleep 0.5; outcome="compile_error"; t_compiled="$(now_ms)"; break
    fi
    if seen 'Game successfully created'; then t_compiled="$now"; fi
  fi
  if [ "$t_compiled" != 0 ] && [ "$scenario" = compile ]; then outcome="finished"; t_done="$now"; break; fi
  if [ "$t_world" = 0 ] && seen 'Entered online game state'; then t_world="$now"; fi
  if [ -n "$done_file" ] && [ -s "$done_file" ]; then outcome="finished"; t_done="$now"; break; fi
  if ! kill -0 "$server_pid" 2>/dev/null; then outcome="server_exited"; break; fi
  if [ "$now" -ge "$deadline" ]; then outcome="timeout"; break; fi
  sleep 0.2
done
t_wait_end="$(now_ms)"

# 0 while the server is still running, as it is after every finished scenario.
exit_code=0
if ! kill -0 "$server_pid" 2>/dev/null; then wait "$server_pid"; exit_code=$?; fi
stop_server
trap - INT TERM HUP
finish
