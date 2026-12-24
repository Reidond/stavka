// The Stavka deployment for Tear tests, as one Node process: the three built
// Workers in workerd (Miniflare), configured from each service's
// `wrangler.jsonc`, with the external services stood in for at the network
// boundary. Nothing here imports repository source: the Workers are the
// bundles `pnpm --filter @stavka/tasks bundle-workers` wrote, the same files
// the production task uploads.
//
//   Cloudflare Access   The app verifies a JWT against the JWKS of
//                       `ACCESS_TEAM_DOMAIN`. That variable points at this
//                       process, which serves a JWKS for a key made at boot and
//                       any a test has Access publish beside it.
//   Workers AI          `env.AI` of the inference Worker is workerd's own AI
//                       binding. Its requests to Cloudflare (`POST /run`, the
//                       model in `cf-consn-model-id`, `{ inputs, options }` as
//                       the body) arrive here instead. They are forwarded
//                       unchanged to the address a test sets (Tear's fake
//                       service) and answered here while none is set. A test
//                       may also script the answer to a call it can name
//                       (`ai-script.mjs`); a scripted answer comes first.
//   Inference           The private Worker has no route. Commander and the
//                       app reach it over a service binding; a test reaches
//                       the same contract on a direct socket (`inferenceUrl`).
//   Host agent          `HOST_AGENT`, a Workers VPC service in production, is a
//                       service binding to a function here that forwards each
//                       request unchanged to the address a test sets (a host
//                       agent, or a tunnel in front of one) and fails it like
//                       a tunnel that is down while none is set.
//                       `HOST_AGENT_BEARER` is a test value made at boot.
//   All services        With `SERVICES_AT` in the environment only the app runs, and
//                       each of its three service bindings goes to a path of its
//                       own there, for tests of what the app and its pages make
//                       of an answer.
//   Alarm               An alarm can be late, as Cloudflare documents of its own: a
//                       request to the inference Worker with the header
//                       `tear-late-alarm` holds that Worker's alarms back for so
//                       many milliseconds, after the first `tear-alarms-on-time`.
//   Broken sessions     A Durable Object can fail each call or answer none, as one
//                       that cannot start or is stuck does. On request the
//                       Commander's calls to the objects a test names by their
//                       session and faction, or to its list of sessions, end so;
//                       or only what a named session writes into that list.
//   Eviction            On request every Durable Object stops as it is and
//                       starts again from its storage with the next request.
//   Assets              The built UI (`pnpm build`), served as the app's
//                       `assets` block says, when it has been built.
//   Storage             In memory, where the system has a file system for that
//                       (`/dev/shm`). Cloudflare's storage does not wait for
//                       the disk of a CI runner; here every write would.
//
// Protocol with the parent: one JSON line on stdout once everything listens,
// then the process runs until its stdin closes.
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import miniflarePackage from "miniflare";

import { answerFromScript, logCall, scriptControl } from "./ai-script.mjs";

const { convertV4MiniflareOptions, Log, LogLevel, Miniflare, supportedCompatibilityDate } =
  miniflarePackage;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** `wrangler.jsonc` is JSON with comments and trailing commas. */
const readJsonc = (path) => {
  const text = readFileSync(path, "utf8");
  let out = "";
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      out += char;
      if (char === "\\") {
        index += 1;
        out += text[index];
      } else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      out += "\n";
    } else if (char === "/" && text[index + 1] === "*") {
      index = text.indexOf("*/", index + 2) + 1;
    } else out += char;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
};

const service = (directory, bundle) => {
  const config = readJsonc(resolve(root, directory, "wrangler.jsonc"));
  const scriptPath = resolve(root, directory, bundle);
  return {
    config,
    worker: {
      name: config.name,
      modules: true,
      scriptPath,
      modulesRoot: dirname(scriptPath),
      // workerd refuses a date newer than its own build.
      compatibilityDate:
        config.compatibility_date > supportedCompatibilityDate
          ? supportedCompatibilityDate
          : config.compatibility_date,
      compatibilityFlags: config.compatibility_flags ?? [],
      serviceBindings: Object.fromEntries(
        (config.services ?? []).map((entry) => [entry.binding, entry.service]),
      ),
      durableObjects: Object.fromEntries(
        (config.durable_objects?.bindings ?? []).map((entry) => [
          entry.name,
          { className: entry.class_name, useSQLite: true },
        ]),
      ),
    },
    vars: Object.fromEntries(
      Object.entries(config.vars ?? {}).filter(([, value]) => typeof value === "string"),
    ),
  };
};

