import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { GalleryMotion } from "./GalleryMotion";
import "./VirtualGallery.css";

export type VirtualGroup<T> = { key: string; items: T[]; collapsed?: boolean };
type Layout = {
  key: string;
  top: number;
  height: number;
  columns: number;
  step: number;
};
const HEADER = 36;
const TOP = 6;
const BOTTOM = 8;
const GAP = 4;

const MIN_COLUMNS = 3;
const MAX_COLUMNS = 9;
const GRID_KEY = "alphadrop.grid";
type GridMode = "landscape" | "square" | "fit";
type GridPreference = { columns: number; mode: GridMode };

function readGrid(): GridPreference {
  try {
    const saved = JSON.parse(localStorage.getItem(GRID_KEY) ?? "null");
    if (Number.isInteger(saved?.columns) && saved.columns >= MIN_COLUMNS &&
        saved.columns <= MAX_COLUMNS) {
      const { columns, mode, fit } = saved;
      if (mode === "landscape" || mode === "square" || mode === "fit") {
        return { columns, mode };
      }
      // Preserve the framing last saved by 1.12.6.
      if (typeof fit === "boolean") return { columns, mode: fit ? "fit" : "square" };
    }
  } catch {
    // Invalid or unavailable preferences fall back to the default view.
  }
  return { columns: 5, mode: "landscape" };
}

export function useGridColumns() {
  const [grid, setGrid] = useState(readGrid);
  const update = (next: GridPreference) => {
    setGrid(next);
    try {
      localStorage.setItem(GRID_KEY, JSON.stringify(next));
    } catch {
      // Keep the preference for this session.
    }
  };
  return {
    ...grid,
    min: MIN_COLUMNS,
    max: MAX_COLUMNS,
    setColumns: (columns: number) => update({ ...grid, columns }),
    setMode: (mode: GridMode) => update({ ...grid, mode }),
  };
}

export type GridColumns = ReturnType<typeof useGridColumns>;

