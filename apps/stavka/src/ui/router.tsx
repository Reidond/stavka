import { type MouseEvent, type ReactNode, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
};

export const navigate = (to: string): void => {
  if (to !== window.location.pathname) window.history.pushState(null, "", to);
  for (const listener of listeners) listener();
};

export const usePath = (): string =>
  useSyncExternalStore(subscribe, () => window.location.pathname);

/** Follow the link in place unless the click asks for a new tab or window. */
export const followInPlace = (event: MouseEvent, to: string): void => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  navigate(to);
};

export function RouteLink(props: {
  readonly to: string;
  readonly className?: string;
  /** Marks the link of the section the operator is in. */
  readonly current?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <a
      href={props.to}
      className={props.className}
      aria-current={props.current === true ? "page" : undefined}
      onClick={(event) => followInPlace(event, props.to)}
    >
      {props.children}
    </a>
  );
}

export type Route =
  | { readonly page: "sessions" }
  | { readonly page: "session"; readonly sessionId: string; readonly faction: string }
  | { readonly page: "models" }
  | { readonly page: "host" }
  | { readonly page: "unknown" };

export const sessionPath = (sessionId: string, faction: string): string =>
  `/sessions/${encodeURIComponent(sessionId)}/${encodeURIComponent(faction)}`;

const decode = (part: string): string | undefined => {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
};

export const matchRoute = (path: string): Route => {
  const parts = path.split("/").filter((part) => part.length > 0);
  const [first, second, third] = parts;
  if (first === undefined || (first === "sessions" && parts.length === 1)) {
    return { page: "sessions" };
  }
  if (first === "sessions" && parts.length === 3 && second !== undefined && third !== undefined) {
    const sessionId = decode(second);
    const faction = decode(third);
    if (sessionId !== undefined && faction !== undefined) {
      return { page: "session", sessionId, faction };
    }
  }
  if (first === "models" && parts.length === 1) return { page: "models" };
  if (first === "host" && parts.length === 1) return { page: "host" };
  return { page: "unknown" };
};
