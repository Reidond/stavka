import { type RefObject, useEffect } from "react";

/** The control and everything it is in, up to `root`, from the inside out. */
const path = (control: HTMLElement, root: HTMLElement): ReadonlyArray<HTMLElement> => {
  const out: HTMLElement[] = [];
  for (let at: HTMLElement | null = control; at !== null && at !== root; at = at.parentElement) {
    out.push(at);
  }
  return out;
};

const usable = (control: HTMLElement): boolean =>
  control.isConnected && !control.matches(":disabled");

/**
 * Keeps the keyboard's place when the control that has it goes away: a button
 * that is gone once it has done its work, or a row a read took off a list. A
 * browser then puts the focus on the document, so that the next Tab starts at
 * the top of the page and a screen reader says nothing. Here it moves to the
 * nearest panel the control was in. A dialog gives the focus back to the
 * button that opened it; when that one is gone, its panel gets it.
 */
export function useKeptFocus(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const main = root.current;
    if (main === null) return;
    let place: ReadonlyArray<HTMLElement> = [];

    const entered = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) place = path(event.target, main);
    };
    const left = (event: FocusEvent) => {
      const control = event.target;
      if (event.relatedTarget !== null || !(control instanceof HTMLElement)) return;
      queueMicrotask(() => {
        // The person put the focus away, by a press on an empty place. A
        // control that is gone did not, nor did a window that is not in front.
        if (control === place[0] && usable(control) && document.activeElement !== control) {
          place = [];
        }
      });
    };
    const keep = () => {
      const [control, ...around] = place;
      if (control === undefined || usable(control)) return;
      const active = document.activeElement;
      if (active !== null && active !== document.body && active !== control) return;
      const home =
        around.find((each) => each.isConnected && each.matches("section, [role='tabpanel']")) ??
        main;
      if (!home.hasAttribute("tabindex")) home.tabIndex = -1;
      home.focus({ preventScroll: true });
    };

    const observer = new MutationObserver(keep);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
    main.addEventListener("focusin", entered);
    main.addEventListener("focusout", left);
    return () => {
      observer.disconnect();
      main.removeEventListener("focusin", entered);
      main.removeEventListener("focusout", left);
    };
  }, [root]);
}
