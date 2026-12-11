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
                               [--plan tour|load|seize|combat] [--ticks N] [--groups N]

The `seize` plan reads the campaign's bases from the snapshots: it spawns two
squads beside the enemy base nearest the commander's headquarters, orders
them to attack it and ends a few ticks after that base is reported `friendly`,
or at the tick limit with `complete: false`.

The `combat` plan is the same attack with the opposition on (the profile's
`opposition`, which only this plan turns on): the squads are spawned 150 m
out, the engine's patrols at the base wake, and the plan keeps the attack
going, with a fresh squad for each one destroyed, until the base is `friendly`
or the tick limit. Its summary says what the tick bodies carried: contacts,
the squads' losses, receipts and when the base fell.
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
        # The combat plan: what the tick bodies said about the fight.
        self.groups = {}
        self.peak = {}
        self.destroyed = []
        self.contacts = {}
        self.contact_ticks = 0
        self.first_contact = None
        self.max_contacts = 0
        self.confidences = set()
        self.max_age = 0.0
        self.expired = set()
        self.events = {}
        self.receipts = {}
        self.attackers = {}
        self.attack_orders = 0
        self.reinforcements = 0
        self.first_loss = None
        self.contested_tick = None
        self.type_counts = {}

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


    def combat(self, tick, parsed):
        snapshot = parsed.get("snapshot") or {}
        changes = parsed.get("changes") or {}
        now = time.time()
        for objective in snapshot.get("objectives", []) + changes.get("objectives_upserted", []):
            self.objectives[objective["id"]] = objective
        # The squads as the bodies give them: a full snapshot states all of
        # them, a delta the changed ones and the ones that are gone.
        if "friendly_groups" in snapshot:
            listed = {g["id"] for g in snapshot["friendly_groups"]}
            for missing in [g for g in self.groups if g not in listed]:
                self.lose(missing, tick, now)
        for group in snapshot.get("friendly_groups", []) + changes.get("groups_upserted", []):
            self.groups[group["id"]] = group
            self.peak[group["id"]] = max(self.peak.get(group["id"], 0), group["strength"]["max"])
            if group["strength"]["current"] < group["strength"]["max"] and self.first_loss is None:
                self.first_loss = {"tick": tick, "seconds_from_attack_order": self.since_attack(now)}
        for gone in changes.get("groups_destroyed", []):
            self.lose(gone, tick, now)
        contacts = snapshot.get("known_enemies", []) + changes.get("known_enemies_upserted", [])
        if contacts:
            self.contact_ticks += 1
            self.max_contacts = max(self.max_contacts, len(contacts))
            if self.first_contact is None:
                self.first_contact = {"tick": tick, "seconds_from_attack_order": self.since_attack(now),
                                      "seconds_from_start": round(now - self.started, 1)}
        for contact in contacts:
            self.contacts[contact["id"]] = contact
            self.confidences.add(contact["confidence"])
            self.max_age = max(self.max_age, contact["age_seconds"])
            self.type_counts[contact["type"]] = self.type_counts.get(contact["type"], 0) + 1
        self.expired |= set(changes.get("known_enemies_expired", []))
        for event in parsed.get("events", []):
            self.events[event["id"]] = event["type"]
        for receipt in parsed.get("command_results", []):
            key = receipt["status"]
            if receipt["status"] == "failed" and receipt.get("reason"):
                key += ":" + receipt["reason"]
            history = self.receipts.setdefault(receipt["command_id"], [])
            if not history or history[-1] != key:
                history.append(key)

        orders = []
        if self.target is None and self.objectives:
            held = [o for o in self.objectives.values() if o["status"] == "friendly"]
            said = [o for o in self.objectives.values() if o["status"] != "friendly" and "capturable" in o]
            others = [o for o in said if o["capturable"]]
            if said:
                self.capturable = {o["id"]: o["capturable"] for o in said}
            if held and others:
                home = held[0]["position"]
                nearest = min(others, key=lambda o: (o["position"][0] - home[0]) ** 2 + (o["position"][2] - home[2]) ** 2)
                self.target, self.target_from = nearest["id"], nearest["status"]
                x, y, z = nearest["position"]
                # Three squads 150 m out: two could not take a defended base
                # in eight minutes (run 20261211T120410Z-4749). Inside the distance at which the engine
                # wakes the base's patrols, outside the first exchange of fire.
                orders.append(("combat-spawn-a", "spawn_group", {"template": "infantry_squad", "position": [x + 150, y, z]}))
                orders.append(("combat-spawn-b", "spawn_group", {"template": "infantry_squad", "position": [x - 150, y, z]}))
                orders.append(("combat-spawn-c", "spawn_group", {"template": "infantry_squad", "position": [x, y, z + 150]}))
        if self.target is None:
            return orders
        target = self.objectives[self.target]
        if self.taken_tick is not None:
            return orders
        if target["status"] == "contested" and self.contested_tick is None:
            self.contested_tick = tick
        if 0 < target["capture_progress"] < 1:
            self.progress_seen.append(target["capture_progress"])
        if target["status"] == "friendly":
            self.taken_tick = tick
            self.taken_after_s = self.since_attack(now)
            return orders
        # Every squad that has finished spawning attacks, and attacks again
        # when its order ended without the base: at most four orders a squad.
        for command_id, history in list(self.receipts.items()):
            if not command_id.startswith("combat-spawn-") or history[-1] != "completed":
                continue
            group_id = "g-" + command_id
            state = self.attackers.setdefault(group_id, {"orders": 0, "open": None})
            if group_id not in self.groups:
                continue
            if state["open"] is not None:
                ended = self.receipts.get(state["open"], [])
                if not ended or ended[-1] == "accepted":
                    continue
            if state["orders"] >= 4:
                continue
            state["orders"] += 1
            state["open"] = f"combat-attack-{command_id[len('combat-spawn-'):]}-{state['orders']}"
            if self.attack_tick is None:
                self.attack_tick, self.attack_at = tick, now
            self.attack_orders += 1
            orders.append((state["open"], "attack_group", {"group_id": group_id, "destination": target["position"]}))
        # A squad destroyed is replaced while the reserve lasts, 150 m north
        # or south of the base: at most four replacements.
        resources = snapshot.get("resources") or changes.get("resources") or {}
        wanted = len(self.destroyed) - self.reinforcements
        if wanted > 0 and self.reinforcements < 4 and resources.get("manpower", 0) >= 6:
            self.reinforcements += 1
            x, y, z = target["position"]
            side = 150 if self.reinforcements % 2 else -150
            orders.append((f"combat-spawn-r{self.reinforcements}", "spawn_group",
                           {"template": "infantry_squad", "position": [x, y, z + side]}))
        return orders

    def since_attack(self, now):
        return None if self.attack_at is None else round(now - self.attack_at, 1)

    def lose(self, group_id, tick, now):
        last = self.groups.pop(group_id, None)
        if last is None:
            return
        self.destroyed.append({"group": group_id, "tick": tick, "seconds_from_attack_order": self.since_attack(now),
                               "last_strength": last["strength"]})

    def combat_summary(self):
        kinds = {}
        for kind in self.events.values():
            kinds[kind] = kinds.get(kind, 0) + 1
        lost = sum(self.peak.get(d["group"], 0) for d in self.destroyed)
        lost += sum(max(0, self.peak.get(g, 0) - state["strength"]["current"]) for g, state in self.groups.items())
        receipts = {c: h for c, h in sorted(self.receipts.items()) if c.startswith("combat-attack-")}
        target = self.objectives.get(self.target) if self.target else None
        return {
            "objective": self.target, "status_before": self.target_from,
            "status_at_end": target["status"] if target else None,
            "base_fell": self.taken_tick is not None,
            "attack_ordered_at_tick": self.attack_tick,
            "contested_at_tick": self.contested_tick,
            "friendly_at_tick": self.taken_tick,
            "seconds_from_attack_order_to_friendly": self.taken_after_s,
            "progress_values_seen": len(self.progress_seen),
            "capturable_when_chosen": self.capturable,
            "contacts": {
                "distinct": len(self.contacts), "ticks_with_contacts": self.contact_ticks,
                "most_in_one_tick": self.max_contacts, "first": self.first_contact,
                "confidences": sorted(self.confidences), "oldest_age_seconds": round(self.max_age, 1),
                "expired": len(self.expired), "types": self.type_counts,
            },
            "friendly": {
                "squads_spawned": len(self.peak), "members_spawned": sum(self.peak.values()),
                "members_lost": lost, "first_loss": self.first_loss,
                "squads_destroyed": self.destroyed, "reinforcements_ordered": self.reinforcements,
                "squads_at_end": {g: state["strength"] for g, state in sorted(self.groups.items())},
            },
            "events": kinds,
            "attack_orders": self.attack_orders,
            "attack_receipts": receipts,
        }

    def commands(self, tick, parsed=None):
        if self.args.plan == "seize":
            chosen = self.seize(tick, parsed or {})
        elif self.args.plan == "combat":
            chosen = self.combat(tick, parsed or {})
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
        if self.args.plan in ("seize", "combat"):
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
                "tick_rate_hint": 2000 if self.args.plan in ("seize", "combat") else 1000,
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
            if self.args.plan == "combat":
                # A few more ticks after the base fell; a fight that does not
                # take the base runs to the tick limit and is still a result.
                finished = finished or (self.taken_tick is not None and tick >= self.taken_tick + 6)
                summary["combat"] = self.combat_summary()
                summary["complete"] = len(self.contacts) > 0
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
    parser.add_argument("--plan", choices=("tour", "load", "seize", "combat"), default="tour")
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
