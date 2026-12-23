#!/bin/bash
# client-gpu-check: prove that the display renders on the GPU, at its own rate,
# before Steam is involved. Prints the Vulkan and OpenGL devices as the
# display's clients see them, runs vkcube for 600 frames, which waits for the
# display at every one, and takes a screenshot while it runs. Fails when there
# is no hardware Vulkan device.
set -eu
echo "== Vulkan devices"
vulkaninfo --summary 2>/dev/null | grep -E 'deviceName|deviceType|driverName|driverInfo|apiVersion' \
  || { echo "client-gpu-check: vulkaninfo found no device" >&2; exit 1; }
echo "== OpenGL on $DISPLAY"
glxinfo -B 2>/dev/null | grep -E 'OpenGL renderer|direct rendering|Accelerated' || true
echo "== vkcube, 600 frames"
start=$(date +%s.%N)
vkcube --wsi xcb --c 600 >/tmp/vkcube.log 2>&1 &
cube=$!
sleep 1.5
kill -0 "$cube" 2>/dev/null && client-shot gpu-check
wait "$cube" || { cat /tmp/vkcube.log >&2; echo "client-gpu-check: vkcube failed" >&2; exit 1; }
grep -E 'Selected GPU' /tmp/vkcube.log || true
echo "vkcube: 600 frames in $(echo "$(date +%s.%N) - $start" | bc) s"
if vulkaninfo --summary 2>/dev/null | grep -Eq 'deviceType += PHYSICAL_DEVICE_TYPE_(DISCRETE|INTEGRATED)_GPU'; then
  echo "client-gpu-check: ok"
else
  echo "client-gpu-check: no hardware Vulkan device" >&2
  exit 1
fi
