#!/bin/bash
# client-capture start <stream-id> [role] | stop <stream-id> | status <stream-id>
#              | privacy <stream-id> <from-utc> <to-utc> <full|WxH+X+Y> <reason>
#
# One continuous recording of the client's display and the game's own audio,
# inside the client container. Picture: the whole X display (x11grab), H.264
# CFR, a keyframe every 2 s, no B-frames: on the GPU (VAAPI, constant QP) by
# default, or libx264 (CRF) with CAPTURE_ENCODER=x264 as the quality fallback.
# Sound: the monitor of the "game" null sink that client-session makes the
# default sink, so only what the game plays is recorded: no microphone, no
# voice chat input, nothing from the host. Lossless FLAC, 48 kHz stereo.
# Written by ffmpeg's own segment muxer as Matroska files of CAPTURE_SEGMENT
# seconds with continuous timestamps, so a crash loses at most the open segment.
#
# /evidence/capture/<stream-id>/
#   seg-00000.mkv ...  the segments (the open one is still being written)
#   segments.csv       closed segments, from the muxer: file,start s,end s
#   capture.json       stream metadata; at stop also pts0_host_utc_ns, the host
#                      UTC of output timestamp 0, measured from clock.csv
#   clock.csv          every 10 s progress tick: host UTC ns, frame, out_time_us
#   privacy.json       spans to hide: UTC from/to, the whole frame or a rect
#   ffmpeg.log         the encoder's own log
#   stop.txt           host UTC ns of the stop
#   SHA256SUMS         checksums of the closed segments (segments.csv) and
#                      every sidecar, written at stop and again after a later
#                      privacy entry; a segment left open by an encoder crash
#                      is not in it and is never staged
#
# Encoding for distribution happens elsewhere; this is the master.
set -eu
cmd="${1:-}"; id="${2:-}"
case "$id" in ''|.|..|*[!A-Za-z0-9._-]*) echo "client-capture: a stream id holds letters, digits, dot, dash and underscore only, and is not . or .." >&2; exit 64 ;; esac
dir="/evidence/capture/$id"
fps="${CAPTURE_FPS:-30}"
size="${CAPTURE_SIZE:-1920x1080}"
qp="${CAPTURE_QP:-20}"
segment="${CAPTURE_SEGMENT:-600}"
encoder="${CAPTURE_ENCODER:-vaapi}"
node="${STAVKA_CLIENT_RENDER_NODE:-/dev/dri/renderD128}"
export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
for v in "$fps" "$qp" "$segment"; do case "$v" in ''|*[!0-9]*) echo "client-capture: CAPTURE_FPS, CAPTURE_QP and CAPTURE_SEGMENT are whole numbers" >&2; exit 64 ;; esac; done
[[ "$size" =~ ^[0-9]+x[0-9]+$ ]] || { echo "client-capture: CAPTURE_SIZE is WxH" >&2; exit 64; }

