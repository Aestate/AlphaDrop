import type { GridColumns } from "./VirtualGallery";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Columns2,
  RectangleHorizontal,
  Square,
  Scan,
  X,
  ChevronDown,
  Download,
  FileType,
  Flag,
  Image as ImageIcon,
  Minus,
  Plus,
  Sun,
  LayoutGrid,
  Layers,
  List,
  Search,
  Star,
  Tag,
  Trash2,
} from "lucide-react";
import type { Edits } from "./ViewerEdits";
import { t } from "../i18n";

type Flag = Edits["flag"];
export type Format = "all" | "raw" | "jpg" | "heif" | "video" | "hdr";
export type LibraryFilters = {
  folder: string | null;
  query: string;
  minRating: number;
  format: Format;
  tag: string;
  flag: Flag | "all";
  batch: string;
};
export type BatchChange = { rating?: number; tag?: string; flag?: Flag };
export const emptyFilters: LibraryFilters = {
  folder: null,
  query: "",
  minRating: 0,
  format: "all",
  tag: "",
  flag: "all",
  batch: "",
};

const flagLabels: Record<Flag, string> = {
  none: "未标记",
  favorite: "收藏",
  reject: "废片",
};
const flags: Flag[] = ["favorite", "reject", "none"];
const ratings = [0, 1, 2, 3, 4, 5];
const flagOptions = () =>
  flags.map((value) => ({ value, label: t(flagLabels[value]) }));
const formats: { value: Format; label: string }[] = [
  { value: "all", label: "全部格式" },
  { value: "raw", label: "RAW" },
  { value: "jpg", label: "JPG" },
  { value: "hdr", label: "Ultra HDR" },
  { value: "heif", label: "HEIF" },
  { value: "video", label: "视频" },
];

export function LibraryControls({
  filters,
  update,
  tags,
  merge,
  setMerge,
  exportPhotos,
  createHdr,
  canHdr,
  canExport,
}: {
  filters: LibraryFilters;
  update: (change: Partial<LibraryFilters>) => void;
  tags: string[];
  merge: boolean;
  setMerge: (value: boolean) => void;
  exportPhotos: () => void;
  createHdr: () => void;
  canHdr: boolean;
  canExport: boolean;
}) {
  const { query, minRating, format, tag, flag } = filters;
  return (
    <div className="library-controls library-filterbar">
      <OptionsMenu
        label={t("格式筛选")}
        compactIcon={<FileType size={14} />}
        active={format !== "all"}
        value={format}
        options={formats.map(({ value, label }) => ({
          value,
          label: t(label),
        }))}
        choose={(format) => update({ format })}
      />
      <OptionsMenu
        label={t("星级筛选")}
        compactIcon={<Star size={14} />}
        active={minRating > 0}
        value={minRating}
        options={ratings.map((value) => ({
          value,
          label: value ? t("{n} 星及以上", { n: value }) : t("全部星级"),
        }))}
        choose={(minRating) => update({ minRating })}
      />
      {tags.length > 0 && (
        <OptionsMenu
          label={t("标签筛选")}
          compactIcon={<Tag size={14} />}
          active={!!tag}
          value={tag}
          options={[
            { value: "", label: t("全部标签") },
            ...tags.map((label) => ({ value: label, label })),
          ]}
          choose={(tag) => update({ tag })}
        />
      )}
      <OptionsMenu
        label={t("标记筛选")}
        compactIcon={<Flag size={14} />}
        active={flag !== "all"}
        value={flag}
        options={[{ value: "all", label: t("全部标记") }, ...flagOptions()]}
        choose={(flag) => update({ flag })}
      />
      <button
        type="button"
        className="library-toggle library-merge-toggle"
        aria-pressed={merge}
        aria-label={t("合并 RAW+JPG")}
        title={t(
          merge ? "分开显示 RAW 与 JPG" : "合并同文件夹同名的 RAW 与 JPG",
        )}
        onClick={() => setMerge(!merge)}
      >
        <Layers size={14} aria-hidden="true" />
        <span className="library-button-label">{t("合并 RAW+JPG")}</span>
      </button>
      {flag === "favorite" && canExport && (
        <ExportButton disabled={!canExport} onClick={exportPhotos} />
      )}
      {canHdr && <HdrButton onClick={createHdr} filtered />}
      <label className="library-search">
        <Search size={14} className="shrink-0" />
        <input
          type="search"
          aria-label={t("搜索文件名")}
          placeholder={t(tags.length ? "搜索文件名或标签" : "搜索文件名")}
          value={query}
          onChange={(event) => update({ query: event.target.value })}
        />
      </label>
    </div>
  );
}

