#!/usr/bin/env -S uv run --no-project --offline --no-python-downloads python
"""client-hand: the keyboard and mouse of the game client's display.

  client-hand serve SOCKET      make the devices and take orders on SOCKET
  client-hand act STEP...       carry out one list of steps, print what was done
  client-hand check STEP...     only read the steps; no display needed
  client-hand steps             the steps there are
  client-hand type              type one line of standard input, and say nothing
                                of what it was: for a person's own password

The devices are the compositor's own virtual keyboard and pointer
(zwp_virtual_keyboard_v1, zwlr_virtual_pointer_v1), so a key goes the way a
real one goes: compositor, Xwayland, Wine, game.

A caller connects to SOCKET and sends lines of JSON, {"steps": ["hold w 1500",
"click left"]}, one at a time, and gets one line back for each. All steps of a
line are read before the first one is carried out, so a mistake in the last
one moves nothing. One caller has the devices until it disconnects; another
one is refused meanwhile. Whatever a caller holds down is released when it
disconnects or dies, when a step fails, and after IDLE_S without an order.
"""

import json
import os
import re
import select
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

WIDTH, HEIGHT = 1920, 1080
MAX_STEPS = 200
MAX_MS = 60_000
MAX_BATCH_MS = 120_000
IDLE_S = 10
TICK_S = 1 / 120  # a smooth movement is this fine
PRESS_MS = 80  # the game misses a key or button that is not held

STEPS = """\
down KEY                 hold a key down until `up` or the end of the call
up KEY                   let it go
key KEY[+KEY...] [MS]    press together, hold MS (80), let go
hold KEY[+KEY...] MS     the same with a time you must give
text WORDS...            type (US layout)
move X Y [MS]            pointer to a place on the 1920x1080 display
turn DX DY [MS]          move the mouse by that much, smoothly over MS
click [BUTTON] [MS]      left, right or middle; held MS (80)
click BUTTON X Y [MS]    go there first
press BUTTON             hold a mouse button down until `release`
release BUTTON
wheel N                  N notches, down when positive
wait MS
settle MS [WITHIN] [X Y W H]   wait until the picture has not changed for MS;
                         fails after WITHIN ms (10000)
change [WITHIN] [X Y W H]      wait until the picture is not what it was;
                         fails after WITHIN ms (10000)"""

# evdev codes (linux/input-event-codes.h)
KEYS = {name: code for code, name in enumerate(
    "esc 1 2 3 4 5 6 7 8 9 0 minus equal backspace tab q w e r t y u i o p leftbrace rightbrace enter ctrl "
    "a s d f g h j k l semicolon apostrophe grave shift backslash z x c v b n m comma dot slash rightshift "
    "kpasterisk alt space capslock f1 f2 f3 f4 f5 f6 f7 f8 f9 f10".split(), start=1)}
KEYS |= {"numlock": 69, "scrolllock": 70, "kp7": 71, "kp8": 72, "kp9": 73, "kpminus": 74, "kp4": 75, "kp5": 76,
         "kp6": 77, "kpplus": 78, "kp1": 79, "kp2": 80, "kp3": 81, "kp0": 82, "kpdot": 83, "f11": 87, "f12": 88,
         "kpenter": 96, "rightctrl": 97, "kpslash": 98, "rightalt": 100, "home": 102, "up": 103, "pageup": 104,
         "left": 105, "right": 106, "end": 107, "down": 108, "pagedown": 109, "insert": 110, "delete": 111,
         "super": 125}
MODIFIERS = {"shift": 1, "rightshift": 1, "ctrl": 4, "rightctrl": 4, "alt": 8, "rightalt": 8, "super": 64}
BUTTONS = {"left": 0x110, "right": 0x111, "middle": 0x112}
PLAIN = dict(zip(" -=[];'`\\,./", "space minus equal leftbrace rightbrace semicolon apostrophe grave backslash "
                 "comma dot slash".split()))
SHIFTED = dict(zip('!@#$%^&*()_+{}:"~|<>?', "1 2 3 4 5 6 7 8 9 0 minus equal leftbrace rightbrace semicolon "
                   "apostrophe grave backslash comma dot slash".split()))


class Refused(Exception):
    """A step that cannot be read; nothing was done."""


