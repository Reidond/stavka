// `host/client/hand.py` as a Tear host: the real program between callers on
// its socket and a stand-in compositor that speaks just enough of the Wayland
// wire protocol to give it a keyboard and a pointer, and writes down every
// press, release and movement that arrives.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

const HAND = fileURLToPath(new URL("../../../host/client/hand.py", import.meta.url));

export type Who = "one" | "two";
export type Call =
  /** Send one line of steps and wait for its answer. */
  | { readonly as: "ask"; readonly who: Who; readonly steps: ReadonlyArray<string> }
  /** Send steps that take long, and do not wait. */
  | { readonly as: "begin"; readonly who: Who; readonly steps: ReadonlyArray<string> }
  /** The caller's process dies: its connection closes, whatever it was doing. */
  | { readonly as: "die"; readonly who: Who };

interface Answer {
  readonly ok: boolean;
  readonly refused?: string;
  readonly error?: string;
  readonly held?: ReadonlyArray<string>;
}

/** What an `ask` did, seen from both sides. */
export interface Asked {
  readonly who: Who;
  readonly answer: Answer | null;
  /** Presses, releases and movements that reached the compositor meanwhile. */
  readonly arrived: number;
  readonly turned: number;
  /** evdev codes in the order they went down. */
  readonly pressed: ReadonlyArray<number>;
}

interface Display {
  readonly held: Set<number>;
  readonly pressed: Array<number>;
  arrived: number;
  turned: number;
  /** A press of what was down already, or a release of what was not. */
  odd: number;
}

export interface Trial {
  readonly root: string;
  readonly child: ChildProcess;
  readonly compositor: Server;
  readonly display: Display;
  readonly callers: Map<Who, { readonly socket: Socket; busy: boolean }>;
  asked: Asked | null;
}

export interface Snap {
  readonly callers: ReadonlyArray<Who>;
  readonly busy: ReadonlyArray<Who>;
  /** evdev codes that are down. */
  readonly held: ReadonlyArray<number>;
  readonly odd: number;
  /** Of the last action, when that was an `ask`. */
  readonly asked: Asked | null;
  readonly alive: boolean;
}

const INTERFACES = [
  "wl_seat",
  "zwp_virtual_keyboard_manager_v1",
  "zwlr_virtual_pointer_manager_v1",
];

const message = (object: number, opcode: number, ...words: ReadonlyArray<number | string>) => {
  const body = Buffer.concat(
    words.map((word) => {
      if (typeof word === "number") {
        const four = Buffer.alloc(4);
        four.writeUInt32LE(word);
        return four;
      }
      const text = Buffer.alloc(4 + Math.ceil((word.length + 1) / 4) * 4);
      text.writeUInt32LE(word.length + 1);
      text.write(word, 4);
      return text;
    }),
  );
  const head = Buffer.alloc(8);
  head.writeUInt32LE(object);
  head.writeUInt32LE((8 + body.length) * 65536 + opcode, 4);
  return Buffer.concat([head, body]);
};

/** One client of the stand-in: the names it gave its objects, and what it sends to them. */
const compose = (socket: Socket, display: Display): void => {
  const objects = new Map<number, string>([[1, "wl_display"]]);
  let buffer = Buffer.alloc(0);
  const press = (code: number, down: boolean) => {
    if (display.held.has(code) === down) display.odd++;
    if (down) {
      display.held.add(code);
      display.pressed.push(code);
    } else display.held.delete(code);
    display.arrived++;
  };
  const take = (object: number, opcode: number, body: Buffer) => {
    const word = (index: number) => body.readUInt32LE(index * 4);
    switch (`${objects.get(object) ?? "?"} ${opcode}`) {
      case "wl_display 0":
        socket.write(message(word(0), 0, 0));
        break;
      case "wl_display 1":
        objects.set(word(0), "wl_registry");
        INTERFACES.forEach((name, index) => socket.write(message(word(0), 0, index + 1, name, 2)));
        break;
      case "wl_registry 0":
        objects.set(body.readUInt32LE(body.length - 4), INTERFACES[word(0) - 1] ?? "?");
        break;
      case "zwp_virtual_keyboard_manager_v1 0":
        objects.set(word(1), "keyboard");
        break;
      case "zwlr_virtual_pointer_manager_v1 0":
        objects.set(word(1), "pointer");
        break;
      case "keyboard 1":
      case "pointer 2":
        press(word(1), word(2) === 1);
        break;
      case "pointer 0":
        display.turned += body.readInt32LE(4) / 256;
        display.arrived++;
        break;
      case "pointer 1":
      case "pointer 3":
      case "pointer 7":
        display.arrived++;
        break;
    }
  };
  socket.on("error", () => {});
  socket.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length >= 8) {
      const size = buffer.readUInt16LE(6);
      if (size < 8 || buffer.length < size) break;
      take(buffer.readUInt32LE(0), buffer.readUInt16LE(4), buffer.subarray(8, size));
      buffer = buffer.subarray(size);
    }
  });
};

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const caller = (trial: Trial, who: Who) => {
  const open = trial.callers.get(who);
  if (open !== undefined) return open;
  const socket = connect(join(trial.root, "hand.sock"));
  const one = { socket, busy: false };
  socket.on("error", () => {});
  socket.on("close", () => {
    if (trial.callers.get(who) === one) trial.callers.delete(who);
  });
  trial.callers.set(who, one);
  return one;
};

