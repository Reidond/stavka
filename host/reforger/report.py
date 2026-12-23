"""Build the single check result document from one run directory.

Runs inside the reforger image (standard library only):
    uv run --script /opt/stavka/report.py /run/stavka
Reads out/meta.env written by check.sh, the server logs under profile/logs
and the smoke artifacts under profile/. Prints one JSON document.

The document is what host/bin/mod-check prints. Its top-level `status`,
`message`, `source_hash`, `game_version`, `diagnostics`, `assertions` and
`timings` are the fields the host agent reads from /result/result.json, so one
document serves both callers.

Three values are left as placeholders for whoever ends the run: the
`collect_teardown` and `total` timings and `container_removed`.
"""
import glob
import json
import os
import re
import sys

# SCRIPT    (E): @"Scripts/Game/Stavka/StavkaRuntime.c,212": Unknown type 'Foo'
DIAGNOSTIC = re.compile(
    r'SCRIPT\s+\((?P<sev>[EW])\):\s*@"(?P<file>[^"]+?),(?P<line>\d+)":\s*(?P<msg>.*\S)'
)
VERSION = re.compile(r"Creating game instance\([^)]*\), version (\d+\.\d+\.\d+\.\d+)")
STATS = re.compile(
    r"FPS: (?P<fps>[\d.]+), frame time \(avg: (?P<avg>[\d.]+) ms, min: (?P<min>[\d.]+) ms, max: (?P<max>[\d.]+) ms"
    r".*?Mem: (?P<mem>\d+) kB, Player: (?P<players>\d+), AI: (?P<ai>\d+), AIChar: (?P<aichar>\d+)"
)
SKIP = re.compile(r"\[StavkaSmoke\] SKIP (.*\S)")
CHECK = re.compile(r"\[StavkaSmoke\] (PASS|FAIL) (.*\S)")
STAMP = re.compile(r"^\s*(\d\d):(\d\d):(\d\d)\.(\d\d\d)\s")
ERROR_LINE = re.compile(r"\((E)\):\s*(.*\S)")

# The addon's own record of the fight (StavkaOpposition.c, StavkaGroups.c).
PATROL = re.compile(r"\[Stavka\] Opposition: (\w+) patrol of (\d+) at (\S+), (-?\d+) m from")
PATROL_LOSS = re.compile(r"\[Stavka\] Opposition: patrol at (\S+) (?:destroyed \()?(\d+) -> (\d+)")
PATROL_MORE = re.compile(r"\[Stavka\] Opposition: patrol at (\S+) now (\d+) \(was (\d+)\)")
PATROL_GONE = re.compile(r"\[Stavka\] Opposition: patrol at (\S+) withdrawn by the engine with (\d+) alive")
OPPOSITION_ON = re.compile(r"\[Stavka\] Opposition: on\..*?(\d+) patrol points, (\d+) with a group")
UNDER_FIRE = re.compile(r"\[Stavka\] Opposition: (\S+) is under fire")
OWNER = re.compile(r"\[Stavka\] Base (\S+): owner (\w+) -> (\w+)\.")
ATTACK_ORDER = re.compile(r"\[Stavka\] Order combat-attack-")


def seconds(line):
    match = STAMP.search(line)
    if not match:
        return None
    hours, minutes, secs, millis = (int(part) for part in match.groups())
    return hours * 3600 + minutes * 60 + secs + millis / 1000