utc_ns() { date -u +%s%N; }
pidfile="$dir/ffmpeg.pid"
# The encoder of this stream: the pid in the pidfile is alive AND its command
# line writes this stream's segments. After an encoder crash or a container
# restart the pid may belong to another process, which is never signalled.
ours() {
  local pid
  [ -f "$pidfile" ] || return 1
  pid=$(cat "$pidfile"); [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  [ -r "/proc/$pid/cmdline" ] && tr '\0' ' ' < "/proc/$pid/cmdline" | grep -qF -- "$dir/seg-%05d.mkv"
}
recording() { ours; }
# The closed segments, from the muxer's segments.csv: one name per line,
# seg-00000.mkv, seg-00001.mkv, ... in order with none missing or repeated,
# each a nonempty file here. Every row must be complete, as the muxer writes it
# ("seg-NNNNN.mkv,%f,%f"), the last one too, with or without its final newline;
# a truncated or malformed row fails, as does a list with no row. game-client
# stage reads the list by the same rule. A segment the encoder was still
# writing when it ended is not in the list: it stays on disk, outside
# SHA256SUMS and staging, and is named in a warning.
row='^(seg-[0-9]{5}\.mkv),-?[0-9]+\.[0-9]{6},-?[0-9]+\.[0-9]{6}$'
closed_segments() {
  local line name i=0 f
  [ -s "$dir/segments.csv" ] || { echo "client-capture: $id has no closed segment (segments.csv is empty or missing)" >&2; return 70; }
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ $row ]] \
      || { echo "client-capture: segments.csv of $id line $((i + 1)) is not a complete row 'seg-NNNNN.mkv,start,end': '$line'" >&2; return 70; }
    name="${BASH_REMATCH[1]}"
    [ "$name" = "$(printf 'seg-%05d.mkv' "$i")" ] \
      || { echo "client-capture: segments.csv of $id line $((i + 1)) names '$name', expected $(printf 'seg-%05d.mkv' "$i")" >&2; return 70; }
    [ -f "$dir/$name" ] && [ ! -L "$dir/$name" ] && [ -s "$dir/$name" ] \
      || { echo "client-capture: $name of $id is listed as closed but is missing or empty" >&2; return 70; }
    echo "$name"; i=$((i + 1))
  done < "$dir/segments.csv"
  [ "$i" -gt 0 ] || { echo "client-capture: $id has no closed segment" >&2; return 70; }
  for f in "$dir"/seg-*.mkv; do
    [ -e "$f" ] || continue
    name=$(basename "$f")
    [[ "$name" =~ ^seg-([0-9]{5})\.mkv$ ]] && [ $((10#${BASH_REMATCH[1]})) -lt "$i" ] \
      || echo "client-capture: warning: $name of $id is not a closed segment (the encoder ended while writing it); it is left in place, outside SHA256SUMS and staging" >&2
  done
}
# SHA256SUMS over the closed segments and every sidecar of a stopped stream;
# fails, and leaves no SHA256SUMS (a stale one is removed first), when one is
# missing, empty or cannot be read.
sums() {
  local f missing="" segs
  rm -f "$dir/SHA256SUMS" "$dir/SHA256SUMS.tmp"
  segs=$(closed_segments) || { echo "client-capture: no SHA256SUMS for $id" >&2; return 70; }
  for f in segments.csv capture.json clock.csv privacy.json ffmpeg.log stop.txt; do
    [ -s "$dir/$f" ] || missing="$missing $f"
  done
  [ -z "$missing" ] || { echo "client-capture: $id lacks$missing; no SHA256SUMS" >&2; return 70; }
  # shellcheck disable=SC2086 # the names are checked: seg-NNNNN.mkv only
  ( cd "$dir" && sha256sum $segs segments.csv capture.json clock.csv privacy.json ffmpeg.log stop.txt > SHA256SUMS.tmp && mv SHA256SUMS.tmp SHA256SUMS ) \
    || { echo "client-capture: checksums of $id failed; no SHA256SUMS" >&2; rm -f "$dir/SHA256SUMS.tmp"; return 70; }
}
# privacy.json from privacy.tsv (from_utc, to_utc, area, reason; already checked).
privacy_json() {
  local from to area reason sep
  {
    printf '{\n  "stream_id": "%s",\n  "clock": "host UTC, the clock of clock.csv",\n  "area": "full = the whole frame; WxH+X+Y = a rectangle in source pixels",\n  "spans": [' "$id"
    sep=""
    while IFS=$'\t' read -r from to area reason; do
      printf '%s\n    { "from_utc": "%s", "to_utc": "%s", "area": "%s", "reason": "%s" }' "$sep" "$from" "$to" "$area" "$reason"
      sep=","
    done < "$dir/privacy.tsv"
    printf '\n  ]\n}\n'
  } > "$dir/privacy.json"
}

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
    case "$encoder" in
      vaapi)
        [ -e "$node" ] || { echo "client-capture: no $node; use CAPTURE_ENCODER=x264" >&2; exit 69; }
        input_hw=(-vaapi_device "$node")
        video=(-vf "format=nv12,hwupload" -c:v h264_vaapi -qp "$qp")
        codec="h264_vaapi"; quality="qp $qp" ;;
      x264)
        input_hw=()
        video=(-vf "format=yuv420p" -c:v libx264 -preset veryfast -crf "$qp")
        codec="libx264 veryfast"; quality="crf $qp" ;;
      *) echo "client-capture: CAPTURE_ENCODER is vaapi or x264" >&2; exit 64 ;;
    esac
    mkdir -p "$dir"
    : > "$dir/privacy.tsv"; privacy_json
    fifo="$dir/.progress"; mkfifo "$fifo"
    # clock.csv: one line per progress block, stamped with the host clock when
    # the block ends (ffmpeg writes progress=continue last).
    ( echo "host_utc_ns,frame,out_time_us"
      frame=""; out=""
      while IFS='=' read -r k v; do
        case "$k" in
          frame) frame="$v" ;;
          out_time_us) out="$v" ;;
          progress) echo "$(utc_ns),$frame,$out" ;;
        esac
      done < "$fifo" ) > "$dir/clock.csv" &
    start_ns=$(utc_ns)
    ffmpeg -hide_banner -nostdin -loglevel info -stats_period 10 -progress "$fifo" \
      "${input_hw[@]}" \
      -thread_queue_size 1024 -f x11grab -framerate "$fps" -video_size "$size" -draw_mouse 0 -i "${DISPLAY:-:1}+0,0" \
      -thread_queue_size 1024 -f pulse -sample_rate 48000 -channels 2 -i game.monitor \
      -map 0:v -map 1:a \
      "${video[@]}" -fps_mode cfr -r "$fps" -g $((fps * 2)) -bf 0 \
      -c:a flac -ar 48000 -ac 2 \
      -f segment -segment_time "$segment" -segment_format matroska -reset_timestamps 0 \
      -segment_list "$dir/segments.csv" -segment_list_type csv \
      "$dir/seg-%05d.mkv" > "$dir/ffmpeg.log" 2>&1 &
    echo $! > "$pidfile"
    cat > "$dir/capture.json" <<JSON
{
  "stream_id": "$id",
  "role": "$role",
  "clock_source": "game host system clock (date -u); the container shares its kernel clock",
  "encoder_start_host_utc_ns": $start_ns,
  "pts0_method": "min over clock.csv of host_utc_ns - 1000 * out_time_us (each tick is stamped after ffmpeg wrote it, so the smallest is the closest)",
  "picture": { "source": "x11grab ${DISPLAY:-:1}", "size": "$size", "fps": $fps, "cfr": true, "codec": "$codec", "quality": "$quality", "gop": $((fps * 2)), "bframes": 0 },
  "audio": { "source": "pulse game.monitor (game-only null sink; no microphone, no voice chat input)", "rate": 48000, "channels": 2, "codec": "flac" },
  "segments": { "muxer": "segment", "format": "matroska", "seconds": $segment, "reset_timestamps": false }
}
JSON
    sleep 3
    recording || { echo "client-capture: ffmpeg exited" >&2; tail -20 "$dir/ffmpeg.log" >&2; exit 70; }
    echo "client-capture: recording $id into $dir ($codec)"
    ;;
  stop)
    [ -f "$pidfile" ] || { echo "client-capture: $id is not recording" >&2; exit 65; }
    if ours; then
      pid=$(cat "$pidfile")
      # SIGINT lets ffmpeg close the open segment cleanly.
      kill -INT "$pid" 2>/dev/null || true
      for _ in $(seq 1 100); do ours || break; sleep 0.2; done
      ours && { echo "client-capture: ffmpeg did not stop" >&2; exit 70; }
    else
      # The encoder is gone (crash, container restart): close the stream as it
      # is, signal nothing. A new recording takes a new stream id, same role.
      echo "client-capture: the encoder of $id had already exited; closing the stream; see ffmpeg.log" >&2
    fi
    stop_ns=$(utc_ns)
    rm -f "$pidfile" "$dir/.progress"
    echo "stop_host_utc_ns=$stop_ns" >> "$dir/stop.txt"
    pts0=""
    while IFS=, read -r host _ out; do
      [[ "$host" =~ ^[0-9]+$ && "$out" =~ ^[0-9]+$ ]] || continue
      t=$((host - out * 1000))
      if [ -z "$pts0" ] || [ "$t" -lt "$pts0" ]; then pts0=$t; fi
    done < "$dir/clock.csv"
    sed -i "s/^  \"pts0_method\"/  \"pts0_host_utc_ns\": ${pts0:-null},\n  \"stop_host_utc_ns\": $stop_ns,\n  \"pts0_method\"/" "$dir/capture.json"
    sums || exit 70
    echo "client-capture: stopped $id; $(closed_segments 2>/dev/null | wc -l) closed segment(s); pts0_host_utc_ns ${pts0:-unknown}"
    ;;
  status)
    if recording; then echo "recording"; tail -n 1 "$dir/clock.csv"; else echo "stopped"; fi
    ;;
  privacy)
    [ -d "$dir" ] || { echo "client-capture: no stream $id" >&2; exit 65; }
    from="${3:-}"; to="${4:-}"; area="${5:-}"; reason="${6:-}"
    utc='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$'
    [[ "$from" =~ $utc && "$to" =~ $utc ]] || { echo "client-capture: from and to are UTC like 2026-12-16T09:03:00Z" >&2; exit 64; }
    [[ "$area" == full || "$area" =~ ^[0-9]+x[0-9]+\+[0-9]+\+[0-9]+$ ]] || { echo "client-capture: area is full or WxH+X+Y" >&2; exit 64; }
    [[ "$reason" =~ ^[A-Za-z0-9\ .,:/_-]{1,200}$ ]] || { echo "client-capture: a reason is plain text: letters, digits, space and .,:/_-" >&2; exit 64; }
    printf '%s\t%s\t%s\t%s\n' "$from" "$to" "$area" "$reason" >> "$dir/privacy.tsv"
    privacy_json
    recording || sums || exit 70
    echo "client-capture: $id hides $area from $from to $to"
    ;;
  *) echo "usage: client-capture start <stream-id> [role] | stop <stream-id> | status <stream-id> | privacy <stream-id> <from-utc> <to-utc> <full|WxH+X+Y> <reason>" >&2; exit 64 ;;
esac
