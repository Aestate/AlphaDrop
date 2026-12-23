import { Component, type RefObject } from "react";

type Props = {
  root: RefObject<HTMLDivElement>;
  geometry: string;
  folder?: string | null;
  active: boolean;
  ready: boolean;
};
type Snapshot = Map<HTMLElement, DOMRect> | "folder" | null;
const ease = "cubic-bezier(.2,.75,.25,1)";
const images = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>(".media-image"));

// React's before-mutation phase captures actual on-screen positions, including
// an interrupted animation. Only a deliberate layout change incurs these reads.
export class GalleryMotion extends Component<Props, {}, Snapshot> {
  private running = new Set<Animation>();
  private revision = 0;
  private waiting?: AbortController;

  componentDidMount() {
    if (this.props.active && this.props.ready) this.schedule("folder");
  }

  getSnapshotBeforeUpdate(prev: Props): Snapshot {
    const { root, geometry, folder, active, ready } = this.props;
    if (!active || !ready) return null;
    if (!prev.active || !prev.ready || folder !== prev.folder) return "folder";
    if (geometry === prev.geometry) return null;
    const el = root.current;
    if (!el?.clientWidth || matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    return new Map(images(el).map(img => [img, img.getBoundingClientRect()]));
  }

  componentDidUpdate(_prev: Props, _state: {}, before: Snapshot) {
    if (!this.props.active || !this.props.ready) {
      if (this.running.size || this.waiting) this.stop();
      return;
    }
    if (before) this.schedule(before);
  }

  private schedule(before: NonNullable<Snapshot>) {
    this.stop();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const revision = this.revision;
    // Wait for the virtualizer to restore its anchor, still before paint.
    queueMicrotask(() => {
      const el = this.props.root.current;
      if (revision !== this.revision || !this.props.active || !this.props.ready || !el?.clientWidth) return;
      const bounds = el.getBoundingClientRect();
      const visible = (r: DOMRect) => r.bottom > bounds.top && r.top < bounds.bottom;
      const targets = images(el).map(img => ({ img, rect: img.getBoundingClientRect() }));
      if (before === "folder") {
        this.drop(targets.filter(({ rect }) => rect.width && visible(rect)), bounds);
        return;
      }
      for (const { img, rect } of targets) {
        const old = before.get(img);
        if (!rect.width || (!visible(rect) && !(old && visible(old)))) continue;
        const cell = img.closest<HTMLElement>(".virtual-media-cell")!;
        if (!old?.width) {
          this.play(cell, [
            { opacity: 0, transform: "scale(.94)" },
            { opacity: 1, transform: "none" },
          ], "grid-enter");
          continue;
        }
        const dx = old.x - rect.x;
        const dy = old.y - rect.y;
        const sx = old.width / rect.width;
        const sy = old.height / rect.height;
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(old.width - rect.width) +
            Math.abs(old.height - rect.height) < 1) continue;
        // Scale uniformly. Clip the old frame when moving between aspect ratios
        // so a portrait never stretches sideways on the way to a list row.
        const scale = Math.max(sx, sy);
        const left = (rect.width - old.width / scale) / 2;
        const top = (rect.height - old.height / scale) / 2;
        const x = dx + (old.width - rect.width) / 2;
        const y = dy + (old.height - rect.height) / 2;
        const reshape = Math.abs(sx - sy) > .015;
        this.play(img, [
          { transform: `translate(${x}px,${y}px) scale(${scale})`,
            clipPath: reshape ? `inset(${top}px ${left}px round 4px)` : "none" },
          { transform: "none", clipPath: reshape ? "inset(0px 0px round 4px)" : "none" },
        ], "grid-reflow");
      }
      if (this.running.size) el.classList.add("reflowing");
    });
  }

  // Stagger gently from the top left. Compress the stagger on dense screens
  // so the last visible image starts within 300 ms, regardless of album size.
  private drop(targets: { img: HTMLElement; rect: DOMRect }[], bounds: DOMRect) {
    if (!targets.length) return;
    const rows = new Map<number, number>();
    const wave = targets.map(({img, rect}) => {
      const row = Math.round(rect.top);
      if (!rows.has(row)) rows.set(row, rows.size);
      const column = Math.max(0, Math.round((rect.left - bounds.left - 16) / (rect.width + 4)));
      const delay = rows.get(row)! * 52 + column * 22;
      return { thumb: img.querySelector<HTMLElement>(".thumb"), delay };
    });
    const speed = Math.min(1, 300 / Math.max(1, ...wave.map(tile => tile.delay)));
    // Animate the photo inside its crop, leaving the filename, badges and
    // neighbouring tiles in place. Never spend the entrance on a placeholder.
    const { signal } = this.waiting = new AbortController();
    const start = performance.now();
    for (const {thumb, delay} of wave) {
      if (!thumb) continue;
      const enter = () => {
        if (signal.aborted || !thumb.isConnected ||
            matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        // Decoding counts towards the stagger. A late image starts immediately.
        const remaining = Math.max(0, Math.round(start + delay * speed - performance.now()));
        this.play(thumb, [
          { opacity: 0, transform: "scale(1.045)" },
          { opacity: 1, transform: "scale(1)" },
        ], "folder-enter", remaining);
      };
      const photo = thumb.querySelector("img");
      if (photo?.complete && photo.naturalWidth) enter();
      else thumb.addEventListener("load", enter, { capture: true, once: true, signal });
    }
  }

  private play(node: HTMLElement, frames: Keyframe[], id: string, delay = 0) {
    const animation = node.animate(frames, {
      id, duration: id === "folder-enter" ? 340 : 190, delay,
      easing: ease, fill: "backwards",
    });
    this.running.add(animation);
    animation.onfinish = animation.oncancel = () => {
      this.running.delete(animation);
      if (!this.running.size) this.props.root.current?.classList.remove("reflowing");
    };
  }

  private stop() {
    this.revision++;
    this.waiting?.abort();
    this.waiting = undefined;
    for (const animation of this.running) animation.cancel();
    this.running.clear();
    this.props.root.current?.classList.remove("reflowing");
  }

  componentWillUnmount() { this.stop(); }
  render() { return null; }
}
