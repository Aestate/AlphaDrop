import { flushSync } from "react-dom";

let active: ViewTransition | undefined;

// Keep the outgoing frame visible until the incoming preview has its real
// dimensions. A slow card must not indefinitely block the viewer controls.
function waitForFrame(canvas: HTMLElement | null) {
  if (!canvas || canvas.dataset.ready === "true") return;
  return new Promise<void>(resolve => {
    const finish = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      resolve();
    };
    const observer = new MutationObserver(finish);
    const timer = window.setTimeout(finish, 280);
    observer.observe(canvas, { attributes: true, attributeFilter: ["data-ready"] });
  });
}

export async function slidePhoto(delta: number, right: boolean, change: () => void) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  const root = document.documentElement;
  active?.skipTransition();
  root.dataset.slide = delta > 0 ? "next" : "previous";
  root.dataset.pane = right ? "right" : "left";
  const selector = right ? ".viewer-comparison" : ".viewer-stage:not(.viewer-comparison)";
  const transition = document.startViewTransition(() => {
    flushSync(change);
    return waitForFrame(document.querySelector<HTMLElement>(selector + " .viewer-canvas"));
  });
  active = transition;
  const clean = () => {
    if (active !== transition) return;
    active = undefined;
    delete root.dataset.slide;
    delete root.dataset.pane;
  };
  void transition.ready.catch(() => {});
  void transition.finished.then(clean, clean);
  await transition.updateCallbackDone;
}