// Search the first group whose bottom extends beyond the viewport boundary.
function firstVisible(layout: Layout[], boundary: number) {
  let lo = 0,
    hi = layout.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (layout[mid].top + layout[mid].height <= boundary) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function anchoredTop(old: Layout[], layout: Layout[], before: number, total: number, height: number) {
  const anchor = old[firstVisible(old, before)];
  const next = anchor && layout.find(entry => entry.key === anchor.key);
  if (!next) return 0;
  const offset = before - anchor.top;
  const body = Math.max(0, offset - HEADER - TOP);
  const item = Math.floor(body / anchor.step) * anchor.columns;
  const position = offset < HEADER + TOP ? offset :
    HEADER + TOP + Math.floor(item / next.columns) * next.step +
    (body % anchor.step) / anchor.step * next.step;
  return Math.max(0, Math.min(total - height, next.top + Math.min(position, next.height - HEADER)));
}

export function VirtualGallery<G extends VirtualGroup<unknown>>({
  groups,
  view,
  renderHeader,
  renderItem,
  itemKey,
  empty,
  folder,
  active,
  bodyHeight = 34,
  grid,
}: {
  groups: G[];
  view: "grid" | "list";
  renderHeader: (group: G) => ReactNode;
  renderItem: (item: G["items"][number], group: G) => ReactNode;
  itemKey: (item: G["items"][number]) => string | number;
  empty?: ReactNode;
  folder?: string | null;
  active: boolean;
  bodyHeight?: number;
  grid: GridColumns;
}) {
  const { columns: gridColumns, mode } = grid;
  const fit = mode === "fit";
  const landscape = mode === "landscape";
  const root = useRef<HTMLDivElement>(null);
  // Switching between square modes changes only the photo crop.
  const previousMode = useRef(mode);
  useLayoutEffect(() => {
    const last = previousMode.current;
    previousMode.current = mode;
    if (last === mode || last === "landscape" || landscape) return;
    const element = root.current;
    if (!element?.clientWidth || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Read interrupted transitions before writing new keyframes.
    const scales = new Map<Element, number>();
    for (const animation of element.getAnimations({ subtree: true })) {
      const effect = animation.effect;
      if (animation.id !== "grid-fit" || !(effect instanceof KeyframeEffect) || !effect.target) continue;
      scales.set(effect.target, Number(getComputedStyle(effect.target).scale));
    }
    const images = element.querySelectorAll<HTMLImageElement>(".virtual-media-grid:not(.list) .thumb img");
    for (const img of images) {
      const { naturalWidth: w, naturalHeight: h } = img;
      if (!w || !h || w === h) continue;
      const cover = Math.max(w / h, h / w);
      const from = scales.get(img) || (fit ? cover : 1);
      img.animate(
        [{ objectFit: "contain", scale: from }, { objectFit: "contain", scale: fit ? 1 : cover }],
        { id: "grid-fit", duration: 200, easing: "cubic-bezier(.2,.7,.3,1)" },
      );
    }
  }, [mode, fit, landscape]);

  const previous = useRef<Layout[]>([]);
  const savedScroll = useRef(0);
  const hidden = useRef(false);
  const [viewport, setViewport] = useState({ width: 900, height: 600 });
  const [scrollTop, setScrollTop] = useState(0);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      if (!element.clientWidth || !element.clientHeight) {
        hidden.current = true;
        return;
      }
      if (hidden.current) {
        element.scrollTop = savedScroll.current;
        setScrollTop(element.scrollTop);
        hidden.current = false;
      }
      setViewport({ width: element.clientWidth, height: element.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const { layout, total, columns, itemHeight, step } = useMemo(() => {
    const width = Math.max(1, viewport.width - 32);
    const columns = view === "list" ? 1 : gridColumns;
    const itemWidth = (width - (columns - 1) * GAP) / columns;
    const itemHeight =
      view === "list" ? Math.max(66, bodyHeight + 24) : itemWidth * (landscape ? 2 / 3 : 1);
    const step = itemHeight + (view === "list" ? 5 : GAP);
    let total = 0;
    const layout = groups.map((group) => {
      const rows = group.collapsed
        ? 0
        : Math.ceil(group.items.length / columns);
      const height =
        HEADER + (rows ? TOP + rows * step - (step - itemHeight) + BOTTOM : 0);
      const entry = { key: group.key, top: total, height, columns, step };
      total += height;
      return entry;
    });
    return { layout, total, columns, itemHeight, step };
  }, [groups, viewport, view, bodyHeight, gridColumns, landscape]);

  // Render the destination rows in the first pass, even deep in a large library.
  // Otherwise a change in density briefly unmounts the very images being moved.
  const previousFolder = useRef(folder);
  const top = previousFolder.current !== folder ? 0 :
    previous.current === layout ? scrollTop :
    anchoredTop(previous.current, layout, savedScroll.current, total, viewport.height);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element?.clientWidth || !element.clientHeight) return;
    previousFolder.current = folder;
    previous.current = layout;
    element.scrollTop = top;
    savedScroll.current = element.scrollTop;
    setScrollTop(element.scrollTop);
  }, [layout, folder]);

  const start = firstVisible(layout, Math.max(0, top - 420));
  const end = Math.min(
    layout.length,
    firstVisible(layout, top + viewport.height + 420) + 1,
  );
  return (
    <div
      ref={root}
      data-fit={fit}
      data-mode={mode}
      className="gallery-content virtual-gallery min-h-0 flex-1 overflow-y-auto"
      onScroll={(event) => {
        const element = event.currentTarget;
        if (!element.clientWidth || !element.clientHeight) return;
        savedScroll.current = element.scrollTop;
        setScrollTop(element.scrollTop);
      }}
    >
      <GalleryMotion root={root} folder={folder} active={active} ready={!!groups.length}
        geometry={view === "list" ? view : gridColumns + (landscape ? "-wide" : "-square")} />
      {!groups.length ? (
        empty
      ) : (
        <div className="virtual-gallery-space" style={{ height: total }}>
          {layout.slice(start, end).map((entry, offset) => {
            const group = groups[start + offset];
            const rows = group.collapsed
              ? 0
              : Math.ceil(group.items.length / columns);
            const firstRow = Math.min(
              rows,
              Math.max(
                0,
                Math.floor((top - 420 - entry.top - HEADER - TOP) / step),
              ),
            );
            const lastRow = Math.min(
              rows,
              Math.max(
                firstRow,
                Math.ceil(
                  (top +
                    viewport.height +
                    420 -
                    entry.top -
                    HEADER -
                    TOP) /
                    step,
                ),
              ),
            );
            return (
              <section
                key={group.key}
                className="date-group virtual-date-group"
                style={{ top: entry.top, height: entry.height }}
              >
                {renderHeader(group)}
                {!group.collapsed && (
                  <div
                    className={`media-grid virtual-media-grid ${view === "list" ? "list" : ""}`}
                    style={{
                      top: HEADER + TOP + firstRow * step,
                      gridTemplateColumns: view === "list"
                        ? "minmax(0, 1fr)"
                        : `repeat(${columns}, minmax(0, 1fr))`,
                      justifyContent: "start",
                      gridAutoRows: itemHeight,
                      gap: view === "list" ? 5 : GAP,
                    }}
                  >
                    {group.items
                      .slice(firstRow * columns, lastRow * columns)
                      .map((item) => (
                        <div
                          className="virtual-media-cell"
                          key={itemKey(item)}
                          style={{ height: itemHeight }}
                        >
                          {renderItem(item, group)}
                        </div>
                      ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
