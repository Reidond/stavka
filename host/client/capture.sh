#!/bin/bash
# client-capture start <stream-id> [role] | stop <stream-id> | status <stream-id>
#              | privacy <stream-id> <from-utc> <to-utc> <full|WxH+X+Y> <reason>
#
# One continuous recording of the client's display and the game's own sound,
# inside the client container. Picture: the whole output of the compositor,
# which wf-recorder takes and encodes on the GPU (H.264 through VAAPI, constant
# QP, constant frame rate, no B-frames) without copying a frame to the CPU.
# Sound: the monitor of the "game" null sink of client-session, so only what
# the game plays is recorded: no microphone, no voice chat input, nothing from
# the host. AAC, 48 kHz stereo.
#
# /evidence/capture/<stream-id>/
#   video.mkv      only during the recording; whatever ends the encoder, it
#                  plays up to that moment
#   video.mp4      the same streams, not encoded again, written at the stop;
#                  video.mkv goes once every packet of both is the same
#   capture.json   what and when; at the stop also pts0_host_utc_ns, the host
#                  UTC of the video's time 0, so that the time of anything in a
#                  log is its UTC minus this
#   privacy.json   spans to hide: UTC from/to, the whole frame or a rectangle
#   recorder.log   wf-recorder's own log
#   SHA256SUMS     checksums of all of them, written at the stop and again after
#                  a later privacy entry
set -eu
cmd="${1:-}"; id="${2:-}"
case "$id" in ''|.|..|*[!A-Za-z0-9._-]*) echo "client-capture: a stream id holds letters, digits, dot, dash and underscore only, and is not . or .." >&2; exit 64 ;; esac
dir="/evidence/capture/$id"
fps="${CAPTURE_FPS:-60}"
qp="${CAPTURE_QP:-24}"
node="${STAVKA_CLIENT_RENDER_NODE:-/dev/dri/renderD128}"
export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
for v in "$fps" "$qp"; do case "$v" in ''|*[!0-9]*) echo "client-capture: CAPTURE_FPS and CAPTURE_QP are whole numbers" >&2; exit 64 ;; esac; done