class Failed(Exception):
    """A step that was carried out and did not do what it says."""


class Gone(Exception):
    """The caller disconnected or asked to stop."""


# --- reading steps -----------------------------------------------------------

def whole(word, low, high, what):
    if not re.fullmatch(r"-?[0-9]{1,6}", word) or not low <= int(word) <= high:
        raise Refused(f"{what} is a whole number from {low} to {high}, not '{word}'")
    return int(word)


def chord(word):
    names = word.lower().split("+")
    for name in names:
        if name not in KEYS:
            raise Refused(f"there is no key '{name}'")
    if len(set(names)) != len(names):
        raise Refused(f"'{word}' names a key twice")
    return names


def button(word):
    if word not in BUTTONS:
        raise Refused(f"a button is left, right or middle, not '{word}'")
    return word


def place(words):
    return whole(words[0], 0, WIDTH - 1, "X"), whole(words[1], 0, HEIGHT - 1, "Y")


def area(words):
    if not words:
        return None
    x, y = place(words)
    return x, y, whole(words[2], 8, WIDTH - x, "W"), whole(words[3], 8, HEIGHT - y, "H")


def read_step(line):
    """One step as (name, arguments, the least time it takes in ms)."""
    if not isinstance(line, str) or not line.strip():
        raise Refused("a step is a line of text")
    line = line.lstrip()
    name, *words = line.split()
    n = len(words)

    def takes(*counts):
        if n not in counts:
            raise Refused(f"'{line}' has {n} words after '{name}'; see `client-hand steps`")

    def ms(word):
        return whole(word, 0, MAX_MS, "a time in ms")

    if name in ("down", "up"):
        takes(1)
        if len(chord(words[0])) > 1:
            raise Refused(f"'{name}' takes one key")
        return name, (words[0].lower(),), 0
    if name in ("key", "hold"):
        takes(*((2,) if name == "hold" else (1, 2)))
        held = ms(words[1]) if n == 2 else PRESS_MS
        return "key", (chord(words[0]), held), held
    if name == "text":
        text = line[len(name) + 1 :]  # spaces at either end are part of it
        if not 1 <= len(text) <= 200 or not all(32 <= ord(c) < 127 for c in text):
            raise Refused("text is 1 to 200 plain characters")
        return name, (text,), 40 * len(text)
    if name == "move":
        takes(2, 3)
        over = ms(words[2]) if n == 3 else 0
        return name, (*place(words), over), over
    if name == "turn":
        takes(2, 3)
        over = ms(words[2]) if n == 3 else 0
        return name, (whole(words[0], -20000, 20000, "DX"), whole(words[1], -20000, 20000, "DY"), over), over
    if name == "click":
        takes(0, 1, 2, 3, 4)
        which = button(words[0]) if n else "left"
        at = place(words[1:3]) if n >= 3 else None
        held = ms(words[-1]) if n in (2, 4) else PRESS_MS
        return name, (which, at, held), held
    if name in ("press", "release"):
        takes(1)
        return name, (button(words[0]),), 0
    if name == "wheel":
        takes(1)
        notches = whole(words[0], -50, 50, "N")
        return name, (notches,), 30 * abs(notches)
    if name == "wait":
        takes(1)
        return name, (ms(words[0]),), ms(words[0])
    if name == "settle":
        takes(1, 2, 5, 6)
        quiet, rest = ms(words[0]), words[1:]
        within = ms(rest.pop(0)) if n in (2, 6) else 10_000
        return name, (quiet, within, area(rest)), quiet
    if name == "change":
        takes(0, 1, 4, 5)
        within = ms(words.pop(0)) if n in (1, 5) else 10_000
        return name, (within, area(words)), 0
    raise Refused(f"there is no step '{name}'; see `client-hand steps`")


def read_steps(lines):
    if not isinstance(lines, list) or not 1 <= len(lines) <= MAX_STEPS:
        raise Refused(f"a call has 1 to {MAX_STEPS} steps")
    steps = []
    for number, line in enumerate(lines, start=1):
        try:
            steps.append((line, *read_step(line)))
        except Refused as error:
            raise Refused(f"step {number}: {error}") from None
    total = sum(step[3] for step in steps)
    if total > MAX_BATCH_MS:
        raise Refused(f"the steps take {total} ms; a call takes at most {MAX_BATCH_MS}")
    return steps


