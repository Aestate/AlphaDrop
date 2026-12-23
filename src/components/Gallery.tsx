import { GallerySelectAll } from "./Controls";
import VideoPlayer from "./VideoPlayer";
import { t, translateError } from "../i18n";
import { listen } from "@tauri-apps/api/event";
import { desktop, errorText, type Progress } from "../types";
import { useEffect, useMemo, useState } from "react";
import { PhotoMenu, type MenuTarget } from "./PhotoMenu";
import { SourceBatchRemoval, sourceRemovalRequest, type SourceRemovalRequest } from "./SourceBatchRemoval";
import { Viewer } from "./Viewer";
import {
  Image as ImageIcon,
  X,
  ClipboardList,
  LoaderCircle,
  CopyCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Lock,
  LockOpen,
  AlertTriangle,
  Camera,
  FolderOpen,
} from "lucide-react";
import type { Workspace } from "../useWorkspace";
import { size } from "../types";
import type { Item } from "../types";
import { Thumb } from "./Thumb";
import { displayPath } from "../sourceDetails";
import { DeleteSelectionButton, LibraryViewOptions } from "./LibraryControls";
import { VirtualGallery, type GridColumns } from "./VirtualGallery";
export { Thumb } from "./Thumb";

function Tile({
  items,
  id,
  token,
  imageKey,
  onOpen, selected, pick, disabled,
  onEditLocks,
  onMenu,
}: {
  items: Item[];
  id: number;
  token: string;
  imageKey: string;
  onOpen?: () => void;
  selected: boolean;
  disabled: boolean;
  pick: (event: React.MouseEvent) => void;
  onEditLocks: () => void;
  onMenu: (e: React.MouseEvent, readonly: boolean, video: boolean) => void;
}) {
  const sources = items.flatMap((i) => i.sources),
    first = sources[0],
    extensions = Array.from(
      new Set(
        sources.map((s) => s.name.split(".").pop()?.toUpperCase() || s.kind),
      ),
    ),
    formats =
      extensions.includes("ARW") && extensions.length > 1
        ? ["RAW", ...extensions.filter((n) => n !== "ARW")]
        : extensions,
    stem = (first?.name || t("媒体文件")).replace(/\.[^.]+$/, ""),
    video = sources.some((s) => s.kind === "video" || s.kind === "proxy"),
    duplicate = items.some((i) => i.sources.length > 1),
    exists = items.some((i) => i.action === "exists"),
    protectedFile = sources.some((s) => s.readonly),
    mixed = protectedFile && sources.some((s) => !s.readonly),
    lockState = mixed
      ? t("部分已保护")
      : protectedFile
        ? t("已保护")
        : t("未保护"),
    warning =
      items.some((i) => i.conflict) ||
      sources.some((s) => s.time_source.toLowerCase().includes("mtime"));
  const details = [
    ...sources.map((s) =>
      [
        displayPath(s.path),
        size(s.size),
        s.time.slice(0, 19).replace("T", " "),
      ].join(" · "),
    ),
    ...items.map((i) => "→ " + displayPath(i.target)),
    items.some((i) => i.sources.length > 1) ? t("双卡同源去重") : "",
    exists ? t("目标已存在") : "",
    protectedFile ? t("受保护文件将保留在原处") : "",
    items.some((i) => i.conflict) ? t("重名已处理") : "",
    sources.some((s) => s.time_source === "mtime")
      ? t("拍摄时间缺失，使用文件修改时间")
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <article
      className={`media import-media ${selected ? "is-selected" : ""} ${exists ? "existing" : ""} ${onOpen ? "cursor-zoom-in" : ""}`}
      title={details}
      onContextMenu={(e) => onMenu(e, protectedFile, video)}
    >
      <button
        type="button"
        className="media-open"
        aria-label={onOpen ? t("查看 {name}", { name: stem }) : undefined}
        onClick={onOpen}
        disabled={disabled || !onOpen}
      >
        <div className="media-image">
          <Thumb token={token} imageKey={imageKey} group={id} video={video} />
          <span className="format-badge">{formats.join("+")}</span>
          <span className="media-status">
            {duplicate && (
              <span aria-label={t("双卡去重")}>
                <CopyCheck size={11} />
              </span>
            )}
            {exists && (
              <span aria-label={t("已存在")}>
                <Check size={11} />
              </span>
            )}
            {warning && (
              <span>
                <AlertTriangle size={11} />
              </span>
            )}
          </span>
        </div>
        <div className="media-body">
          <span>{stem}</span>
          <small className="list-detail">
            {formats.join("+")} ·{" "}
            {size(items.reduce((n, i) => n + (i.sources[0]?.size || 0), 0))} ·{" "}
            {Array.from(new Set(sources.map((s) => s.card))).join(" / ")}
          </small>
        </div>
      </button>
      <button type="button" className="media-selection-check" role="checkbox" aria-checked={selected}
        aria-label={t(selected ? "取消选择 {name}" : "选择 {name}", { name: stem })}
        disabled={disabled} onClick={pick}>
        {selected && <Check size={12} strokeWidth={3} />}
      </button>
      <button
        type="button"
        className={"media-lock-action" + (protectedFile ? " protected" : "")}
        title={lockState + " · " + t("管理保护")}
        aria-label={t("管理 {name} 的保护", { name: stem })}
        onClick={onEditLocks}
      >
        {protectedFile ? <Lock size={14} /> : <LockOpen size={14} />}
      </button>
    </article>
  );
}
function ScanStatus() {
  const [show, setShow] = useState(false);
  const [p, set] = useState<Progress>();
  useEffect(() => {
    const timer = window.setTimeout(() => setShow(true), 900);
    const sub = desktop
      ? listen<Progress>("progress", ({ payload }) => {
          if (payload.phase === "scan") set(payload);
        })
      : null;
    return () => {
      clearTimeout(timer);
      void sub?.then((stop) => stop());
    };
  }, []);
  if (!show) return null;
  return (
    <div className="flex h-full items-center justify-center muted text-xs tabular-nums">
      {p && p.done === p.total
        ? t("正在比对文件")
        : p?.file_total
          ? t("正在读取 {done} / {total}", {
              done: p.file_done,
              total: p.file_total,
            })
          : t("正在扫描来源")}
    </div>
  );
}