def combat_log(lines):
    """What the server log says of the enemy: the engine's patrols, their
    losses, and when things happened, in seconds after the first attack order."""
    start = None
    patrols, losses, withdrawn, under_fire, owners = [], [], [], [], []
    points = None
    arrived_later = 0

    def since(line):
        at = seconds(line)
        if at is None or start is None:
            return None
        # The log's clock is the time of day; a run does not last a day.
        return round((at - start) % 86400, 1)

    for line in lines:
        if start is None and ATTACK_ORDER.search(line):
            start = seconds(line)
        match = OPPOSITION_ON.search(line)
        if match:
            points = {"patrol_points": int(match[1]), "with_a_group_at_start": int(match[2])}
        match = PATROL.search(line)
        if match:
            patrols.append({"faction": match[1], "strength": int(match[2]), "at": match[3],
                            "metres_from_nearest_squad": int(match[4]), "seconds_from_attack_order": since(line)})
        match = PATROL_MORE.search(line)
        if match:
            arrived_later += int(match[2]) - int(match[3])
        match = PATROL_LOSS.search(line)
        if match:
            losses.append({"at": match[1], "from": int(match[2]), "to": int(match[3]),
                           "seconds_from_attack_order": since(line)})
        match = PATROL_GONE.search(line)
        if match:
            withdrawn.append({"at": match[1], "alive": int(match[2]), "seconds_from_attack_order": since(line)})
        match = UNDER_FIRE.search(line)
        if match:
            under_fire.append({"group": match[1], "seconds_from_attack_order": since(line)})
        match = OWNER.search(line)
        if match:
            owners.append({"base": match[1], "from": match[2], "to": match[3], "seconds_from_attack_order": since(line)})
    return {
        "opposition": points,
        "patrols": patrols,
        "members_seen": sum(p["strength"] for p in patrols) + arrived_later,
        "members_lost": sum(l["from"] - l["to"] for l in losses),
        "losses": losses,
        "patrols_destroyed": sum(1 for l in losses if l["to"] == 0),
        "withdrawn_by_engine": withdrawn,
        "squads_under_fire": under_fire,
        "owner_changes": owners,
    }


def read_meta(path):
    meta = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            key, _, value = line.rstrip("\n").partition("=")
            meta[key] = value
    return meta