# --- the compositor ----------------------------------------------------------

def fixed(value):
    return round(value * 256)


class Devices:
    """The two virtual devices, over the Wayland wire protocol itself: a
    handful of requests, for which no client library is needed."""

    def __init__(self, keymap):
        path = os.path.join(os.environ["XDG_RUNTIME_DIR"], os.environ.get("WAYLAND_DISPLAY", "wayland-1"))
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(path)
        self.buffer = b""
        self.last_id = 1
        self.keys, self.buttons, self.at = set(), set(), None
        registry, callback = self.new_id(), self.new_id()
        self.send(1, 1, struct.pack("=I", registry))  # wl_display.get_registry
        self.send(1, 0, struct.pack("=I", callback))  # wl_display.sync
        found = {}
        for sender, opcode, body in self.events():
            if sender == callback:
                break
            if sender == registry and opcode == 0:
                name, length = struct.unpack_from("=II", body)
                interface = body[8:8 + length - 1].decode()
                found.setdefault(interface, name)
        ids = {}
        for interface in ("wl_seat", "zwp_virtual_keyboard_manager_v1", "zwlr_virtual_pointer_manager_v1"):
            if interface not in found:
                raise SystemExit(f"client-hand: the display has no {interface}")
            ids[interface] = self.new_id()
            text = interface.encode() + b"\0"
            text += b"\0" * (-len(text) % 4)
            self.send(registry, 0, struct.pack("=II", found[interface], len(interface) + 1) + text
                      + struct.pack("=II", 1, ids[interface]))  # wl_registry.bind
        self.keyboard, self.pointer = self.new_id(), self.new_id()
        self.send(ids["zwp_virtual_keyboard_manager_v1"], 0, struct.pack("=II", ids["wl_seat"], self.keyboard))
        self.send(ids["zwlr_virtual_pointer_manager_v1"], 0, struct.pack("=II", ids["wl_seat"], self.pointer))
        with open(keymap, "rb") as file:
            data = file.read() + b"\0"
        memory = os.memfd_create("keymap")
        os.write(memory, data)
        self.send(self.keyboard, 0, struct.pack("=II", 1, len(data)), memory)  # keymap, xkb_v1
        os.close(memory)
        threading.Thread(target=self.watch, daemon=True).start()

    def new_id(self):
        self.last_id += 1
        return self.last_id

    def send(self, target, opcode, body=b"", descriptor=None):
        message = struct.pack("=II", target, (8 + len(body)) << 16 | opcode) + body
        if descriptor is None:
            self.sock.sendall(message)
        else:
            socket.send_fds(self.sock, [message], [descriptor])

    def events(self):
        while True:
            while len(self.buffer) >= 8:
                sender, word = struct.unpack_from("=II", self.buffer)
                size = word >> 16
                if len(self.buffer) < size:
                    break
                body, self.buffer = self.buffer[8:size], self.buffer[size:]
                yield sender, word & 0xFFFF, body
            data = self.sock.recv(65536)
            if not data:
                return
            self.buffer += data

    def watch(self):
        """Without the compositor there is no hand: say why and end."""
        try:
            for sender, opcode, body in self.events():
                if sender == 1 and opcode == 0:
                    print("client-hand: the display refused a request:", body[12:].rstrip(b"\0").decode(), flush=True)
                    break
        except OSError:
            pass
        print("client-hand: the display is gone", flush=True)
        os._exit(70)

    @staticmethod
    def now():
        return int(time.monotonic() * 1000) & 0xFFFFFFFF

    def key(self, name, pressed):
        if (name in self.keys) == pressed:
            return
        self.send(self.keyboard, 1, struct.pack("=III", self.now(), KEYS[name], int(pressed)))
        (self.keys.add if pressed else self.keys.discard)(name)
        if name in MODIFIERS:
            mask = 0
            for held in self.keys:
                mask |= MODIFIERS.get(held, 0)
            self.send(self.keyboard, 2, struct.pack("=IIII", mask, 0, 0, 0))

    def button(self, name, pressed):
        if (name in self.buttons) == pressed:
            return
        self.send(self.pointer, 2, struct.pack("=III", self.now(), BUTTONS[name], int(pressed)))
        self.send(self.pointer, 4)
        (self.buttons.add if pressed else self.buttons.discard)(name)

    def move(self, x, y):
        self.send(self.pointer, 1, struct.pack("=IIIII", self.now(), x, y, WIDTH, HEIGHT))
        self.send(self.pointer, 4)
        self.at = (x, y)

    def turn(self, dx, dy):
        self.send(self.pointer, 0, struct.pack("=Iii", self.now(), fixed(dx), fixed(dy)))
        self.send(self.pointer, 4)
        self.at = None

    def wheel(self, direction):
        self.send(self.pointer, 5, struct.pack("=I", 0))  # source: wheel
        self.send(self.pointer, 7, struct.pack("=IIii", self.now(), 0, fixed(15 * direction), direction))
        self.send(self.pointer, 4)

    def release_all(self):
        released = sorted(self.keys) + sorted(self.buttons)
        for name in sorted(self.keys):
            self.key(name, False)
        for name in sorted(self.buttons):
            self.button(name, False)
        return released