pidfile="$dir/recorder.pid"
# The recorder of this stream: the pid in the pidfile is alive AND its command
# line writes this stream's file. After a crash or a container restart the pid
# may belong to another process, which is never signalled.
recording() {
  local pid
  [ -f "$pidfile" ] || return 1
  pid=$(cat "$pidfile"); [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  [ -r "/proc/$pid/cmdline" ] && tr '\0' ' ' < "/proc/$pid/cmdline" | grep -qF -- "$dir/video.mkv"
}
note() { # jq program and arguments, applied to capture.json
  jq "$@" "$dir/capture.json" > "$dir/capture.json.new" && mv "$dir/capture.json.new" "$dir/capture.json"
}
# A checksum of every stream's packets, whatever file they are in.
packets() { ffmpeg -v error -i "$1" -map 0 -c copy -f streamhash -hash sha256 -; }
# Whole or not at all: a manifest that lacks a file would still pass its check.
sums() { ( cd "$dir" && sha256sum $([ ! -e video.mkv ] || echo video.mkv) video.mp4 capture.json privacy.json recorder.log > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS ); }

case "$cmd" in
  start)
    role="${3:-client}"
    case "$role" in *[!A-Za-z0-9._-]*) echo "client-capture: a role holds letters, digits, dot, dash and underscore only" >&2; exit 64 ;; esac
    [ ! -e "$dir" ] || { echo "client-capture: $dir exists; a stream id is used once" >&2; exit 65; }
    pactl list short sinks | awk '{print $2}' | grep -qx game \
      || { echo "client-capture: no 'game' sink; is client-session running?" >&2; exit 69; }
    # Only the game's own streams may reach the game sink: client-audio-route
    # sends them there and everything else to the default "discard" sink.
    [ "$(pactl get-default-sink)" = discard ] && pgrep -f client-audio-route >/dev/null \
      || { echo "client-capture: the game-only audio routing is not running; restart the client" >&2; exit 69; }
    mkdir -p "$dir"
    jq -n --arg id "$id" '{stream_id: $id, clock: "host UTC", area: "full = the whole frame; WxH+X+Y = a rectangle in source pixels", spans: []}' > "$dir/privacy.json"
    jq -n --arg id "$id" --arg role "$role" --argjson fps "$fps" --argjson qp "$qp" '{
      stream_id: $id, role: $role, clock_source: "game host system clock; the container shares it",
      picture: {source: "wf-recorder, the compositor\u0027s output", fps: $fps, cfr: true, codec: "h264_vaapi", qp: $qp, bframes: 0},
      audio: {source: "pulse game.monitor (game-only null sink; no microphone, no voice chat input)", codec: "aac", rate: 48000, channels: 2}
    }' > "$dir/capture.json"
    # -D: a frame at every tick, also when nothing on the display changes.
    wf-recorder -y -D -r "$fps" -c h264_vaapi -d "$node" -p "qp=$qp" -p "g=$((fps * 2))" -b 0 \
      --audio=game.monitor -C aac -R 48000 -f "$dir/video.mkv" > "$dir/recorder.log" 2>&1 &
    echo $! > "$pidfile"
    # Its first bytes come with the first full block: at once with a moving
    # picture, after some seconds with a still one, and later than that on a
    # busy host. A recorder that has ended is not waited for.
    for _ in $(seq 1 600); do [ -s "$dir/video.mkv" ] && break; recording || break; sleep 0.1; done
    recording && [ -s "$dir/video.mkv" ] || { echo "client-capture: wf-recorder does not record" >&2; tail -20 "$dir/recorder.log" >&2; exit 70; }
    echo "client-capture: recording $id into $dir"
    ;;
  stop)
    [ -f "$pidfile" ] || { echo "client-capture: $id is not recording" >&2; exit 65; }
    stop_ns=""
    if recording; then
      stop_ns=$(date -u +%s%N)
      kill -INT "$(cat "$pidfile")"
      for _ in $(seq 1 100); do recording || break; sleep 0.1; done
      recording && { echo "client-capture: wf-recorder did not stop" >&2; exit 70; }
    else
      echo "client-capture: the recorder of $id had already ended; keeping what it wrote; see recorder.log" >&2
    fi
    rm -f "$pidfile"
    ffmpeg -v error -y -i "$dir/video.mkv" -map 0 -c copy -movflags +faststart "$dir/video.mp4"
    # An hour on foot is 40 GB and more at QP 24: one copy is enough.
    before=$(packets "$dir/video.mkv") || before=""; after=$(packets "$dir/video.mp4") || after=""
    if [ -n "$before" ] && [ "$before" = "$after" ]; then rm -- "$dir/video.mkv"
    else echo "client-capture: warning: video.mp4 is not the whole of video.mkv; both stay" >&2; fi
    IFS=, read -r frames seconds < <(ffprobe -v error -select_streams v -count_packets \
      -show_entries stream=nb_read_packets,duration -of csv=p=0 "$dir/video.mp4" | awk -F, '{print $2","$1}')
    loudest=$(ffmpeg -hide_banner -i "$dir/video.mp4" -vn -af volumedetect -f null - 2>&1 | sed -n 's/.*max_volume: \(.*\) dB/\1/p')
    # The last frame is the one on the display when the recorder was told to
    # stop, so time 0 is the length of the picture before that.
    note --arg stop "$stop_ns" --argjson frames "$frames" --argjson seconds "$seconds" --arg loudest "${loudest:-none}" '. + {
      frames: $frames, seconds: $seconds, loudest_sound_db: $loudest,
      pts0_host_utc_ns: (if $stop == "" then null else ($stop | tonumber) - ($seconds * 1e9) | floor end)}'
    sums
    [ "${loudest:-none}" != none ] && [ "${loudest%.*}" -gt -80 ] || echo "client-capture: warning: the recording has no sound" >&2
    echo "client-capture: stopped $id; $frames frames in $seconds s; $dir/video.mp4"
    ;;
  status) if recording; then echo recording; else echo stopped; fi ;;
  privacy)
    [ -d "$dir" ] || { echo "client-capture: no stream $id" >&2; exit 65; }
    from="${3:-}"; to="${4:-}"; area="${5:-}"; reason="${6:-}"
    utc='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$'
    [[ "$from" =~ $utc && "$to" =~ $utc ]] || { echo "client-capture: from and to are UTC like 2026-12-16T09:03:00Z" >&2; exit 64; }
    [[ "$area" == full || "$area" =~ ^[0-9]+x[0-9]+\+[0-9]+\+[0-9]+$ ]] || { echo "client-capture: area is full or WxH+X+Y" >&2; exit 64; }
    [[ "$reason" =~ ^[A-Za-z0-9\ .,:/_-]{1,200}$ ]] || { echo "client-capture: a reason is plain text: letters, digits, space and .,:/_-" >&2; exit 64; }
    jq --arg f "$from" --arg t "$to" --arg a "$area" --arg r "$reason" \
      '.spans += [{from_utc: $f, to_utc: $t, area: $a, reason: $r}]' "$dir/privacy.json" > "$dir/privacy.json.new"
    mv "$dir/privacy.json.new" "$dir/privacy.json"
    [ ! -f "$dir/SHA256SUMS" ] || sums
    echo "client-capture: $id hides $area from $from to $to"
    ;;
  *) echo "usage: client-capture start <stream-id> [role] | stop <stream-id> | status <stream-id> | privacy <stream-id> <from-utc> <to-utc> <full|WxH+X+Y> <reason>" >&2; exit 64 ;;
esac