export function OptionsMenu<T extends string | number>({
  label,
  value,
  options,
  placeholder,
  disabled,
  icon,
  compactIcon,
  active,
  choose,
}: {
  label: string;
  value?: T;
  options: { value: T; label: string }[];
  placeholder?: string;
  disabled?: boolean;
  icon?: ReactNode;
  compactIcon?: ReactNode;
  active?: boolean;
  choose: (value: T) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect>();
  const open = anchor !== undefined;
  const selected = options.find((option) => option.value === value);
  const width = Math.min(176, window.innerWidth - 16);
  const below = anchor ? window.innerHeight - anchor.bottom - 13 : 0;
  const above = anchor ? anchor.top - 13 : 0;
  const placeAbove =
    below < Math.min(256, options.length * 30 + 8) && above > below;

  useEffect(() => {
    if (!open) return;
    const close = (event?: PointerEvent) => {
      if (
        event &&
        (trigger.current?.contains(event.target as Node) ||
          panel.current?.contains(event.target as Node))
      )
        return;
      setAnchor(undefined);
    };
    const resize = () => close();
    document.addEventListener("pointerdown", close);
    window.addEventListener("resize", resize);
    const initial =
      panel.current?.querySelector<HTMLButtonElement>(
        '[aria-checked="true"]',
      ) || panel.current?.querySelector("button");
    initial?.focus();
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  return (
    <div
      className="library-menu-wrap"
      onBlur={(event) => {
        if (
          !trigger.current?.contains(event.relatedTarget) &&
          !panel.current?.contains(event.relatedTarget)
        )
          setAnchor(undefined);
      }}
      onKeyDown={(event) => {
        if (open && (event.key === "Escape" || event.key === "Tab")) {
          if (event.key === "Escape") event.preventDefault();
          trigger.current?.focus();
          setAnchor(undefined);
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!open) setAnchor(trigger.current?.getBoundingClientRect());
          const items = Array.from(
            panel.current?.querySelectorAll("button") ?? [],
          );
          const index = items.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          const step = event.key === "ArrowDown" ? 1 : -1;
          items[(index + step + items.length) % items.length]?.focus();
        }
      }}
    >
      <button
        type="button"
        className={
          icon
            ? `icon-btn compact${open ? " active" : ""}`
            : `library-toggle library-menu-trigger${compactIcon ? " library-filter-menu" : ""}`
        }
        ref={trigger}
        disabled={disabled}
        aria-label={label}
        title={
          icon ? label : compactIcon && selected
            ? `${label} · ${selected.label}`
            : undefined
        }
        data-active={active || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() =>
          setAnchor(open ? undefined : trigger.current?.getBoundingClientRect())
        }
      >
        {icon || (
          <>
            {compactIcon && (
              <span className="library-filter-icon" aria-hidden="true">
                {compactIcon}
              </span>
            )}
            <span className="library-menu-label">
              {selected?.label ?? placeholder}
            </span>
            <ChevronDown
              size={12}
              className="library-menu-chevron"
              aria-hidden="true"
            />
          </>
        )}
      </button>
      {anchor &&
        createPortal(
          <div
            id={id}
            ref={panel}
            className="library-menu-panel"
            role="menu"
            aria-label={label}
            style={{
              width,
              left: Math.max(
                8,
                Math.min(anchor.left, window.innerWidth - width - 8),
              ),
              top: placeAbove ? undefined : anchor.bottom + 5,
              bottom: placeAbove
                ? window.innerHeight - anchor.top + 5
                : undefined,
              maxHeight: Math.min(
                256,
                Math.max(36, placeAbove ? above : below),
              ),
            }}
          >
            {options.map((option) => (
              <button
                type="button"
                role={value === undefined ? "menuitem" : "menuitemradio"}
                key={option.value}
                aria-checked={
                  value === undefined ? undefined : option.value === value
                }
                title={option.label}
                onClick={() => {
                  trigger.current?.focus();
                  setAnchor(undefined);
                  choose(option.value);
                }}
              >
                <span>{option.label}</span>
                {value === option.value && (
                  <Check size={13} aria-hidden="true" />
                )}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function LibraryViewOptions({
  view,
  setView,
  grid,
}: {
  view: "grid" | "list";
  setView: (view: "grid" | "list") => void;
  grid: GridColumns;
}) {
  const ShapeIcon = grid.mode === "landscape" ? RectangleHorizontal : grid.mode === "square" ? Square : Scan;
  const zoomId = useId();
  const zoom = useRef<HTMLDivElement>(null);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  useEffect(() => {
    if (!zoomOpen) return;
    const close = (event: PointerEvent) => {
      if (!zoom.current?.contains(event.target as Node)) setZoomOpen(false);
    };
    const resize = () => setZoomOpen(false);
    document.addEventListener("pointerdown", close);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("resize", resize);
    };
  }, [zoomOpen]);
  return (
    <div className="library-controls library-view-options">
      <div
        className="library-zoom-control"
        ref={zoom}
        data-open={zoomOpen}
        onKeyDown={(event) => {
          if (event.key === "Escape" && zoomOpen) {
            event.preventDefault();
            setZoomOpen(false);
            zoomButton.current?.focus();
          }
        }}
      >
        <button
          type="button"
          className="icon-btn compact library-zoom-trigger"
          aria-label={t("图片大小")}
          aria-controls={zoomId}
          aria-expanded={zoomOpen}
          title={t("图片大小")}
          disabled={view === "list"}
          ref={zoomButton}
          onClick={() => setZoomOpen(!zoomOpen)}
        >
          <ImageIcon size={14} aria-hidden="true" />
          <span>{t("图片大小")}</span>
        </button>
        <label id={zoomId} className="library-zoom" title={t("图片大小")}>
          <span className="library-zoom-label">{t("图片大小")}</span>
          <Minus size={11} aria-hidden="true" />
          <input
            type="range"
            aria-label={t("图片大小")}
            min={0}
            max={grid.max - grid.min}
            step={1}
            value={grid.max - grid.columns}
            aria-valuetext={t("每行 {n} 张", {n: grid.columns})}
            title={t("每行 {n} 张", {n: grid.columns})}
            disabled={view === "list"}
            onChange={(event) => grid.setColumns(grid.max - event.target.valueAsNumber)}
          />
          <Plus size={11} aria-hidden="true" />
        </label>
      </div>
      <OptionsMenu
        label={t("缩略图比例")}
        value={grid.mode}
        choose={grid.setMode}
        disabled={view === "list"}
        icon={<ShapeIcon size={16} />}
        options={[
          { value: "landscape", label: t("横幅 3:2") },
          { value: "square", label: t("方格填充") },
          { value: "fit", label: t("完整预览") },
        ]}
      />
      <button
        type="button"
        className={`icon-btn compact ${view === "grid" ? "active" : ""}`}
        aria-label={t("网格视图")}
        title={t("网格")}
        aria-pressed={view === "grid"}
        onClick={() => setView("grid")}
      >
        <LayoutGrid size={15} />
      </button>
      <button
        type="button"
        className={`icon-btn compact ${view === "list" ? "active" : ""}`}
        aria-label={t("列表视图")}
        title={t("列表")}
        aria-pressed={view === "list"}
        onClick={() => setView("list")}
      >
        <List size={15} />
      </button>
    </div>
  );
}

export function LibraryBatch({
  count,
  editable,
  comparable,
  busy,
  clearSelection,
  compare,
  apply,
  removeSelected,
  exportPhotos,
  createHdr,
  canHdr,
  canExport,
}: {
  count: number;
  editable: boolean;
  comparable: boolean;
  busy: boolean;
  clearSelection: () => void;
  compare: () => void;
  apply: (change: BatchChange) => Promise<boolean>;
  removeSelected: () => void;
  exportPhotos: () => void;
  createHdr: () => void;
  canHdr: boolean;
  canExport: boolean;
}) {
  return (
    <div
      className="library-controls library-batch"
      role="region"
      aria-label={t("批量操作")}
    >
      <span className="library-batch-count" role="status">
        {t("已选 {n} 项", { n: count })}
      </span>
      {editable && <>
        <OptionsMenu
          label={t("批量星级")}
          icon={<Star size={16} />}
          disabled={busy}
          options={ratings.map(value => ({
            value,
            label: t(value === 0 ? "取消星级" : value === 1 ? "1 星" : "{n} 星", { n: value }),
          }))}
          choose={rating => void apply({ rating })}
        />
        <OptionsMenu label={t("批量标记")} icon={<Flag size={16} />} disabled={busy}
          options={flagOptions()} choose={flag => void apply({ flag })} />
        <BatchTag apply={apply} busy={busy} />
      </>}
      {comparable && <button type="button" className="library-toggle library-photo-action"
        aria-label={t("对比两张")} title={t("对比两张")} disabled={busy} onClick={compare}>
        <Columns2 size={15} /><span className="library-button-label">{t("对比两张")}</span>
      </button>}
      {canExport && <ExportButton disabled={busy} onClick={exportPhotos} />}
      {canHdr && <HdrButton disabled={busy} onClick={createHdr} />}
      <DeleteSelectionButton disabled={busy} onClick={removeSelected} />
      <button type="button" className="icon-btn compact" aria-label={t("取消选择")}
        title={t("取消选择")} disabled={!count || busy} onClick={clearSelection}>
        <X size={15} />
      </button>
    </div>
  );
}

function BatchTag({ apply, busy }: {
  apply: (change: BatchChange) => Promise<boolean>;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  return (
    <div ref={root} onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button ref={trigger} type="button" className="icon-btn compact" aria-expanded={open}
        title={t("编辑标签")} aria-label={t("编辑标签")} disabled={busy} onClick={() => setOpen(!open)}>
        <Tag size={16} />
      </button>
      {open && <form className="library-batch-tag" onSubmit={async event => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem("tag") as HTMLInputElement;
        if (await apply({tag: input.value.trim()})) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}>
        <input autoFocus name="tag" aria-label={t("批量标签")} placeholder={t("输入标签")} disabled={busy} />
        <button type="submit" className="library-toggle" title={t("留空可清除标签")} disabled={busy}>
          {t("应用标签")}
        </button>
      </form>}
    </div>
  );
}

export function DeleteSelectionButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="library-toggle library-photo-action batch-delete"
      aria-label={t("删除所选")} title={t("删除所选") + " (Delete)"} disabled={disabled} onClick={onClick}>
      <Trash2 size={15} /><span className="library-button-label">{t("删除所选")}</span>
    </button>
  );
}

export function CleanUpButton({
  disabled,
  onClick,
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="library-toggle library-photo-action library-cleanup-action"
      aria-label={t("清理废片")}
      title={t("清理废片")}
      disabled={disabled}
      onClick={onClick}
    >
      <Trash2 size={13} aria-hidden="true" />
      <span className="library-button-label">{t("清理废片")}</span>
    </button>
  );
}

function ExportButton({
  disabled,
  onClick,
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="library-toggle library-photo-action"
      aria-label={t("导出小图")}
      title={t("导出小图")}
      disabled={disabled}
      onClick={onClick}
    >
      <Download size={13} aria-hidden="true" />
      <span className="library-button-label">{t("导出小图")}</span>
    </button>
  );
}

function HdrButton({
  disabled,
  filtered,
  onClick,
}: {
  disabled?: boolean;
  filtered?: boolean;
  onClick: () => void;
}) {
  const label = t(filtered ? "为当前筛选生成 Ultra HDR 副本" : "为所选照片生成 Ultra HDR 副本");
  return (
    <button type="button" className="library-toggle library-photo-action library-hdr-action" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Sun size={13} aria-hidden="true" />
      <span className="library-button-label">Ultra HDR</span>
    </button>
  );
}
