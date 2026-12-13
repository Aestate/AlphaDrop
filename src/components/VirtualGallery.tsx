import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
const TOP = 12;
const BOTTOM = 16;
const GAP = 12;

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

export function VirtualGallery<G extends VirtualGroup<unknown>>({
  groups,
  view,
  renderHeader,
  renderItem,
  itemKey,
  empty,
  bodyHeight = 34,
  thumbnailWidth = 170,
}: {
  groups: G[];
  view: "grid" | "list";
  renderHeader: (group: G) => ReactNode;
  renderItem: (item: G["items"][number], group: G) => ReactNode;
  itemKey: (item: G["items"][number]) => string | number;
  empty?: ReactNode;
  bodyHeight?: number;
  thumbnailWidth?: number;
}) {
  const root = useRef<HTMLDivElement>(null);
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
    const columns =
      view === "list"
        ? 1
        : Math.max(1, Math.floor((width + GAP) / (thumbnailWidth + GAP)));
    const itemHeight =
      view === "list"
        ? Math.max(66, bodyHeight + 24)
        : (((width - (columns - 1) * GAP) / columns) * 2) / 3 + bodyHeight;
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
  }, [groups, viewport.width, view, bodyHeight, thumbnailWidth]);

  useLayoutEffect(() => {
    const element = root.current;
    const old = previous.current;
    previous.current = layout;
    if (!element || !element.clientWidth || !element.clientHeight) return;
    if (!old.length || !layout.length) {
      savedScroll.current = element.scrollTop;
      setScrollTop(element.scrollTop);
      return;
    }
    const anchor = old[firstVisible(old, element.scrollTop)];
    const next = anchor && layout.find((entry) => entry.key === anchor.key);
    if (anchor && next) {
      const offset = Math.max(0, element.scrollTop - anchor.top - HEADER - TOP);
      const item = Math.floor(offset / anchor.step) * anchor.columns;
      const withinRow = offset % anchor.step;
      const headerOffset = element.scrollTop - anchor.top;
      const newOffset =
        headerOffset < HEADER + TOP
          ? headerOffset
          : HEADER +
            TOP +
            Math.floor(item / next.columns) * next.step +
            Math.min(withinRow, next.step - 1);
      element.scrollTop =
        next.top + Math.min(newOffset, Math.max(0, next.height - HEADER));
    } else {
      element.scrollTop = 0;
    }
    savedScroll.current = element.scrollTop;
    setScrollTop(element.scrollTop);
  }, [layout]);

  const start = firstVisible(layout, Math.max(0, scrollTop - 420));
  const end = Math.min(
    layout.length,
    firstVisible(layout, scrollTop + viewport.height + 420) + 1,
  );
  return (
    <div
      ref={root}
      className="gallery-content virtual-gallery min-h-0 flex-1 overflow-y-auto"
      onScroll={(event) => {
        const element = event.currentTarget;
        if (!element.clientWidth || !element.clientHeight) return;
        savedScroll.current = element.scrollTop;
        setScrollTop(element.scrollTop);
      }}
    >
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
                Math.floor((scrollTop - 420 - entry.top - HEADER - TOP) / step),
              ),
            );
            const lastRow = Math.min(
              rows,
              Math.max(
                firstRow,
                Math.ceil(
                  (scrollTop +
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
                      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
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