const line = (socket: Socket): Promise<Answer | null> =>
  new Promise((done) => {
    let text = "";
    const data = (chunk: Buffer) => {
      text += chunk.toString("utf8");
      if (!text.includes("\n")) return;
      socket.off("data", data);
      done(JSON.parse(text) as Answer);
    };
    socket.on("data", data);
    socket.once("close", () => done(null));
  });

export const hand = () =>
  host<Trial, Call, null, Snap>({
    async open() {
      const root = mkdtempSync(join(tmpdir(), "tear-hand-"));
      const display: Display = { held: new Set(), pressed: [], arrived: 0, turned: 0, odd: 0 };
      const compositor = createServer((socket) => compose(socket, display));
      await new Promise<void>((ready) => compositor.listen(join(root, "wayland-1"), ready));
      writeFileSync(join(root, "keymap"), "xkb_keymap { };\n");
      // The display gives no picture: a step that needs one fails.
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "bin/grim"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const child = spawn(HAND, ["serve", join(root, "hand.sock")], {
        // uv runs the script as a child of its own: both are ended together.
        detached: true,
        env: {
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          UV_CACHE_DIR: join(root, "uv"),
          XDG_RUNTIME_DIR: root,
          WAYLAND_DISPLAY: "wayland-1",
          STAVKA_KEYMAP: join(root, "keymap"),
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      await new Promise<void>((ready, gone) => {
        child.stdout?.once("data", () => ready());
        child.once("exit", (code) => gone(new Error(`client-hand ended with ${code}`)));
      });
      return { root, child, compositor, display, callers: new Map(), asked: null };
    },
    async act(trial, call) {
      trial.asked = null;
      if (call.as === "die") {
        trial.callers.get(call.who)?.socket.destroy();
        trial.callers.delete(call.who);
        return null;
      }
      const { display } = trial;
      const before = {
        arrived: display.arrived,
        turned: display.turned,
        pressed: display.pressed.length,
      };
      const one = caller(trial, call.who);
      one.socket.write(`${JSON.stringify({ steps: call.steps })}\n`);
      if (call.as === "begin") {
        one.busy = true;
        return null;
      }
      const answer = await line(one.socket);
      await sleep(30);
      trial.asked = {
        who: call.who,
        answer,
        arrived: display.arrived - before.arrived,
        turned: display.turned - before.turned,
        pressed: display.pressed.slice(before.pressed),
      };
      return null;
    },
    /** Everything it does at once, it does well within this time. */
    settle: () => sleep(120),
    observe: ({ callers, display, asked, child }) =>
      Promise.resolve({
        callers: [...callers.keys()].sort(),
        busy: [...callers].filter(([, { busy }]) => busy).map(([who]) => who),
        held: [...display.held].sort((a, b) => a - b),
        odd: display.odd,
        asked,
        alive: child.exitCode === null,
      }),
    close(trial) {
      if (trial.child.pid !== undefined) process.kill(-trial.child.pid, "SIGKILL");
      for (const { socket } of trial.callers.values()) socket.destroy();
      trial.compositor.close();
      rmSync(trial.root, { recursive: true, force: true });
      return Promise.resolve();
    },
  });
