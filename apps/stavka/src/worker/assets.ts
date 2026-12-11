import { errorBody } from "@stavka/operator-api";
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { Bindings, type FetchBinding } from "./upstream";

const noStore = { "cache-control": "no-store" } as const;

const notFound = HttpServerResponse.jsonUnsafe(errorBody("NOT_FOUND", "No such API route"), {
  status: 404,
  headers: noStore,
});

const assetsUnavailable = HttpServerResponse.jsonUnsafe(
  errorBody("ASSETS_UNAVAILABLE", "The operator UI assets are unavailable"),
  { status: 503, headers: noStore },
);

/** An unknown `/api/...` path is a JSON 404, never the single-page app's HTML. */
const ApiFallback = HttpRouter.route("*", "/api/*", notFound);

/**
 * Everything else is the operator UI, served from Worker assets (which answer
 * unknown paths with `index.html`). The Access gate has already run.
 */
const assetsRoute = (assets: FetchBinding | undefined) =>
  HttpRouter.route("*", "/*", (request) =>
    Effect.gen(function* () {
      if (assets === undefined) return assetsUnavailable;
      const webRequest = yield* HttpServerRequest.toWeb(request);
      const response = yield* Effect.tryPromise(() => assets.fetch(webRequest));
      return HttpServerResponse.fromWeb(response).pipe(
        HttpServerResponse.setHeaders({
          "x-content-type-options": "nosniff",
          "x-frame-options": "DENY",
          "referrer-policy": "same-origin",
        }),
      );
    }).pipe(Effect.catch(() => Effect.succeed(assetsUnavailable))),
  );

export const StaticRoutesLive = HttpRouter.addAll(
  Effect.gen(function* () {
    const bindings = yield* Bindings;
    return [ApiFallback, assetsRoute(bindings.ASSETS)];
  }),
);