const app = service("apps/stavka", "dist/worker/index.js");

/** The app's `assets` block of `wrangler.jsonc`, as Miniflare takes it. */
const appAssets = (() => {
  const assets = app.config.assets;
  const directory = resolve(root, "apps/stavka", assets.directory);
  if (!existsSync(directory)) return {};
  return {
    assets: {
      directory,
      binding: assets.binding,
      routerConfig: {
        has_user_worker: true,
        invoke_user_worker_ahead_of_assets: assets.run_worker_first === true,
      },
      assetConfig: { not_found_handling: assets.not_found_handling },
    },
  };
})();
const commander = service("services/commander", "dist/index.js");
const inference = service("services/inference", "dist/index.js");

/** The inference bundle as it is, behind the platform's alarm that a request can hold back. */
const inferenceWorker = (() => {
  const { scriptPath, ...worker } = inference.worker;
  const store = inference.config.durable_objects.bindings[0].class_name;
  const contents = `
    import worker, { ${store} as Store } from "./index.js";
    export default worker;
    export class ${store} extends Store {
      #heldUntil = 0;
      #onTime = 0;
      fetch(request) {
        const late = Number(request.headers.get("tear-late-alarm"));
        if (late > 0) {
          this.#heldUntil = Date.now() + late;
          this.#onTime = Number(request.headers.get("tear-alarms-on-time"));
        }
        return super.fetch(request);
      }
      async alarm() {
        if (this.#onTime > 0) {
          this.#onTime -= 1;
          return super.alarm();
        }
        const left = this.#heldUntil - Date.now();
        if (left > 0) await new Promise((done) => setTimeout(done, left));
        return super.alarm();
      }
    }`;
  return {
    ...worker,
    modules: [
      { type: "ESModule", path: join(worker.modulesRoot, "late-alarm.mjs"), contents },
      { type: "ESModule", path: scriptPath },
    ],
  };
})();

/**
 * The Commander's bundle as it is, over Durable Objects of which some do not
 * work, with a view of what its sessions have under way.
 *
 * `tear-broken`, on the Worker's own socket, says which do not: a list of
 * `{ named, how }`, where `named` are the lines of the object's name, and
 * `fails` rejects each call at once and `hangs` after 7 s. A session and its
 * faction with `row` after them are its own calls to the list of sessions.
 *
 * The view (`/__control/work`) stands where Cloudflare's runtime meets the
 * objects: it counts what crosses their bindings, their storage's transactions
 * and alarms, `waitUntil` and the timers, and knows no method and no field of
 * the Commander. It changes nothing of what they do, and it only says when a
 * test may look (`Stack.quiet`), never what it finds.
 */