def picture(where):
    """The display, or a part of it, at an eighth of its size, as grey bytes."""
    command = ["grim", "-s", "0.125", "-t", "ppm"]
    if where:
        command += ["-g", f"{where[0]},{where[1]} {where[2]}x{where[3]}"]
    result = subprocess.run([*command, "-"], capture_output=True, timeout=5)
    if result.returncode:
        raise Failed(f"no picture of the display: {result.stderr.decode().strip()}")
    return result.stdout.split(b"\n", 3)[3][1::3]


def differs(one, other):
    """True when more than one point in a hundred changed visibly."""
    changed = sum(1 for a, b in zip(one, other) if abs(a - b) > 24)
    return len(one) != len(other) or changed * 100 > len(one)


class Call:
    """One caller's hold on the devices."""

    def __init__(self, devices, caller):
        self.devices, self.caller = devices, caller

    def until(self, deadline):
        """Sleep to a moment of the monotonic clock, unless the caller goes."""
        while (left := deadline - time.monotonic()) > 0:
            if select.select([self.caller], [], [], left)[0]:
                raise Gone  # it hung up, or said something: both mean stop

    def smooth(self, over_ms, move):
        """Call move(share done) along the way, last with 1."""
        start = time.monotonic()
        while (share := (time.monotonic() - start) * 1000 / over_ms if over_ms else 1) < 1:
            move(share)
            self.until(min(time.monotonic() + TICK_S, start + over_ms / 1000))
        move(1)

    def carry_out(self, name, args):
        hand = self.devices
        now = time.monotonic
        if name in ("down", "up"):
            hand.key(args[0], name == "down")
        elif name == "key":
            names, held = args
            for key in names:
                hand.key(key, True)
            self.until(now() + held / 1000)
            for key in reversed(names):
                hand.key(key, False)
        elif name == "text":
            for char in args[0]:
                shifted = char.isupper() or char in SHIFTED
                key = SHIFTED.get(char) or PLAIN.get(char) or char.lower()
                if shifted:
                    hand.key("shift", True)
                hand.key(key, True)
                self.until(now() + 0.02)
                hand.key(key, False)
                if shifted:
                    hand.key("shift", False)
                self.until(now() + 0.02)
        elif name == "move":
            x, y, over = args
            from_x, from_y = hand.at or (x, y)
            self.smooth(over, lambda share: hand.move(round(from_x + (x - from_x) * share),
                                                      round(from_y + (y - from_y) * share)))
        elif name == "turn":
            dx, dy, over = args
            done = [0, 0]

            def step(share):
                to = round(dx * share), round(dy * share)
                if to != tuple(done):
                    hand.turn(to[0] - done[0], to[1] - done[1])
                    done[:] = to
            self.smooth(over, step)
        elif name == "click":
            which, at, held = args
            if at:
                hand.move(*at)
                self.until(now() + 0.05)
            hand.button(which, True)
            self.until(now() + held / 1000)
            hand.button(which, False)
        elif name in ("press", "release"):
            hand.button(args[0], name == "press")
        elif name == "wheel":
            for _ in range(abs(args[0])):
                hand.wheel(1 if args[0] > 0 else -1)
                self.until(now() + 0.03)
        elif name == "wait":
            self.until(now() + args[0] / 1000)
        elif name == "settle":
            quiet, within, where = args
            end, last, since = now() + within / 1000, picture(where), now()
            while now() - since < quiet / 1000:
                if now() > end:
                    raise Failed(f"the picture was still changing after {within} ms")
                self.until(now() + 0.05)
                new = picture(where)
                if differs(last, new):
                    last, since = new, now()
        elif name == "change":
            within, where = args
            end, first = now() + within / 1000, picture(where)
            while not differs(first, picture(where)):
                if now() > end:
                    raise Failed(f"the picture did not change within {within} ms")
                self.until(now() + 0.02)

    def run(self, steps):
        done = []
        for number, (line, name, args, _) in enumerate(steps, start=1):
            at, start = time.time_ns(), time.monotonic()
            try:
                self.carry_out(name, args)
            except (Failed, OSError, subprocess.SubprocessError) as error:
                return {"ok": False, "error": f"step {number} '{line}': {error}", "done": done,
                        "released": self.devices.release_all()}
            done.append({"step": line, "at_utc_ns": at, "took_ms": round((time.monotonic() - start) * 1000, 1)})
        return {"ok": True, "done": done, "held": sorted(self.devices.keys | self.devices.buttons)}


