import { Empty } from "@cloudflare/kumo/components/empty";
import { cn } from "@cloudflare/kumo/utils";
import { BroadcastIcon, CpuIcon, HardDrivesIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";

import { FailureBanner, LoadingPane, Pane } from "./components/page-state";
import { RevisionBadge } from "./components/revision-badge";
import { usePolled } from "./hooks";
import { HostPage } from "./pages/host";
import { ModelsPage } from "./pages/models";
import { SessionPage } from "./pages/session";
import { SessionsPage } from "./pages/sessions";
import { matchRoute, type Route, RouteLink, usePath } from "./router";

const sections = [
  { to: "/", label: "Sessions", icon: BroadcastIcon, pages: ["sessions", "session"] },
  { to: "/models", label: "Models", icon: CpuIcon, pages: ["models"] },
  { to: "/host", label: "Host", icon: HardDrivesIcon, pages: ["host"] },
] as const;

const title = (route: Route): string => {
  switch (route.page) {
    case "sessions":
      return "Sessions";
    case "session":
      return "War room";
    case "models":
      return "Models";
    case "host":
      return "Host";
    case "unknown":
      return "Not found";
  }
};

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
        <Pane>
          <Empty title="No such page" description="Pick a section on the left." />
        </Pane>
      );
  }
};

/**
 * The desktop shell: a fixed navigation rail and header around one content
 * area. The document never scrolls; each page scrolls its own panes.
 */
export function Shell() {
  const route = matchRoute(usePath());
  const me = usePolled("me", (api) => api.me.get());

  return (
    <div className="stavka-shell bg-kumo-canvas text-kumo-default">
      <nav
        aria-label="Sections"
        className="flex w-52 shrink-0 flex-col gap-1 border-r border-kumo-hairline bg-kumo-base p-3"
      >
        <div className="px-2 pt-1 pb-3 text-base font-semibold">Stavka</div>
        {sections.map((section) => {
          const active = (section.pages as ReadonlyArray<string>).includes(route.page);
          const Icon = section.icon;
          return (
            <RouteLink
              key={section.to}
              to={section.to}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-kumo-default no-underline hover:bg-kumo-tint",
                active && "bg-kumo-tint font-medium",
              )}
            >
              <Icon size={16} aria-hidden />
              {section.label}
            </RouteLink>
          );
        })}
        <div className="mt-auto">
          <RevisionBadge />
        </div>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-kumo-hairline bg-kumo-base px-4">
          <h1 className="m-0 text-sm font-semibold">{title(route)}</h1>
          <span className="truncate text-xs text-kumo-subtle">
            {me.data === undefined ? "" : `${me.data.email} · ${me.data.role}`}
          </span>
        </header>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {me.loading ? (
            <LoadingPane />
          ) : me.data === undefined ? (
            <Pane>
              {me.error === undefined ? null : (
                <FailureBanner
                  title={
                    me.error.code === "OWNER_REQUIRED"
                      ? "This account is not an owner"
                      : "The operator API could not be reached"
                  }
                  error={me.error}
                />
              )}
            </Pane>
          ) : (
            page(route)
          )}
        </main>
      </div>
    </div>
  );
}
