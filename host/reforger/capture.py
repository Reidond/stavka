"""Check-only capture endpoint and scripted commander.

Runs inside a throwaway `reforger-test` container that has no network
(`--network none`). The entrypoint maps the addon's pinned origin,
`stavka.sands.red`, to 127.0.0.1 and trusts a certificate generated for that
one container, so the shipped addon runs unmodified, its origin pin stays
intact, and nothing can reach the real backend.

Every request body is written byte for byte to the capture directory together
with an index of method, path, media type and header *names* (never values).
Replies follow protocol v1 as decoded by StavkaWire.c.

    uv run --script capture.py --out DIR --cert FILE --key FILE
                               [--plan tour|load] [--ticks N] [--groups N]
"""
import argparse
import hashlib
import http.server
import json
import os
import ssl
import threading
import time

ORIGIN = (2059.0, 0.0, 2047.0)  # open ground on Arland, as used by StavkaSmoke


class Commander:
    """Deterministic replies; the plan is a function of the tick number."""

    def __init__(self, args):
        self.args = args
        self.lock = threading.Lock()
        self.index = []
        self.counts = {}
        self.started = time.time()
        self.last_groups = 0
        self.done = False

    # -- scripted orders ---------------------------------------------------
    def tour(self, tick):
        x, y, z = ORIGIN
        group = "g-capture-spawn"
        plan = {
            0: [("capture-spawn", "spawn_group", {"template": "infantry_squad", "position": [x, y, z]})],
            10: [("capture-move", "move_group", {"group_id": group, "destination": [x + 60, y, z]})],
            16: [("capture-objective", "set_objective",
                  {"objective_id": "capture-obj", "action": "create", "position": [x + 120, y, z], "status": "enemy"})],
            20: [("capture-defend", "defend_group", {"group_id": group, "position": [x + 60, y, z], "radius": 30})],
            24: [("capture-patrol", "patrol_group", {"group_id": group, "position": [x + 60, y, z], "radius": 50})],
            28: [("capture-unknown-group", "move_group", {"group_id": "g-does-not-exist", "destination": [x, y, z]}),
                 ("capture-bad-template", "spawn_group", {"template": "no_such_template", "position": [x, y, z]})],
            32: [("capture-attack", "attack_group", {"group_id": group, "destination": [x + 100, y, z + 40]})],
            36: [("capture-despawn", "despawn_group", {"group_id": group})],
        }
        return plan.get(tick, [])

    def load(self, tick):
        # One squad per tick in a 60 m grid, then send everyone on a sweep so
        # pathfinding and movement are part of the measured load.
        x, y, z = ORIGIN
        n = self.args.groups
        if tick < n:
            return [(f"load-spawn-{tick}", "spawn_group",
                     {"template": "infantry_squad", "position": [x + 60 * (tick % 6), y, z + 60 * (tick // 6)]})]
        if tick == n + 15:
            return [(f"load-sweep-{i}", "sweep_group",
                     {"group_id": f"g-load-spawn-{i}", "destination": [x + 300, y, z + 60 * (i // 6)]})
                    for i in range(n)]
        return []

    def commands(self, tick):
        chosen = self.load(tick) if self.args.plan == "load" else self.tour(tick)
        return [{"command_id": cid, "type": kind, "params": params} for cid, kind, params in chosen]

    # -- request handling --------------------------------------------------
    def record(self, handler, body):
        path = handler.path
        name = path.strip("/").replace("/", "-") or "root"
        with self.lock:
            number = self.counts.get(name, 0)
            self.counts[name] = number + 1
            sequence = len(self.index)
        parsed = None
        try:
            parsed = json.loads(body)
        except ValueError:
            pass
        label = name
        if name == "api-tick" and isinstance(parsed, dict):
            label = f"api-tick-{int(parsed.get('tick_id', number)):04d}-{parsed.get('type', 'unknown')}"
        filename = f"{sequence:04d}-{label}.json"
        keep = self.args.plan != "load" or name != "api-tick" or number < 3
        if keep:
            with open(os.path.join(self.args.out, filename), "wb") as handle:
                handle.write(body)
        entry = {
            "sequence": sequence,
            "file": filename if keep else None,
            "method": handler.command,
            "path": path,
            "http_version": handler.request_version,
            "content_type": handler.headers.get("Content-Type"),
            "content_length_header": handler.headers.get("Content-Length"),
            "transfer_encoding": handler.headers.get("Transfer-Encoding"),
            "expect": handler.headers.get("Expect"),
            "accept": handler.headers.get("Accept"),
            "user_agent": handler.headers.get("User-Agent"),
            "body_bytes": len(body),
            "header_names": sorted(k for k in handler.headers.keys()),
            "sha256": hashlib.sha256(body).hexdigest(),
            "valid_json": parsed is not None,
            "elapsed_ms": int((time.time() - self.started) * 1000),
        }
        with self.lock:
            self.index.append(entry)
            with open(os.path.join(self.args.out, "index.json"), "w", encoding="utf-8") as handle:
                json.dump(self.index, handle, indent=1)
        return parsed

    def reply(self, handler, parsed):
        path = handler.path
        if not isinstance(parsed, dict):
            return 400, {"error": {"code": "INVALID_REQUEST"}}
        if path == "/api/connect":
            return 200, {"protocol_version": 1, "accepted": True, "request_full_snapshot": True, "tick_rate_hint": 1000}
        if path in ("/api/map", "/api/disconnect"):
            return 200, {"protocol_version": 1, "accepted": True}
        if path == "/api/tick":
            tick = int(parsed.get("tick_id", -1))
            snapshot = parsed.get("snapshot") or {}
            if "friendly_groups" in snapshot:
                self.last_groups = len(snapshot["friendly_groups"])
            body = {
                "protocol_version": 1,
                "tick_id": tick,
                "tick_rate_hint": 1000,
                # Ask for one extra full snapshot mid-run so both shapes repeat.
                "request_full_snapshot": self.args.plan == "tour" and tick == 12,
                "config_updates": {"full_snapshot_interval": 12} if tick == 0 else {},
                "commander_status": {
                    "mode": "rule", "connected": True, "decision_pending": False,
                    "active_groups": self.last_groups, "doctrine": "balanced",
                },
                "commands": self.commands(tick),
            }
            if tick >= self.args.ticks and not self.done:
                self.done = True
                with open(os.path.join(os.path.dirname(self.args.out), "capture-done.json"), "w", encoding="utf-8") as handle:
                    json.dump({"complete": True, "plan": self.args.plan, "ticks": tick,
                               "requests": dict(self.counts), "groups_last_full_snapshot": self.last_groups}, handle)
            return 200, body
        return 404, {"error": {"code": "NOT_FOUND"}}


def make_handler(commander):
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self):
            body = self.read_body()
            parsed = commander.record(self, body)
            status, payload = commander.reply(self, parsed)
            data = json.dumps(payload, separators=(",", ":")).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def read_body(self):
            # The 1.9 engine posts with `Transfer-Encoding: chunked` and
            # `Expect: 100-continue` and sends no Content-Length.
            if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
                body = b""
                while True:
                    size = int(self.rfile.readline().split(b";")[0].strip() or b"0", 16)
                    if size == 0:
                        while self.rfile.readline().strip():
                            pass
                        return body
                    body += self.rfile.read(size)
                    self.rfile.readline()
            length = int(self.headers.get("Content-Length") or 0)
            return self.rfile.read(length) if length else b""

        do_GET = do_POST

        def log_message(self, *_):
            pass

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--cert", required=True)
    parser.add_argument("--key", required=True)
    parser.add_argument("--plan", choices=("tour", "load"), default="tour")
    parser.add_argument("--ticks", type=int, default=40)
    parser.add_argument("--groups", type=int, default=4)
    parser.add_argument("--port", type=int, default=443)
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(Commander(args)))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(args.cert, args.key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    with open(os.path.join(os.path.dirname(args.out), "capture-ready"), "w", encoding="utf-8") as handle:
        handle.write("ready\n")
    server.serve_forever()


if __name__ == "__main__":
    main()