const commanderWorker = (() => {
  const { scriptPath, ...worker } = commander.worker;
  const session = commander.config.durable_objects.bindings.find(({ name }) => name === "SESSION");
  const contents = `
    import { WorkerEntrypoint } from "cloudflare:workers";
    import worker, { ${session.class_name} as Session } from "./index.js";
    export * from "./index.js";
    let broken = [];
    const over = (namespace, namesOf = (name) => name.split("\\n")) => ({
      idFromName: (name) => ({ name, id: namespace.idFromName(name) }),
      get: ({ name, id }) => ({
        async invoke(call) {
          const names = JSON.stringify(namesOf(name, call));
          const fault = broken.find(({ named }) => JSON.stringify(named) === names);
          if (fault === undefined) return namespace.get(id).invoke(call);
          if (fault.how === "hangs") await scheduler.wait(7000);
          throw new Error("stand-in: the object is broken");
        },
      }),
    });
    const rowOf = (_, call) => {
      const { session_id, faction } = JSON.parse(call).summary;
      return [session_id, faction, "row"];
    };
    const sessions = new Map();
    const newWork = (before) => ({
      calls: 0,
      alarms: 0,
      background: 0,
      decide: 0,
      classify: 0,
      // An eviction ends the work of a session; its alarm stays set.
      ended: before?.ended ?? 0,
      alarm: before?.alarm ?? null,
    });
    const outside = newWork();
    const during = async (work, kind, run) => {
      work[kind] += 1;
      try {
        return await run();
      } finally {
        work[kind] -= 1;
        if (kind === "alarms" || kind === "background") work.ended += 1;
      }
    };
    const counted = (work, namespace) => ({
      idFromName: (name) => namespace.idFromName(name),
      get: (id) =>
        new Proxy(namespace.get(id), {
          get: (object, name) => (...args) => during(work, "calls", () => object[name](...args)),
        }),
    });
    const timers = new Map();
    const { setTimeout, clearTimeout } = globalThis;
    globalThis.setTimeout = (run, ms = 0, ...args) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        outside.ended += 1;
        run(...args);
      }, ms);
      timers.set(timer, { setAt: Date.now(), at: Date.now() + ms });
      return timer;
    };
    globalThis.clearTimeout = (timer) => {
      timers.delete(timer);
      clearTimeout(timer);
    };
    export class ${session.class_name} extends Session {
      #work;
      constructor(ctx, env) {
        const id = String(ctx.id);
        const work = newWork(sessions.get(id));
        sessions.set(id, work);
        const transaction = ctx.storage.transaction.bind(ctx.storage);
        ctx.storage.transaction = (run) => during(work, "calls", () => transaction(run));
        const setAlarm = ctx.storage.setAlarm.bind(ctx.storage);
        ctx.storage.setAlarm = (at) => {
          work.alarm = { setAt: Date.now(), at: Number(at) };
          return setAlarm(at);
        };
        const waitUntil = ctx.waitUntil.bind(ctx);
        ctx.waitUntil = (promise) => waitUntil(during(work, "background", () => promise));
        const INFERENCE = {
          fetch: (input, init) => {
            const { pathname } = new URL(input.url ?? input);
            const kind = pathname.endsWith("/classify") ? "classify" : "decide";
            return during(work, kind, () => env.INFERENCE.fetch(input, init));
          },
        };
        super(ctx, { ...env, INFERENCE, REGISTRY: over(counted(work, env.REGISTRY), rowOf) });
        this.#work = work;
      }
      alarm() {
        this.#work.alarm = null;
        return during(this.#work, "alarms", () => super.alarm());
      }
    }
    export class Work extends WorkerEntrypoint {
      fetch() {
        return Response.json({
          work: [outside, ...sessions.values()],
          timers: [...timers.values()],
        });
      }
    }
    export default {
      fetch(request, env, context) {
        const said = request.headers.get("tear-broken");
        if (said !== null) {
          broken = JSON.parse(said);
          return new Response(null, { status: 204 });
        }
        const SESSION = over(counted(outside, env.SESSION));
        const REGISTRY = over(counted(outside, env.REGISTRY));
        return worker.fetch(request, { ...env, SESSION, REGISTRY }, context);
      },
    };`;
  return {
    ...worker,
    modules: [
      { type: "ESModule", path: join(worker.modulesRoot, "test-sessions.mjs"), contents },
      { type: "ESModule", path: scriptPath },
    ],
  };
})();

// --- stand-ins ---------------------------------------------------------------

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = "tear-access-key";
const publicJwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
const privateJwk = { ...privateKey.export({ format: "jwk" }), kid, alg: "RS256" };

// Test values, made anew at every boot.
const audience = `tear-aud-${randomBytes(8).toString("hex")}`;
const gameBearer = `tear-bearer-${randomBytes(16).toString("hex")}`;
const ownerEmail = "owner@tear.test";
const hostBearer = `tear-host-${randomBytes(16).toString("hex")}`;

/** The public keys Access publishes beside the one made at boot, as after a rotation. */
let rotatedKeys = [];

/** Where model calls go. `null`: answered here, for the probes of a tier save. */
let aiTarget = null;
/** The calls that wait for an answer from there. */
const withTarget = new Set();
const TARGET_CHANGED = new Error("the target of model calls has changed");
const ai = { received: 0, finished: 0 };
/** Since when each open call has been with the test, which answers it in its own time or never. */
const withTest = new Set();
/** For how long, in milliseconds, each of them has been. */
const held = () => [...withTest].map(({ since }) => Math.round(performance.now() - since));

/** Where all requests of the app's service bindings go, each to its own path; unset, to the services. */
const servicesAt = process.env.SERVICES_AT;

/** Where the host agent's requests go. `null`: nowhere, as with the tunnel down. */
let hostTarget = servicesAt === undefined ? null : `${servicesAt}/HOST_AGENT`;
const hostAgent = { received: 0 };

