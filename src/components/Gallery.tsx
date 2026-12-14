import { t, translateError } from "../i18n";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText, type Progress } from "../types";
import { useEffect, useMemo, useState } from "react";
import { PhotoMenu, type MenuTarget } from "./PhotoMenu";
import { Viewer } from "./Viewer";
import {
  Image as ImageIcon,
  LayoutGrid,
  List,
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
import { VirtualGallery } from "./VirtualGallery";
export { Thumb } from "./Thumb";

function Tile({
  items,
  id,
  token,
  imageKey,
  onOpen,
  onEditLocks,
  onMenu,
}: {
  items: Item[];
  id: number;
  token: string;
  imageKey: string;
  onOpen?: () => void;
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
      className={`media import-media ${exists ? "existing" : ""} ${onOpen ? "cursor-zoom-in" : ""}`}
      title={details}
      onContextMenu={(e) => onMenu(e, protectedFile, video)}
    >
      <button
        type="button"
        className="media-open"
        aria-label={onOpen ? t("查看 {name}", { name: stem }) : undefined}
        onClick={onOpen}
        disabled={!onOpen}
      >
        <div className="media-image aspect-[3/2]">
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

export function Gallery({ ui }: { ui: Workspace }) {
  const [menu, setMenu] = useState<MenuTarget & { items: Item[] }>();
  const [videoError, setVideoError] = useState("");
  const [opened, setOpened] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]),
    stats = ui.stats;
  const visibleDays = ui.picked;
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
  const videoCount = useMemo(
    () =>
      visibleDays.reduce(
        (n, day) =>
          n + day.items.filter((i) => i.sources[0]?.kind === "video").length,
        0,
      ),
    [visibleDays],
  );
  const index = opened === null ? undefined : indices.get(opened);
  useEffect(() => setOpened(null), [ui.plan?.token]);
  return (
    <section className="gallery relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {videoError && (
        <button
          role="alert"
          onClick={() => setVideoError("")}
          className="absolute bottom-4 right-4 z-20 bg-[var(--card)] text-xs rounded-md p-3"
        >
          {translateError(videoError)}　×
        </button>
      )}
      <div className="gallery-toolbar flex shrink-0 items-center justify-between gap-3 px-4">
        <div className="toolbar-stats flex min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap">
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
            className={`icon-btn compact ${ui.view === "grid" ? "active" : ""}`}
            aria-label={t("网格视图")}
            title={t("网格")}
            aria-pressed={ui.view === "grid"}
            onClick={() => ui.setView("grid")}
          >
            <LayoutGrid size={15} />
          </button>
          <button
            className={`icon-btn compact ${ui.view === "list" ? "active" : ""}`}
            aria-label={t("列表视图")}
            title={t("列表")}
            aria-pressed={ui.view === "list"}
            onClick={() => ui.setView("list")}
          >
            <List size={16} />
          </button>
          <button
            className="icon-btn compact"
            title={t("详细清单")}
            aria-label={t("详细清单")}
            disabled={!ui.plan || ui.scanning}
            onClick={() => ui.setModal("dry")}
          >
            <ClipboardList size={15} />
          </button>
        </div>
      </div>
      <VirtualGallery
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
            id={group.id}
            token={ui.plan?.token || ""}
            imageKey={ui.plan?.imageKey || ui.plan?.token || ""}
            onMenu={(e, readonly, video) => {
              e.preventDefault();
              if (!ui.plan || ui.running || video) return;
              setMenu({
                token: ui.plan.token,
                group: group.id,
                groups: [group.id],
                x: e.clientX,
                y: e.clientY,
                readonly,
                items: group.items,
              });
            }}
            onEditLocks={() => ui.editLocks(group.items)}
            onOpen={
              indices.has(group.id) && !ui.running
                ? () => setOpened(group.id)
                : !ui.running &&
                    group.items.some((i) => i.sources[0]?.kind === "video")
                  ? () =>
                      void call("play_video", {
                        token: ui.plan?.token,
                        group: group.id,
                      }).catch((e) => setVideoError(errorText(e)))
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
      {menu &&
        menu.token === ui.plan?.token &&
        ui.tab === "import" &&
        !ui.running && (
          <PhotoMenu
            target={menu}
            onClose={() => setMenu(undefined)}
            onError={(e) => setVideoError(errorText(e))}
            onLock={() => ui.editLocks(menu.items)}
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
