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
//   Alarm               An alarm can be late, as Cloudflare documents of its own: a
//                       request to the inference Worker with the header
//                       `tear-late-alarm` holds that Worker's alarms back for so
//                       many milliseconds.
//   Eviction            On request every Durable Object stops as it is and
//                       starts again from its storage with the next request.
//   Older storage       On request a session's storage is put back into the form
//                       an older Commander left it in: tables it did not have
//                       go, and the documents it kept in their place are put in.
//   Assets              The built UI (`pnpm build`), served as the app's
//                       `assets` block says, when it has been built.
//   Storage             In memory, where the system has a file system for that
//                       (`/dev/shm`). Cloudflare's storage does not wait for
//                       the disk of a CI runner; here every write would.
//
// Protocol with the parent: one JSON line on stdout once everything listens,
// then the process runs until its stdin closes.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
      fetch(request) {
        const late = Number(request.headers.get("tear-late-alarm"));
        if (late > 0) this.#heldUntil = Date.now() + late;
        return super.fetch(request);
      }
      async alarm() {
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
const ai = { received: 0, finished: 0 };

/** Where the host agent's requests go. `null`: nowhere, as with the tunnel down. */
let hostTarget = null;
const hostAgent = { received: 0 };

/**
 * One request of the app's `HOST_AGENT` binding, forwarded as it came: the
 * method, path, query, headers (the app's bearer among them) and body.
 * cloudflared answers 502 when nothing listens behind it.
 */
const forwardToHost = async (request) => {
  hostAgent.received += 1;
  if (hostTarget === null) {
    return new Response("stand-in: no host agent behind the tunnel", { status: 502 });
  }
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  const body =
    request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  try {
    const upstream = await fetch(`${hostTarget}${url.pathname}${url.search}`, {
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
    return new Response("stand-in: the host agent did not answer", { status: 502 });
  }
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
  try {
    if (await answerFromScript(call, response)) return;
    if (aiTarget === null) {
      const body = JSON.parse(text);
      return json(response, 200, defaultAnswer(headers["cf-consn-model-id"] ?? "", body.inputs));
    }
    const asked = new URL(String(request.headers["mf-url"] ?? "https://workers-binding.ai/run"));
    const abort = new AbortController();
    response.on("close", () => abort.abort());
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
    if (!response.headersSent) json(response, 502, { error: `stand-in: ${String(cause)}` });
  } finally {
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
  if (url.pathname === "/__control/evict" && request.method === "POST") {
    return void evict()
      .then((ok) => json(response, ok ? 200 : 500, { ok }))
      .catch((cause) => json(response, 500, { error: String(cause) }));
  }
  // What a session stored under an older Commander: documents in place of tables.
  if (url.pathname === "/__control/older-storage" && request.method === "POST") {
    return void readBody(request)
      .then(async (text) => {
        const { session, documents, without } = JSON.parse(text);
        await evict();
        const found = editSession(session, documents, without);
        // One that an alarm started meanwhile read the storage before the edit.
        await evict();
        json(response, found ? 200 : 404, { ok: found });
      })
      .catch((cause) => json(response, 500, { error: String(cause) }));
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
  if (scriptControl(url, request, response, readBody, json)) return;
  return json(response, 404, { error: "no such stand-in route" });
});

await new Promise((done) => control.listen(0, "127.0.0.1", done));
const controlUrl = `http://127.0.0.1:${control.address().port}`;

// STACK_VERBOSE=1 prints what the Workers log, for debugging a model. Stdout
// carries the one line the parent reads, so the log goes to stderr.
const verbose = process.env.STACK_VERBOSE === "1";
if (verbose) console.log = console.error;

// workerd flushes each write of a Durable Object to the disk and does nothing
// else meanwhile. Setting the alarm that starts a model call is such a write,
// and on the disk of a runner that has just built everything one flush can take
// seconds: the call then ran out of its 5 s to start. Miniflare keeps the
// storage in the system's temporary directory.
const memory = "/dev/shm";
const storage = mkdtempSync(join(existsSync(memory) ? memory : tmpdir(), "stavka-stack-"));
process.once("exit", () => rmSync(storage, { recursive: true, force: true }));
process.env.TMPDIR = storage;

const options = {
  host: "127.0.0.1",
  port: 0,
  ...(verbose ? { log: new Log(LogLevel.DEBUG) } : {}),
  workers: [
    {
      ...app.worker,
      bindings: {
        ...app.vars,
        // The Access stand-in: issuer of the JWT and origin of the JWKS.
        ACCESS_TEAM_DOMAIN: controlUrl,
        ACCESS_AUD: audience,
        OWNER_EMAILS: ownerEmail,
        // With the newline a secret piped from a file ends in.
        GAME_BEARER: `${gameBearer}\n`,
        HOST_AGENT_BEARER: `${hostBearer}\n`,
      },
      serviceBindings: { ...app.worker.serviceBindings, HOST_AGENT: forwardToHost },
      ...appAssets,
    },
    {
      ...commander.worker,
      // COMMANDER_VARS: the Commander's documented tuning variables
      // (services/commander/README.md), chosen by the test.
      bindings: { ...commander.vars, ...JSON.parse(process.env.COMMANDER_VARS ?? "{}") },
    },
    {
      ...inferenceWorker,
      bindings: inference.vars,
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
// APP_WITHOUT: a variable of the app the operator has not set.
delete options.workers[0].bindings[process.env.APP_WITHOUT];
const miniflare = new Miniflare(convertV4MiniflareOptions(options));

const appUrl = String(await miniflare.ready).replace(/\/$/, "");
const inferenceUrl = String(await miniflare.unsafeGetDirectURL(inference.config.name)).replace(
  /\/$/,
  "",
);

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

/** Every Durable Object stops as it is; false when workerd would not. */
const evict = async () => (await fetch(await miniflare.unsafeGetDirectURL("evict"))).ok;

/** Drops the tables `without` of the session's storage and puts in the documents; false when it has none. */
const editSession = (session, documents, without) => {
  for (const file of globSync(join(storage, "**/*-CommanderSession/*.sqlite"))) {
    const database = new DatabaseSync(file, { timeout: 2000 });
    try {
      if (!database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'documents'").get()) continue;
      const meta = database.prepare("SELECT body FROM documents WHERE name = 'meta'").get();
      if (meta === undefined || JSON.parse(meta.body).session_id !== session) continue;
      for (const table of without) database.exec(`DROP TABLE IF EXISTS ${table}`);
      const put = database.prepare("INSERT OR REPLACE INTO documents (name, body) VALUES (?, ?)");
      for (const [name, body] of Object.entries(documents)) put.run(name, JSON.stringify(body));
      return true;
    } finally {
      database.close();
    }
  }
  return false;
};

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