export function Gallery({ ui, grid }: { ui: Workspace; grid: GridColumns }) {
  const [menu, setMenu] = useState<MenuTarget & { items: Item[] }>();
  const [video, setVideo] = useState<{token: string; group: number; title: string}>();
  const [removal, setRemoval] = useState<SourceRemovalRequest>();
  function removeSelected() {
    if (ui.plan && ui.importIds.size && editable && !ui.preparing)
      setRemoval(sourceRemovalRequest(ui.plan.token, ui.cards, ui.included));
  }
  const [actionError, setActionError] = useState("");
  const [opened, setOpened] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]),
    stats = ui.stats;
  const visibleDays = ui.picked;
  const order = useMemo(() => visibleDays.flatMap(day => day.groups.map(g => g.id)), [visibleDays]);
  const editable = !ui.running && !ui.saving && !ui.scanning;
  useEffect(() => {
    if (!editable || removal || ui.preparing || ui.tab !== "import" || ui.modal || ui.lockPaths.length || video || menu || opened !== null) return;
    const shortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target as Element)?.closest("input,textarea,[contenteditable=true],[role=dialog]")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && order.length) {
        e.preventDefault();
        ui.selectImports(order);
      } else if (e.key === "Delete" && !e.repeat && !e.shiftKey && !e.ctrlKey && !e.altKey && ui.importIds.size) {
        e.preventDefault();
        removeSelected();
      } else if (e.key === "Escape" && ui.restrictedImport) {
        ui.clearImportSelection();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [ui, order, menu, opened, editable, video, removal]);
  const virtualGroups = useMemo(
    () =>
      visibleDays.map((day) => ({
        ...day,
        key: day.date,
        items: day.groups,
        collapsed: collapsed.includes(day.date),
        itemCount: day.items.length,
      })),
    [visibleDays, collapsed],
  );
  const photos = useMemo(
    () =>
      visibleDays
        .filter((day) => !collapsed.includes(day.date))
        .flatMap((day) =>
          day.groups.flatMap((group) => {
            const sources = group.items.map((i) => i.sources[0]);
            const photo =
              sources.find((s) => s.kind === "jpg") ??
              sources.find((s) => s.kind === "raw" || s.kind === "heif");
            return photo ? [{ id: group.id, name: photo.name }] : [];
          }),
        ),
    [visibleDays, collapsed],
  );
  const indices = useMemo(
    () => new Map(photos.map((photo, index) => [photo.id, index])),
    [photos],
  );
  const videoCount = useMemo(() => ui.included.filter(i => i.sources[0]?.kind === "video").length, [ui.included]);
  const eligible = ui.included.length > 0 && !stats.fresh && visibleDays.some(day =>
    day.groups.some(g => ui.importIds.has(g.id) && ["raw", "jpg"].every(kind =>
      g.items.some(i => i.sources[0]?.kind === kind))));
  const index = opened === null ? undefined : indices.get(opened);
  useEffect(() => setOpened(null), [ui.plan?.token]);
  return (
    <section className={`gallery import-gallery relative flex min-w-0 flex-1 flex-col overflow-hidden ${ui.importIds.size ? "is-selecting" : ""}`}>
      {video && video.token === ui.plan?.token && <VideoPlayer {...video} onClose={() => setVideo(undefined)} />}
      {actionError && (
        <button
          role="alert"
          onClick={() => setActionError("")}
          className="absolute bottom-4 right-4 z-20 bg-[var(--card)] text-xs rounded-md p-3"
        >
          {translateError(actionError)}　×
        </button>
      )}
      <div className="gallery-toolbar flex shrink-0 items-center justify-between gap-3 px-4">
        <div className="toolbar-stats flex min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap">
          <GallerySelectAll count={ui.importIds.size} total={order.length} disabled={!editable}
            select={() => ui.selectImports(order)} clear={ui.clearImportSelection} />
          {stats.fresh > 0 && (
            <span>
              <strong>{t("{n} 新文件", { n: stats.fresh })}</strong>
            </span>
          )}
          {stats.bytes > 0 && <span>{size(stats.bytes)}</span>}
          {videoCount > 0 && <span>{t("{n} 视频", { n: videoCount })}</span>}
          {stats.merged > 0 && (
            <span>{t("{n} 双卡去重", { n: stats.merged })}</span>
          )}
          {stats.pairs > 0 && (
            <span>{t("{n} 跨卡配对", { n: stats.pairs })}</span>
          )}
          {stats.existing > 0 && (
            <span>{t("{n} 已存在", { n: stats.existing })}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {ui.scanning && (
            <span
              className="muted mr-2"
              role="status"
              aria-label={t("正在扫描")}
            >
              <LoaderCircle size={13} className="spin" />
            </span>
          )}
          <button
            className="icon-btn compact"
            title={t("详细清单")}
            aria-label={t("详细清单")}
            disabled={!ui.plan || ui.scanning}
            onClick={() => ui.setModal("dry")}
          >
            <ClipboardList size={15} />
          </button>
          <LibraryViewOptions view={ui.view} setView={ui.setView} grid={grid} />
        </div>
      </div>
      {ui.importIds.size > 0 && editable && (
        <div className="library-controls library-batch import-batch" role="region" aria-label={t("批量操作")}>
          <strong className="px-1">{t("已选 {n} 项", { n: ui.importIds.size })}</strong>
          <button className="library-toggle" onClick={() => ui.selectImports(order)}>{t("全选")}</button>
          <button className="library-toggle" onClick={() => ui.selectImports(order.filter(id => !ui.importIds.has(id)))}>{t("反选")}</button>
          <button className="library-toggle" disabled={!ui.included.length} onClick={() => ui.editLocks(ui.included)}>{t("管理保护")}</button>
          {eligible && <button className="library-toggle" onClick={() => ui.openImportHdr([...ui.importIds])}>Ultra HDR</button>}
          <DeleteSelectionButton disabled={ui.preparing} onClick={removeSelected} />
          <button className="icon-btn compact" aria-label={t("取消选择")} title={t("取消选择")} onClick={ui.clearImportSelection}><X size={15}/></button>
        </div>
      )}
      <VirtualGallery
        active={ui.tab === "import"}
        grid={grid}
        groups={!ui.cards.length || ui.scanning ? [] : virtualGroups}
        view={ui.view}
        itemKey={(group) => group.id}
        renderHeader={(day) => (
          <button
            className="date-head flex w-full items-center gap-2 px-4 text-left"
            aria-expanded={!day.collapsed}
            onClick={() =>
              setCollapsed((old) =>
                old.includes(day.date)
                  ? old.filter((d) => d !== day.date)
                  : [...old, day.date],
              )
            }
          >
            {day.collapsed ? (
              <ChevronRight size={13} />
            ) : (
              <ChevronDown size={13} />
            )}
            <strong>{day.date}</strong>
            <span>
              {day.groups.length !== day.itemCount &&
              day.groups.every((g) =>
                g.items.every((i) =>
                  ["raw", "jpg", "heif"].includes(i.sources[0].kind),
                ),
              )
                ? t("{n} 张照片", { n: day.groups.length }) + " · "
                : ""}
              {t("{n} 个文件", { n: day.itemCount })} · {size(day.bytes)}
            </span>
          </button>
        )}
        renderItem={(group) => (
          <Tile
            items={group.items}
            selected={ui.importIds.has(group.id)}
            disabled={!editable}
            pick={(event) => ui.pickImport(group.id, order, event.shiftKey)}
            id={group.id}
            token={ui.plan?.token || ""}
            imageKey={ui.plan?.imageKey || ui.plan?.token || ""}
            onMenu={(e, readonly, video) => {
              e.preventDefault();
              if (!ui.plan || !editable) return;
              setMenu({
                token: ui.plan.token,
                group: group.id,
                groups: [group.id],
                x: e.clientX,
                y: e.clientY,
                readonly,
                video,
                items: group.items,
              });
            }}
            onEditLocks={() => ui.editLocks(group.items)}
            onOpen={
              indices.has(group.id) && !ui.running
                ? () => setOpened(group.id)
                : !ui.running &&
                    group.items.some((i) => i.sources[0]?.kind === "video")
                  ? () => setVideo({
                      token: ui.plan!.token, group: group.id,
                      title: group.items.find(i => i.sources[0]?.kind === "video")!.sources[0].name,
                    })
                  : undefined
            }
          />
        )}
        empty={
          !ui.cards.length ? (
            <div className="empty-state flex h-full flex-col items-center justify-center gap-4">
              <Camera size={38} strokeWidth={1} />
              <h2>{t("插入相机或存储卡")}</h2>
              <button className="button subtle" onClick={ui.addLocal}>
                <FolderOpen size={14} />
                {t("选择本地目录")}
              </button>
            </div>
          ) : ui.scanning ? (
            <ScanStatus />
          ) : ui.groups.length > 0 && !ui.dates.length ? (
            <div className="empty-state flex h-full flex-col items-center justify-center gap-3">
              <span>{t("未选择日期")}</span>
              <button
                className="button subtle"
                onClick={() => ui.setDates(ui.groups.map((g) => g.date))}
              >
                {t("全选日期")}
              </button>
            </div>
          ) : !ui.groups.length ? (
            <div className="empty-state flex h-full flex-col items-center justify-center gap-3">
              <ImageIcon size={30} strokeWidth={1} />
              <span>
                {!ui.selected.length
                  ? t("选择来源")
                  : !ui.plan
                    ? t("扫描失败")
                    : t("未找到照片或视频")}
              </span>
            </div>
          ) : null
        }
      />
      {removal && <SourceBatchRemoval request={removal}
        onClose={() => setRemoval(undefined)} onChanged={ui.clearImportSelection} />}
      {menu &&
        menu.token === ui.plan?.token &&
        ui.tab === "import" &&
        !ui.running && (
          <PhotoMenu
            target={menu}
            onClose={() => setMenu(undefined)}
            onError={(e) => setActionError(errorText(e))}
            onRemoveSelected={ui.importIds.has(menu.group) ? removeSelected : undefined}
            onLock={() => ui.editLocks(menu.items)}
            onHdr={menu.items.every(i => i.action === "exists") &&
              ["raw", "jpg"].every(kind => menu.items.some(i => i.sources[0]?.kind === kind))
              ? () => ui.openImportHdr([menu.group]) : undefined}
          />
        )}
      {index !== undefined && ui.plan && (
        <Viewer
          key={ui.plan.token}
          token={ui.plan.token}
          index={index}
          photos={photos}
          onClose={() => setOpened(null)}
        />
      )}
    </section>
  );
}