/**
 * One request of a service binding, forwarded as it came: the method, path,
 * query, headers (the app's bearer among them) and body. cloudflared answers
 * 502 when nothing listens behind it.
 */
const forward = async (request, target) => {
  if (target === null) {
    return new Response("stand-in: nothing behind the tunnel", { status: 502 });
  }
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  const body =
    request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  try {
    const upstream = await fetch(`${target}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
    });
    return new Response(await upstream.arrayBuffer(), {
      status: upstream.status,
      headers: upstream.headers,
    });
  } catch {
    return new Response("stand-in: the service did not answer", { status: 502 });
  }
};

/** One request of the app's `HOST_AGENT` binding. */
const forwardToHost = (request) => {
  hostAgent.received += 1;
  return forward(request, hostTarget);
};

const readBody = (request) =>
  new Promise((done, fail) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
    request.on("error", fail);
  });

const json = (response, status, body) => {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
};

/** A well-formed answer of each provider, for calls made while no test listens. */
const defaultAnswer = (model, inputs) => {
  if (model.startsWith("typesafe/jev")) {
    const answers = Object.fromEntries(
      Object.entries(inputs?.questions ?? {}).map(([name, question]) => [
        name,
        question.type === "noul"
          ? { type: "noul", noul: 0.5 }
          : question.type === "choice"
            ? {
                type: "choice",
                choice: Object.keys(question.criteria)[0],
                confidence: 0,
                probabilities: {},
              }
            : { type: "score", score: 0, confidence: 0, probabilities: {} },
      ]),
    );
    return {
      model: model === "typesafe/jev" ? "jev-1.13.0" : model.replace("typesafe/", ""),
      answers,
      usage: { input_tokens: 1, output_tokens: 0 },
    };
  }
  return {
    content: [{ type: "text", text: '{"ok": true}' }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  };
};

/**
 * One request of the AI binding. Miniflare's proxy client names the URL the
 * binding asked for in `MF-URL` and prefixes the binding's own headers with
 * `MF-Header-`.
 */
const runModel = async (request, response) => {
  const abort = new AbortController();
  ai.received += 1;
  const text = await readBody(request);
  const headers = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.startsWith("mf-header-") && typeof value === "string") {
      headers[name.slice("mf-header-".length)] = value;
    }
  }
  const model = headers["cf-consn-model-id"] ?? "";
  const call = logCall(model, String(request.headers["mf-url"] ?? ""), text);
  const open = { since: performance.now() };
  try {
    if (
      await answerFromScript(
        call,
        response,
        () => withTest.add(open),
        () => withTest.delete(open),
      )
    )
      return;
    if (aiTarget === null) {
      const body = JSON.parse(text);
      return json(response, 200, defaultAnswer(headers["cf-consn-model-id"] ?? "", body.inputs));
    }
    const asked = new URL(String(request.headers["mf-url"] ?? "https://workers-binding.ai/run"));
    response.on("close", () => abort.abort());
    withTarget.add(abort);
    withTest.add(open);
    const upstream = await fetch(`${aiTarget}${asked.pathname}${asked.search}`, {
      method: "POST",
      headers: {
        "content-type": headers["content-type"] ?? "application/json",
        "cf-consn-model-id": headers["cf-consn-model-id"] ?? "",
      },
      body: text,
      signal: abort.signal,
    });
    const body = await upstream.text();
    const type = upstream.headers.get("content-type") ?? "";
    response.writeHead(upstream.status, {
      // The binding reads a body as JSON only under exactly this media type.
      "content-type": type.includes("json") ? "application/json" : type || "text/plain",
      "content-length": Buffer.byteLength(body),
    });
    response.end(body);
  } catch (cause) {
    if (cause === TARGET_CHANGED) {
      json(response, 200, defaultAnswer(model, JSON.parse(text).inputs));
    } else if (!response.headersSent) {
      json(response, 502, { error: `stand-in: ${String(cause)}` });
    }
  } finally {
    withTarget.delete(abort);
    withTest.delete(open);
    ai.finished += 1;
  }
};

const control = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://stack");
  if (url.pathname === "/cdn-cgi/access/certs") {
    return json(response, 200, { keys: [publicJwk, ...rotatedKeys] });
  }
  if (url.pathname === "/workers-ai" && request.method === "POST") {
    return void runModel(request, response);
  }
  if (url.pathname === "/__control/ai-target" && request.method === "POST") {
    return void readBody(request).then((text) => {
      aiTarget = JSON.parse(text).url ?? null;
      // A call nobody answers any more would end in a later trial, at the most it can cost.
      for (const abort of withTarget) abort.abort(TARGET_CHANGED);
      json(response, 200, { ok: true });
    });
  }
  if (url.pathname === "/__control/access-keys" && request.method === "POST") {
    return void readBody(request).then((text) => {
      rotatedKeys = JSON.parse(text).keys;
      json(response, 200, { ok: true });
    });
  }
  if (url.pathname === "/__control/host-target" && request.method === "POST") {
    return void readBody(request).then((text) => {
      hostTarget = JSON.parse(text).url ?? null;
      json(response, 200, { ok: true });
    });
  }
  if (url.pathname === "/__control/broken" && request.method === "POST") {
    return void Promise.all([
      readBody(request),
      miniflare.unsafeGetDirectURL(commander.config.name),
    ])
      .then(([broken, url]) => fetch(url, { headers: { "tear-broken": broken } }))
      .then((done) => json(response, done.ok ? 200 : 500, { ok: done.ok }))
      .catch((cause) => json(response, 500, { error: String(cause) }));
  }
  if (url.pathname === "/__control/evict" && request.method === "POST") {
    return void evict()
      .then((done) => json(response, done.ok ? 200 : 500, { ok: done.ok }))
      .catch((cause) => json(response, 500, { error: String(cause) }));
  }
  if (url.pathname === "/__control/logs" && request.method === "GET") {
    const contains = url.searchParams.get("contains") ?? "";
    return json(response, 200, { lines: logged.filter((line) => line.includes(contains)) });
  }
  // One run of the app's schedule, as the platform starts it.
  if (url.pathname === "/__control/schedule" && request.method === "POST") {
    return void miniflare
      .getWorker(app.config.name)
      .then((worker) => worker.scheduled({ cron: app.config.triggers.crons[0] }))
      .then(({ outcome }) => json(response, 200, { outcome }))
      .catch((cause) => json(response, 500, { error: String(cause) }));
  }
  if (url.pathname === "/__control/stats") return json(response, 200, { ai, hostAgent });
  if (url.pathname === "/__control/work") {
    return void miniflare
      .unsafeGetDirectURL(commander.config.name, "Work")
      .then((url) => fetch(url))
      .then(async (view) => json(response, 200, { ...(await view.json()), held: held() }))
      .catch((cause) => json(response, 500, { error: String(cause) }));
  }
  if (scriptControl(url, request, response, readBody, json)) return;
  return json(response, 404, { error: "no such stand-in route" });
});

// An eviction can meet an alarm that is due. workerd then runs the alarm again
// only after 2 to 2.5 s, as Cloudflare does, and says so nowhere but in its
// log. Until then the Commander does nothing by itself, which a model would
// take for a step that is over. So such an eviction is over with that alarm.
const ALARM_RETRY_MS = 2_700;
const LOG_ARRIVES_MS = 100;
let interruptedAt = 0;
const evict = async () => {
  const startedAt = Date.now();
  const done = await fetch(await miniflare.unsafeGetDirectURL("evict"));
  await sleep(LOG_ARRIVES_MS);
  if (interruptedAt >= startedAt) await sleep(ALARM_RETRY_MS);
  return done;
};

await new Promise((done) => control.listen(0, "127.0.0.1", done));
const controlUrl = `http://127.0.0.1:${control.address().port}`;

// STACK_VERBOSE=1 prints what the Workers log, for debugging a model. Stdout
// carries the one line the parent reads, so the log goes to stderr.
const verbose = process.env.STACK_VERBOSE === "1";
if (verbose) console.log = console.error;
/** What the Workers logged last, one entry a line: `/__control/logs` searches it. */
const logged = [];
/** Every line workerd or a Worker logs: errors and warnings are always printed. */
const hear = ({ level, message }) => {
  if (message.includes("abortAllDurableObjects")) interruptedAt = Date.now();
  if (verbose || level === "error" || level === "warn") console.error(message);
  logged.push(message);
  if (logged.length > 5000) logged.splice(0, logged.length - 5000);
};

// workerd flushes each write of a Durable Object to the disk and does nothing
// else meanwhile. Setting the alarm that starts a model call is such a write,
// and on the disk of a runner that has just built everything one flush can take
// seconds: the call then ran out of its 5 s to start. Miniflare keeps the
// storage in the system's temporary directory.
const memory = "/dev/shm";
const storage = mkdtempSync(join(existsSync(memory) ? memory : tmpdir(), "stavka-stack-"));
// Tear kills a model's processes a few milliseconds after its last trial, and
// what is left in memory then stays there. So a process of its own group
// removes the storage: its stdin closes when this process ends, however it does.
spawn("sh", ["-c", 'cat; sleep 1; rm -rf "$0"', storage], {
  detached: true,
  stdio: ["pipe", "ignore", "ignore"],
});
process.env.TMPDIR = storage;

/** The documented settings of a service, with those a test chose; one it made null is absent. */
const withChosen = (name, settings) =>
  Object.fromEntries(
    Object.entries({ ...settings, ...JSON.parse(process.env[name] ?? "{}") }).filter(
      ([, value]) => value !== null,
    ),
  );

/** The services of the app beside the host agent: the Workers below, or what a test has there. */
const appServices =
  servicesAt === undefined
    ? app.worker.serviceBindings
    : Object.fromEntries(
        Object.keys(app.worker.serviceBindings).map((binding) => [
          binding,
          (request) => forward(request, `${servicesAt}/${binding}`),
        ]),
      );

const options = {
  host: "127.0.0.1",
  port: 0,
  ...(verbose ? { log: new Log(LogLevel.DEBUG) } : {}),
  handleStructuredLogs: hear,
  workers: [
    {
      ...app.worker,
      bindings: withChosen("APP_VARS", {
        ...app.vars,
        // The Access stand-in: issuer of the JWT and origin of the JWKS.
        ACCESS_TEAM_DOMAIN: controlUrl,
        ACCESS_AUD: audience,
        OWNER_EMAILS: ownerEmail,
        // With the newline a secret piped from a file ends in.
        GAME_BEARER: `${gameBearer}\n`,
        HOST_AGENT_BEARER: `${hostBearer}\n`,
      }),
      serviceBindings: { ...appServices, HOST_AGENT: forwardToHost },
      ...appAssets,
    },
    {
      ...commanderWorker,
      bindings: withChosen("COMMANDER_VARS", commander.vars),
      unsafeDirectSockets: [
        { host: "127.0.0.1", port: 0 },
        { host: "127.0.0.1", port: 0, entrypoint: "Work" },
      ],
    },
    {
      ...inferenceWorker,
      bindings: withChosen("INFERENCE_VARS", inference.vars),
      // What a service binding reaches, on a socket of its own for the tests.
      unsafeDirectSockets: [{ host: "127.0.0.1", port: 0 }],
      // The real binding, with this process where Cloudflare would be.
      ai: {
        binding: inference.config.ai.binding,
        remoteProxyConnectionString: new URL(`${controlUrl}/workers-ai`),
      },
    },
    // workerd's own switch for an eviction that does not wait for open calls.
    {
      name: "evict",
      modules: true,
      compatibilityFlags: ["unsafe_module"],
      script: `import unsafe from "workerd:unsafe";
        export default {
          async fetch() {
            await unsafe.abortAllDurableObjects();
            return new Response(null, { status: 204 });
          },
        };`,
      unsafeDirectSockets: [{ host: "127.0.0.1", port: 0 }],
    },
  ],
};
// The app is the first; the others would have nobody to ask them.
if (servicesAt !== undefined) options.workers.splice(1);
const miniflare = new Miniflare(convertV4MiniflareOptions(options));

const appUrl = String(await miniflare.ready).replace(/\/$/, "");
const inferenceUrl =
  servicesAt === undefined
    ? String(await miniflare.unsafeGetDirectURL(inference.config.name)).replace(/\/$/, "")
    : `${servicesAt}/INFERENCE`;

process.stdout.write(
  `${JSON.stringify({
    appUrl,
    inferenceUrl,
    controlUrl,
    issuer: controlUrl,
    audience,
    ownerEmail,
    gameBearer,
    hostBearer,
    privateJwk,
  })}\n`,
);

const stop = async () => {
  control.close();
  await miniflare.dispose().catch(() => {});
  process.exit(0);
};
process.stdin.on("end", stop);
process.stdin.on("close", stop);
process.stdin.resume();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
