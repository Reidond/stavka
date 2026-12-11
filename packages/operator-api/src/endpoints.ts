import { Schema } from "effect";
import { HttpApi, type HttpApiClient } from "effect/unstable/httpapi";

import { OperatorApi } from "./api";

type Client = HttpApiClient.ForApi<typeof OperatorApi>;

/**
 * `group.endpoint` for every endpoint of the operator API, as a type:
 * `"sessions.grant"`, `"host.logs"`. A table keyed by it stops compiling when
 * an endpoint is added to or removed from the contract.
 */
export type OperatorEndpointKey = {
  [Group in keyof Client]: `${Group & string}.${keyof Client[Group] & string}`;
}[keyof Client];

/** One endpoint of the operator API, as the contract declares it. */
export interface OperatorEndpoint {
  readonly key: OperatorEndpointKey;
  readonly group: string;
  readonly name: string;
  readonly method: string;
  /** With the group's prefix: `/api/operator/sessions/:session_id/factions/:faction/grant`. */
  readonly path: string;
}

interface Reflected {
  readonly endpoints: ReadonlyArray<OperatorEndpoint>;
  /** Every declared error schema, with the HTTP status it is answered with. */
  readonly errors: ReadonlyArray<{
    readonly status: number;
    readonly is: (value: unknown) => boolean;
  }>;
}

const reflectContract = (): Reflected => {
  const endpoints: Array<OperatorEndpoint> = [];
  const errors: Array<Reflected["errors"][number]> = [];
  const seen = new Set<Schema.Top>();
  HttpApi.reflect(OperatorApi, {
    onGroup: () => undefined,
    onEndpoint: ({ group, endpoint, errors: declared }) => {
      endpoints.push({
        // The reflection is the runtime side of `OperatorEndpointKey`.
        key: `${group.identifier}.${endpoint.identifier}` as OperatorEndpointKey,
        group: group.identifier,
        name: endpoint.identifier,
        method: endpoint.method,
        path: endpoint.path,
      });
      for (const [status, schemas] of declared) {
        for (const schema of schemas) {
          if (seen.has(schema)) continue;
          seen.add(schema);
          errors.push({ status, is: Schema.is(schema as Schema.Schema<unknown>) });
        }
      }
    },
  });
  return { endpoints, errors };
};

let reflected: Reflected | undefined;
const contract = (): Reflected => (reflected ??= reflectContract());

/** Every endpoint of the operator API, read from the contract itself. */
export const operatorEndpoints = (): ReadonlyArray<OperatorEndpoint> => contract().endpoints;

/**
 * The HTTP status the contract answers a declared error with, found by the
 * error's own schema; `undefined` for a value no endpoint declares.
 */
export const operatorErrorStatus = (error: unknown): number | undefined =>
  contract().errors.find((declared) => declared.is(error))?.status;
