import type { ReactNode } from "react";

import type { Me } from "../api";
import { RevisionBadge } from "./components/revision-badge";
import { StatusChips } from "./components/status-chips";
import { type Polled, useNow, usePolled } from "./hooks";
import { Button } from "./kit/button";
import { cn } from "./kit/cn";
import { Banner, Empty, LoadingPane } from "./kit/feedback";
import { PageHeader, Pane } from "./kit/layout";
import { retryText } from "./live-view";
import { HostPage } from "./pages/host";
import { ModelsPage } from "./pages/models";
import { SessionPage } from "./pages/session";
import { SessionsPage } from "./pages/sessions";
import { matchRoute, type Route, RouteLink, usePath } from "./router";

const sections = [
  { to: "/", label: "Sessions", pages: ["sessions", "session"] },
  { to: "/models", label: "Models", pages: ["models"] },
  { to: "/host", label: "Host", pages: ["host"] },
] as const;

const page = (route: Route): ReactNode => {
  switch (route.page) {
    case "sessions":
      return <SessionsPage />;
    case "session":
      return <SessionPage sessionId={route.sessionId} faction={route.faction} />;
    case "models":
      return <ModelsPage />;
    case "host":
      return <HostPage />;
    case "unknown":
      return (
        <>
          <PageHeader title="Not found" />
          <Pane>
            <Empty title="No such page" description="Pick a section in the bar above." />
          </Pane>
        </>
      );
  }
};

/**
 * Who is signed in is read until a read succeeds, as the war room reads its
 * session: one read may take 8 s, and after failures the next one waits 1, 2,
 * 4 and then 8 s, so a tab opened while the API cannot be reached signs in
 * by itself once it answers.
 */
const IDENTITY_TIMEOUT_MS = 8000;
const IDENTITY_MAX_BACKOFF_MS = 8000;

/** The identity read failed; it is tried again on its own, and now on request. */
function IdentityFailure(props: { readonly me: Polled<Me> }) {
  const now = useNow();
  const { me } = props;
  if (me.error === undefined) return null;
  return (
    <Banner
      tone="error"
      title={
        me.error.code === "OWNER_REQUIRED"
          ? "This account is not an owner"
          : "The operator API could not be reached"
      }
      description={`${me.error.message} (${me.error.code}). ${retryText(me, now)}`.trim()}
      action={
        <Button size="sm" variant="ghost" onClick={me.refresh}>
          Try again now
        </Button>
      }
    />
  );
}

/**
 * The desktop shell: one fixed top bar over one content area. The bar holds
 * the sections and what the operator must see from any page: how many sessions
 * are live and who commands them, the game host's state, and today's spend.
 * The document never scrolls; each page scrolls its own panes.
 */
export function Shell() {
  const route = matchRoute(usePath());
  const me = usePolled("me", (api) => api.me.get(), undefined, {
    timeoutMs: IDENTITY_TIMEOUT_MS,
    maxBackoffMs: IDENTITY_MAX_BACKOFF_MS,
  });

  return (
    <div className="stavka-shell bg-canvas text-fg">
      <header className="flex h-11 shrink-0 items-center gap-5 border-b border-line bg-panel px-3.5">
        <RouteLink
          to="/"
          className="flex items-center gap-2 font-mono text-base/none font-semibold tracking-brand text-fg no-underline"
        >
          <span aria-hidden className="size-2 rounded-xs bg-accent" />
          STAVKA
        </RouteLink>
        <nav aria-label="Sections" className="flex gap-0.5 self-stretch">
          {sections.map((section) => {
            const active = (section.pages as ReadonlyArray<string>).includes(route.page);
            return (
              <RouteLink
                key={section.to}
                to={section.to}
                current={active}
                className={cn(
                  "flex items-center border-y-2 border-transparent px-3 font-medium no-underline hover:text-fg",
                  active ? "border-b-accent text-fg" : "text-fg-muted",
                )}
              >
                {section.label}
              </RouteLink>
            );
          })}
        </nav>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {me.data === undefined ? null : <StatusChips />}
          <RevisionBadge />
          <span className="truncate pl-1.5 text-xs text-fg-subtle">
            {me.data === undefined ? "" : `${me.data.email} · ${me.data.role}`}
          </span>
        </div>
      </header>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {me.loading ? (
          <LoadingPane />
        ) : me.data === undefined ? (
          <Pane>
            <IdentityFailure me={me} />
          </Pane>
        ) : (
          page(route)
        )}
      </main>
    </div>
  );
}