def read_text(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return ""


def read_json(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def span(later, earlier):
    later, earlier = int(later or 0), int(earlier or 0)
    if later <= 0 or earlier <= 0:
        return None
    return max(0, later - earlier)


def main(run_dir):
    meta = read_meta(os.path.join(run_dir, "out", "meta.env"))
    # -profile /profile: logs land in /profile/logs, $profile: is /profile/profile.
    log_dirs = sorted(glob.glob(os.path.join(run_dir, "profile", "logs", "*")))
    profile = os.path.join(run_dir, "profile", "profile")
    console = "".join(read_text(os.path.join(d, "console.log")) for d in log_dirs)
    if not console:
        console = read_text(os.path.join(run_dir, "out", "container.log"))
    lines = console.splitlines()

    diagnostics, seen = [], set()
    for line in lines:
        match = DIAGNOSTIC.search(line)
        if not match:
            continue
        record = {
            "severity": "error" if match["sev"] == "E" else "warning",
            "file": match["file"],
            "line": int(match["line"]),
            "message": match["msg"],
        }
        key = (record["severity"], record["file"], record["line"], record["message"])
        if key not in seen:
            seen.add(key)
            diagnostics.append(record)
    # Mark the addons' own files: an error there usually cascades into base files.
    addon_dir = meta.get("addon_dir") or os.path.join(run_dir, "addons", "Stavka")
    tools_dir = meta.get("tools_dir")
    own_dirs = [d for d in (addon_dir, tools_dir) if d]
    for record in diagnostics:
        record["addon"] = any(os.path.isfile(os.path.join(d, record["file"])) for d in own_dirs)
    own = [d for d in diagnostics if d["addon"]]
    errors = sorted((d for d in diagnostics if d["severity"] == "error"), key=lambda d: not d["addon"])

    version = None
    for line in lines:
        match = VERSION.search(line)
        if match:
            version = match.group(1)
            break

    assertions = [
        {"label": m.group(2), "passed": m.group(1) == "PASS"}
        for m in (CHECK.search(line) for line in lines)
        if m
    ]
    scenario = meta.get("scenario", "smoke")
    outcome = meta.get("outcome", "timeout")
    smoke_result = read_json(os.path.join(profile, "stavka-smoke-result.json"))
    load_result = None
    samples = [m.groupdict() for m in (STATS.search(line) for line in lines) if m]
    if scenario == "stats" and samples:
        peak = max(int(s["aichar"]) for s in samples)
        # Steady state: samples taken with every spawned character alive.
        steady = [s for s in samples if int(s["aichar"]) == peak] or samples
        fps = [float(s["fps"]) for s in steady]
        load_result = {
            "source": "server -logStats 5000, -maxFPS 1000",
            "samples": len(samples),
            "steady_samples": len(steady),
            "ai_characters": peak,
            "ai_agents": max(int(s["ai"]) for s in samples),
            "fps_min": min(fps),
            "fps_mean": round(sum(fps) / len(fps), 1),
            "fps_max": max(fps),
            "frame_ms_max": max(float(s["max"]) for s in steady),
            "memory_kb_max": max(int(s["mem"]) for s in samples),
        }
    capture_done = read_json(os.path.join(run_dir, "out", "capture-done.json"))
    if smoke_result and smoke_result.get("engine_version"):
        version = smoke_result["engine_version"]

    status, reason = "failed", outcome
    message = None
    if outcome == "blocked":
        # The check stopped before it started a server.
        status, reason = "blocked", meta.get("blocked_reason") or "blocked"
        message = meta.get("blocked_message") or None
    elif outcome == "compile_error" or errors:
        status, reason = "failed", "compile_error"
    elif outcome == "timeout":
        status = "timeout"
        if not int(meta.get("t_compiled") or 0):
            reason = "timeout_start_compile"
        elif not int(meta.get("t_world") or 0):
            reason = "timeout_world_load"
        else:
            reason = "timeout_scenario"
    elif outcome == "server_exited":
        status, reason = "failed", "server_exited"
    elif scenario == "compile":
        status, reason = "passed", "compiled"
    elif scenario in ("smoke", "chain"):
        ok = bool(smoke_result) and smoke_result.get("passed") is True
        ok = ok and smoke_result.get("run_id") == meta.get("run_id")
        ok = ok and smoke_result.get("source_hash") == meta.get("source_hash")
        ok = ok and all(a["passed"] for a in assertions) and bool(assertions)
        status, reason = ("passed", "smoke_passed") if ok else ("failed", "smoke_failed")
    elif scenario == "capture":
        ok = bool(capture_done) and capture_done.get("complete") is True
        status, reason = ("passed", "captured") if ok else ("failed", "capture_incomplete")
    elif scenario == "seize":
        ok = bool(capture_done) and capture_done.get("complete") is True
        status, reason = ("passed", "base_taken") if ok else ("failed", "base_not_taken")
    elif scenario == "combat":
        # A fight, not a victory: contacts in the tick bodies and a loss on
        # either side. Whether the base fell is stated, not required.
        fight = (capture_done or {}).get("combat") or {}
        enemy = combat_log(lines)
        contacts = (fight.get("contacts") or {}).get("distinct", 0)
        shots = (fight.get("friendly") or {}).get("members_lost", 0) + enemy["members_lost"]
        if not capture_done:
            status, reason = "failed", "capture_incomplete"
        elif not enemy["patrols"]:
            status, reason = "failed", "no_enemy_appeared"
        elif contacts == 0:
            status, reason = "failed", "no_contact_reported"
        elif shots == 0:
            status, reason = "failed", "no_casualty_on_either_side"
        else:
            status, reason = "passed", "fought_base_taken" if fight.get("base_fell") else "fought_base_held_by_enemy"
    elif scenario == "stats":
        ok = bool(load_result) and bool(capture_done) and capture_done.get("complete") is True
        status, reason = ("passed", "measured") if ok else ("failed", "no_load_result")

    tail = []
    if status != "passed":
        for line in lines:
            match = ERROR_LINE.search(line)
            if match and not DIAGNOSTIC.search(line):
                tail.append(match.group(2)[:300])
        tail = tail[-15:]

    t_scenario_from = meta.get("t_world") if int(meta.get("t_world") or 0) else meta.get("t_compiled")
    game_version = version or meta.get("pinned_version") or None
    timings_ms = {
        "sync": int(meta.get("sync_ms") or 0),
        "prepare": span(meta.get("t_start"), meta.get("t0")),
        "start_compile": span(meta.get("t_compiled"), meta.get("t_start")),
        "world_load": span(meta.get("t_world"), meta.get("t_compiled")),
        "scenario": span(meta.get("t_done"), t_scenario_from),
        "collect_teardown": "__COLLECT_MS__",
        "total": "__TOTAL_MS__",
    }
    listed = ([d for d in errors if d["addon"]] or errors) + [d for d in own if d["severity"] != "error"]
    if message is None:
        message = reason
        if status == "failed" and reason == "compile_error" and listed:
            message = f"compile_error: {len([d for d in listed if d['severity'] == 'error'])} error(s), first in {listed[0]['file']}:{listed[0]['line']}"
        elif status == "failed" and reason == "smoke_failed":
            failed = [a["label"] for a in assertions if not a["passed"]]
            message = f"smoke_failed: {len(failed)} of {len(assertions)} assertion(s) failed"
    result = {
        "schema_version": 1,
        "tool": "mod-check",
        "run_id": meta.get("run_id"),
        "scenario": scenario,
        "status": status,
        "reason": reason,
        "message": message,
        "source_hash": meta.get("source_hash") or None,
        "game_version": game_version,
        "game": {
            "version": game_version,
            "version_source": "server_log" if version else "game.lock",
            "steam_app_id": 1874900,
            "steam_build_id": meta.get("build_id"),
            "pinned_build_id": meta.get("pinned_build") or None,
        },
        # A Workbench pack is addon.gproj, data.pak and resourceDatabase.rdb.
        "addon": {
            "guid": "6A4B4D6187F605E0",
            "loaded_from": "packed" if os.path.isfile(os.path.join(addon_dir, "data.pak")) else "loose_files",
        },
        # The development-only addon with the smoke runner; null when the
        # playable addon ran alone, as it ships.
        "acceptance_addon": {"guid": "FC679038AE413B23", "source_hash": meta.get("tools_hash") or None}
        if tools_dir
        else None,
        "timings_ms": timings_ms,
        # The same facts in the shape the host agent's contract carries.
        "timings": [{"step": step, "ms": ms} for step, ms in timings_ms.items() if ms is not None],
        "diagnostics": [
            {"file": d["file"], "line": d["line"], "message": f"{d['severity']}: {d['message']}"}
            for d in listed
        ],
        "assertions": [{"name": a["label"], "passed": a["passed"], "message": None} for a in assertions],
        "compile": {
            "ok": not errors and bool(int(meta.get("t_compiled") or 0)) and outcome != "compile_error",
            # An error in the addon cascades into unrelated base-game files;
            # when the addon has errors of its own, only those are listed.
            "diagnostics": listed,
            "cascade_errors_omitted": sum(1 for d in errors if not d["addon"])
            if any(d["addon"] for d in errors)
            else 0,
        },
        "smoke": None,
        "server": {
            "exit_code": int(meta.get("exit_code") or -1),
            "errors": tail,
        },
        "container_removed": "__CONTAINER_REMOVED__",
        "artifacts": {
            "run_dir": meta.get("run_dir") or None,
            "files": sorted(
                os.path.relpath(p, run_dir)
                for p in glob.glob(os.path.join(profile, "stavka-*.json"))
                + glob.glob(os.path.join(run_dir, "out", "captures", "*"))
            ),
        },
    }
    if scenario in ("smoke", "chain"):
        result["smoke"] = {
            "passed": bool(smoke_result and smoke_result.get("passed")),
            "phase": (smoke_result or {}).get("phase"),
            "deliberate_failure": meta.get("deliberate_fail") == "1",
            "assertions_passed": sum(1 for a in assertions if a["passed"]),
            "assertions_failed": [a["label"] for a in assertions if not a["passed"]],
            "assertions_skipped": [m.group(1) for m in (SKIP.search(line) for line in lines) if m],
        }
    if load_result:
        result["load"] = load_result
    if capture_done:
        result["capture"] = capture_done
    if scenario == "combat":
        fight = (capture_done or {}).get("combat") or {}
        enemy = combat_log(lines)
        friendly = fight.get("friendly") or {}
        # The one place to read the fight: the bodies' side and the log's side.
        result["combat"] = {
            "objective": fight.get("objective"),
            "base_fell": bool(fight.get("base_fell")),
            "seconds_from_attack_order_to_friendly": fight.get("seconds_from_attack_order_to_friendly"),
            "contacts_seen": (fight.get("contacts") or {}).get("distinct", 0),
            "first_contact": (fight.get("contacts") or {}).get("first"),
            "friendly_members_spawned": friendly.get("members_spawned", 0),
            "friendly_casualties": friendly.get("members_lost", 0),
            "friendly_squads_destroyed": len(friendly.get("squads_destroyed") or []),
            "enemy_members_seen": enemy["members_seen"],
            "enemy_casualties": enemy["members_lost"],
            "enemy_patrols_destroyed": enemy["patrols_destroyed"],
            "shots_exchanged": friendly.get("members_lost", 0) > 0 and enemy["members_lost"] > 0,
            # Where the squads gathered, the assaults, the withdrawals and the
            # orders that failed (the rules' side, `capture.py`).
            "plan": fight.get("plan"),
            "enemy": enemy,
        }
    text = json.dumps(result, indent=2)
    for placeholder in ("__COLLECT_MS__", "__TOTAL_MS__", "__CONTAINER_REMOVED__"):
        text = text.replace(f'"{placeholder}"', placeholder)
    print(text)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/run/stavka")
