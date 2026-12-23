import { Data } from "effect";

/** The call itself is wrong; nothing was done. */
export class Usage extends Data.TaggedError("Usage")<{ readonly message: string }> {}

/** What the tool needs is not there: no client, no server, no report. */
export class NotReady extends Data.TaggedError("NotReady")<{ readonly message: string }> {}

/** The keyboard and mouse refused the steps before the first one, or one of them failed. */
export class HandFailed extends Data.TaggedError("HandFailed")<{ readonly message: string }> {}

/** A skill did its steps and the game does not show the result. `message` is what it saw instead. */
export class SkillFailed extends Data.TaggedError("SkillFailed")<{
  readonly skill: string;
  readonly message: string;
}> {}

export type Failure = Usage | NotReady | HandFailed | SkillFailed;
