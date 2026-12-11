#!/bin/bash
# client-shot [name]: one PNG of the whole display, written to
# /evidence/<UTC time>[-name].png; prints the file's path.
set -eu
name="${1:-}"
case "$name" in *[!A-Za-z0-9._-]*) echo "client-shot: a name holds letters, digits, dot, dash and underscore only" >&2; exit 64 ;; esac
file="/evidence/$(date -u +%Y%m%dT%H%M%SZ)${name:+-$name}.png"
xwd -root -silent -display "${DISPLAY:-:1}" | magick xwd:- "png:$file"
echo "$file"
