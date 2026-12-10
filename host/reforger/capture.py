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
                               [--plan tour|load|seize] [--ticks N] [--groups N]

The `seize` plan reads the campaign's bases from the snapshots: it spawns two
squads beside the enemy base nearest the commander's headquarters, orders
them to attack it and ends a few ticks after that base is reported `friendly`,
or at the tick limit with `complete: false`.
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
        # The seize plan: what the snapshots said about objectives so far.
        self.capturable = None
        self.objectives = {}
        self.target = None
        self.spawned = set()
        self.target_from = None
        self.attack_tick = None
        self.attack_at = None
        self.taken_tick = None
        self.taken_after_s = None
        self.progress_seen = []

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

    def seize(self, tick, parsed):
        snapshot = parsed.get("snapshot") or {}
        changes = parsed.get("changes") or {}
        for objective in snapshot.get("objectives", []) + changes.get("objectives_upserted", []):
            self.objectives[objective["id"]] = objective
        orders = []
        if self.target is None and self.objectives:
            held = [o for o in self.objectives.values() if o["status"] == "friendly"]
            others = [o for o in self.objectives.values() if o["status"] != "friendly"]
            # The addon says which bases can be taken once it has read
            # `report_capturable` in a reply, so from the second tick. An addon
            # that never says is given three ticks, then the nearest base.
            said = [o for o in others if "capturable" in o]
            if said:
                others = [o for o in said if o["capturable"]]
                self.capturable = {o["id"]: o["capturable"] for o in said}
            elif tick < 3:
                others = []
            if held and others:
                home = held[0]["position"]
                nearest = min(others, key=lambda o: (o["position"][0] - home[0]) ** 2 + (o["position"][2] - home[2]) ** 2)
                self.target, self.target_from = nearest["id"], nearest["status"]
                x, y, z = nearest["position"]
                # 75 m either side: outside the 50 m capture area, a short walk.
                orders.append(("seize-spawn-a", "spawn_group", {"template": "infantry_squad", "position": [x + 75, y, z]}))
                orders.append(("seize-spawn-b", "spawn_group", {"template": "infantry_squad", "position": [x - 75, y, z]}))
        if self.target is None:
            return orders
        target = self.objectives[self.target]
        ready = {r["command_id"] for r in parsed.get("command_results", []) if r["status"] == "completed"}
        self.spawned |= ready & {"seize-spawn-a", "seize-spawn-b"}
        if self.attack_tick is None and len(self.spawned) == 2:
            self.attack_tick, self.attack_at = tick, time.time()
            for name in ("a", "b"):
                orders.append((f"seize-attack-{name}", "attack_group",
                               {"group_id": f"g-seize-spawn-{name}", "destination": target["position"]}))
        if self.attack_tick is not None and self.taken_tick is None:
            if 0 < target["capture_progress"] < 1:
                self.progress_seen.append(target["capture_progress"])
            if target["status"] == "friendly":
                self.taken_tick, self.taken_after_s = tick, round(time.time() - self.attack_at, 1)
        return orders

    def commands(self, tick, parsed=None):
        if self.args.plan == "seize":
            chosen = self.seize(tick, parsed or {})
        else:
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

    def config_updates(self, tick):
        updates = {"full_snapshot_interval": 12} if tick == 0 else {}
        # As the Commander does on every reply; only the seize plan, so the
        # other plans keep recording the bodies an addon sends unasked.
        if self.args.plan == "seize":
            updates["report_capturable"] = True
        return updates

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
            commands = self.commands(tick, parsed)
            body = {
                "protocol_version": 1,
                "tick_id": tick,
                # Two seconds a tick on the seize plan: a capture takes about a minute.
                "tick_rate_hint": 2000 if self.args.plan == "seize" else 1000,
                # Ask for one extra full snapshot mid-run so both shapes repeat.
                "request_full_snapshot": self.args.plan == "tour" and tick == 12,
                "config_updates": self.config_updates(tick),
                "commander_status": {
                    "mode": "rule", "connected": True, "decision_pending": False,
                    "active_groups": self.last_groups, "doctrine": "balanced",
                },
                "commands": commands,
            }
            finished = tick >= self.args.ticks
            summary = {"complete": True, "plan": self.args.plan, "ticks": tick,
                       "requests": dict(self.counts), "groups_last_full_snapshot": self.last_groups}
            if self.args.plan == "seize":
                # A few more ticks after the base fell, so the receipts are in the capture.
                finished = finished or (self.taken_tick is not None and tick >= self.taken_tick + 4)
                summary["complete"] = self.taken_tick is not None
                summary["seize"] = {
                    "objective": self.target, "status_before": self.target_from,
                    "attack_ordered_at_tick": self.attack_tick, "friendly_at_tick": self.taken_tick,
                    "seconds_from_attack_order_to_friendly": self.taken_after_s,
                    "progress_values_seen": len(self.progress_seen),
                    # What the addon said when the target was chosen: base id -> capturable.
                    "capturable_when_chosen": self.capturable,
                }
            if finished and not self.done:
                self.done = True
                with open(os.path.join(os.path.dirname(self.args.out), "capture-done.json"), "w", encoding="utf-8") as handle:
                    json.dump(summary, handle)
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
    parser.add_argument("--plan", choices=("tour", "load", "seize"), default="tour")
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
