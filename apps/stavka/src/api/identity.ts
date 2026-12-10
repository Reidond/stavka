import { Context } from "effect";

export interface AccessIdentity {
  /** The Access `sub`, or the client id of a service token. */
  readonly subject: string;
  /** Lower-cased email of a signed-in person; `null` for a service token. */
  readonly email: string | null;
  /** True when Access admitted a service token rather than a person. */
  readonly serviceToken: boolean;
}

/** The verified Access identity of the current request. Provided by the Access gate. */
export class CurrentIdentity extends Context.Service<CurrentIdentity, AccessIdentity>()(
  "stavka/app/CurrentIdentity",
) {}
