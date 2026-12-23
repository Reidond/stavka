import { type Polled, useNow } from "../hooks";
import { Button } from "../kit/button";
import { Banner } from "../kit/feedback";
import { retryText } from "../live-view";

/** A read that has never succeeded: why, when it is tried again on its own, and a button that reads now. */
export function ReadFailure(props: { readonly title: string; readonly read: Polled<unknown> }) {
  const now = useNow();
  const { error } = props.read;
  if (error === undefined) return null;
  return (
    <Banner
      tone="error"
      title={props.title}
      description={`${error.message} (${error.code})`}
      ticking={retryText(props.read, now)}
      action={
        <Button size="sm" variant="ghost" onClick={props.read.refresh}>
          Try again now
        </Button>
      }
    />
  );
}
