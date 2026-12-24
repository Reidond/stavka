// Pass 1. What the browser is told about an answer (`apps/stavka/README.md`,
// "Response headers"), whoever asked and whatever the answer is.
//
// - api-not-stored: no answer of the API may be stored.
// - type-not-guessed: every answer forbids the browser to take it for another
//   type than the one it names, as text of the game's in an answer could be.
// - page-runs-own-scripts: the UI's page names the policy that allows scripts
//   of its own origin only and no framing, and the page the build made obeys
//   it: each of its scripts is a file of this origin, none is inline.
import { assert, type Choice, expect, test } from "@anomaly/tear/mbt";

import {
  appHost,
  type Call,
  callOf,
  methodOf,
  OPERATOR_READS,
  OPERATOR_WRITES,
  type RouteName,
  ROUTES,
} from "./support/app.ts";
import { type Received, REFUSED } from "./support/gate.ts";

const app = appHost();
const PAGES: ReadonlyArray<RouteName> = ["page", "deep-page"];

export default test<Call, undefined, { app: typeof app }>({
  id: "app-response-headers",
  maxSteps: 10,
  hosts: { app },
  choices: (): Choice<Call>[] => [
    callOf("page", PAGES),
    callOf("read", [...OPERATOR_READS, "unknown-api"]),
    callOf("write", [...OPERATOR_WRITES, "tick", "connect"]),
  ],
  act(w, call) {
    w.hosts.app.send(call);
  },
  reply(_w, sent, raw) {
    const answer = raw as Received;
    const call = sent.action as Call;
    const what = `${methodOf(call)} ${ROUTES[call.route].path} as ${call.identity}`;
    expect({ what, guess: answer.headers["x-content-type-options"] }, "type-not-guessed").toEqual({
      what,
      guess: "nosniff",
    });
    if (!PAGES.includes(call.route)) {
      expect({ what, cache: answer.headers["cache-control"] }, "api-not-stored").toEqual({
        what,
        cache: "no-store",
      });
      return;
    }
    // Access refuses these before the page; the rest are given it.
    if (REFUSED.has(call.identity)) return;
    const policy = new Map(
      String(answer.headers["content-security-policy"] ?? "")
        .split(";")
        .map((directive) => directive.trim().split(/\s+/))
        .map(([name = "", ...sources]) => [name, sources.join(" ")]),
    );
    expect(
      {
        scripts: policy.get("script-src") ?? policy.get("default-src"),
        framed: policy.get("frame-ancestors"),
      },
      "page-runs-own-scripts",
    ).toEqual({ scripts: "'self'", framed: "'none'" });
    const scripts = [...answer.text.matchAll(/<script\b([^>]*)>([^<]*)/g)];
    assert(
      scripts.length > 0 &&
        scripts.every(([, attributes = "", inline = ""]) => {
          return / src="\/[^/]/.test(attributes) && inline.trim() === "";
        }),
      "page-runs-own-scripts",
      `${what} answered ${answer.status} with a page its own policy stops: ${answer.text.slice(0, 600)}`,
    );
  },
});
