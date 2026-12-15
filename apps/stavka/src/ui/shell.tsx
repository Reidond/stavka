import {
  CpuIcon,
  HardDrivesIcon,
  SquaresFourIcon,
  StackIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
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
  { to: "/", label: "Sessions", icon: SquaresFourIcon, pages: ["sessions", "session"] },
  { to: "/models", label: "Models", icon: CpuIcon, pages: ["models"] },
  { to: "/host", label: "Host", icon: HardDrivesIcon, pages: ["host"] },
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
      <header className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-panel px-4 py-2.5 sm:px-6">
        <RouteLink
          to="/"
          className="flex items-center gap-2 text-xl font-semibold text-fg no-underline"
        >
          <StackIcon size={26} weight="fill" aria-hidden className="text-accent" />
          Stavka
        </RouteLink>
        <nav aria-label="Sections" className="order-1 flex w-full gap-1 sm:order-0 sm:w-auto">
          {sections.map((section) => {
            const active = (section.pages as ReadonlyArray<string>).includes(route.page);
            return (
              <RouteLink
                key={section.to}
                to={section.to}
                current={active}
                className={cn(
                  "flex flex-1 items-center justify-center gap-1.5 rounded-md p-2 text-sm font-medium no-underline sm:px-3",
                  active
                    ? "bg-accent/12 text-accent"
                    : "text-fg-muted hover:bg-hover hover:text-fg",
                )}
              >
                <section.icon size={16} weight={active ? "fill" : "regular"} aria-hidden />
                {section.label}
              </RouteLink>
            );
          })}
        </nav>
        {me.data === undefined || route.page === "sessions" ? null : (
          <div className="order-last flex w-full gap-2 overflow-x-auto xl:order-0 xl:w-auto xl:flex-1 xl:justify-end-safe">
            <StatusChips />
          </div>
        )}
        <div className="ml-auto flex min-w-0 items-center justify-end gap-2 max-xl:flex-1 xl:max-w-xs">
          <RevisionBadge />
          {me.data === undefined ? null : (
            <span className="flex min-w-0 items-center gap-1.5 border-l border-line pl-3 text-xs text-fg-muted">
              <UserCircleIcon aria-hidden size={18} className="shrink-0" />
              <span className="truncate">
                {me.data.email} · {me.data.role}
              </span>
            </span>
          )}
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