def talk(devices, turn, caller):
    """One caller, from its first line to its end."""
    mine = False
    call = Call(devices, caller)
    buffer = b""
    try:
        while True:
            while b"\n" not in buffer:
                idle = mine and (devices.keys or devices.buttons)
                if idle and not select.select([caller], [], [], IDLE_S)[0]:
                    print("client-hand: no order for", IDLE_S, "s; released", devices.release_all(), flush=True)
                    continue
                data = caller.recv(65536)
                if not data or len(buffer) > 65536:
                    return
                buffer += data
            line, buffer = buffer.split(b"\n", 1)
            try:
                order = json.loads(line)
                steps = read_steps(order.get("steps") if isinstance(order, dict) else None)
                if not mine and not turn.acquire(blocking=False):
                    raise Refused("another caller has the keyboard and mouse")
                mine = True
                answer = call.run(steps)
            except (Refused, ValueError) as error:
                answer = {"ok": False, "refused": str(error)}
            caller.sendall(json.dumps(answer).encode() + b"\n")
    except (Gone, OSError):
        pass
    finally:
        if mine:
            released = devices.release_all()
            if released:
                print("client-hand: the caller went; released", released, flush=True)
            turn.release()
        caller.close()


def serve(path, keymap):
    devices = Devices(keymap)
    turn = threading.Lock()

    def end(*_):
        devices.release_all()
        os._exit(0)
    signal.signal(signal.SIGTERM, end)
    signal.signal(signal.SIGINT, end)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    os.umask(0o077)
    server.bind(path)
    server.listen(8)
    print("client-hand: ready", flush=True)
    while True:
        caller, _ = server.accept()
        threading.Thread(target=talk, args=(devices, turn, caller), daemon=True).start()


def ask(path, steps):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as hand:
        hand.connect(path)
        hand.sendall(json.dumps({"steps": steps}).encode() + b"\n")
        answer = hand.makefile().readline()
    return json.loads(answer) if answer else {"ok": False, "error": "no answer; see hand.log"}


def main(argv):
    command, args = argv[1] if len(argv) > 1 else "", argv[2:]
    path = os.environ.get("STAVKA_HAND_SOCKET", "/run/stavka-client/hand.sock")
    if command == "steps" and not args:
        print(STEPS)
    elif command == "check":
        try:
            read_steps(args)
        except Refused as error:
            sys.exit(f"client-hand: {error}")
    elif command == "act":
        answer = ask(path, args)
        print(json.dumps(answer))
        if not answer["ok"]:
            sys.exit(1)
    elif command == "type" and not args:
        if not ask(path, ["text " + sys.stdin.readline().rstrip("\n")])["ok"]:
            sys.exit("client-hand: not typed; a line is 1 to 200 plain characters")
    elif command == "serve" and len(args) == 1:
        serve(args[0], os.environ.get("STAVKA_KEYMAP", "/usr/local/share/stavka-us.xkb"))
    else:
        sys.exit(__doc__.split("\n\n", 2)[1])


main(sys.argv)
