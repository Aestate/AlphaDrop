import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  Check,
  ChevronDown,
  FileImage,
  Folder,
  FolderOpen,
} from "lucide-react";
import { t } from "../i18n";
import type { Profile } from "../types";
import { Toggle } from "./Controls";
import "./ArchiveFormat.css";

const exampleDate = {
  YYYY: "2026",
  YY: "26",
  MM: "06",
  M: "6",
  DD: "08",
  D: "8",
};
const shortDate = { ...exampleDate, M: "1", D: "1" };
function formatOptions(savedTemplate: string) {
  const options = [
    { label: t("按年和日期"), template: "{YYYY}/{YYYY}-{MM}-{DD}" },
    { label: t("按日期"), template: "{YYYY}-{MM}-{DD}" },
    { label: t("紧凑日期"), template: "{YYYY}{MM}{DD}" },
    { label: t("日期不补零"), template: "{YYYY}-{M}-{D}" },
    { label: t("按月"), template: "{YYYY}-{MM}" },
    { label: t("年、月、日分层"), template: "{YYYY}/{MM}/{DD}" },
    { label: t("按年、月和日期"), template: "{YYYY}/{MM}/{YYYY}-{MM}-{DD}" },
  ];
  if (
    !options.some((item) => item.template === savedTemplate) &&
    !archiveFormatError(savedTemplate)
  ) {
    options.push({ label: t("原有格式"), template: savedTemplate });
  }
  return options;
}

function example(template: string) {
  return renderDate(template).split(/[\\/]/).join(" / ");
}

const splitLabel = "按 RAW / JPG / Video 分目录";
type Format = Pick<Profile, "template" | "split">;

function renderDate(template: string, date = exampleDate) {
  return template.replace(
    /\{(YYYY|YY|MM|M|DD|D)\}/g,
    (_, token: keyof typeof exampleDate) => date[token],
  );
}

function reserved(name: string) {
  const base = name
    .split(".", 1)[0]
    .replace(/[a-z]/g, (char) => char.toUpperCase());
  return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(base);
}

export function archiveFormatError(template: string) {
  const value = renderDate(template);
  const invalid = t("原有格式不可用，请重新选择。");
  const folders = value.split(/[\\/]/);
  if (
    /[{}]/.test(value) ||
    folders.some(
      (name) => !name || /[\x00-\x1f\x7f-\x9f<>:"|?*]|[. ]$/.test(name),
    )
  )
    return invalid;
  // A one-digit {M} or {D} can also make a name like LPT1 on other dates.
  if (
    folders.some(reserved) ||
    renderDate(template, shortDate).split(/[\\/]/).some(reserved)
  ) {
    return invalid;
  }
  return "";
}

export function ArchiveFormat({
  template,
  savedTemplate,
  split,
  onChange,
  disabled,
}: Format & {
  savedTemplate: string;
  onChange: (patch: Partial<Format>) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const presets = formatOptions(savedTemplate);
  const current = presets.find((item) => item.template === template);
  const error = archiveFormatError(template);

  function showOptions() {
    const trigger = triggerRef.current!;
    const rect = trigger.getBoundingClientRect();
    const bounds = trigger.closest('[role="dialog"]')?.getBoundingClientRect();
    const below = (bounds?.bottom ?? window.innerHeight) - rect.bottom;
    setAbove(below < 275 && rect.top - (bounds?.top ?? 0) > below);
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const selected =
      menu?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ??
      menu?.querySelector("button");
    selected?.focus();
    // Close only the list, leaving the settings dialog open.
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [open]);

  function menuKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
      return;
    const options = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    );
    if (!options.length) return;
    event.preventDefault();
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? options.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : options.length - 1)) %
            options.length;
    options[next]?.focus();
  }

  return (
    <div className="archive-format">
      <div className="archive-format-field">
        <label htmlFor={`${id}-preset`}>{t("归档目录格式")}</label>
        <div
          className="archive-format-dropdown"
          onKeyDown={menuKeys}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            )
              setOpen(false);
          }}
        >
          <button
            id={`${id}-preset`}
            ref={triggerRef}
            type="button"
            className="archive-format-trigger"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${id}-error` : undefined}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? `${id}-list` : undefined}
            data-testid="archive-format-preset"
            disabled={disabled}
            onClick={() => (open ? setOpen(false) : showOptions())}
            onKeyDown={(event) => {
              if (!open && ["ArrowDown", "ArrowUp"].includes(event.key)) {
                event.preventDefault();
                showOptions();
              }
            }}
          >
            <span className="archive-format-value">
              {current ? example(template) : t("请选择格式")}
            </span>
            {current && <small>{current.label}</small>}
            <ChevronDown aria-hidden="true" size={15} />
          </button>
          {open && (
            <div
              id={`${id}-list`}
              ref={menuRef}
              role="listbox"
              aria-label={t("归档目录格式")}
              className={
                above
                  ? "archive-format-options opens-up"
                  : "archive-format-options"
              }
            >
              {presets.map((item) => (
                <button
                  key={item.template}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  data-format-value={item.template}
                  aria-selected={current === item}
                  onClick={() => {
                    onChange({ template: item.template });
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                >
                  <span className="archive-format-value">
                    {example(item.template)}
                  </span>
                  <small>{item.label}</small>
                  {current === item && <Check aria-hidden="true" size={14} />}
                </button>
              ))}
            </div>
          )}
        </div>
        {error && (
          <p
            id={`${id}-error`}
            className="archive-template-error"
            role="alert"
            data-testid="archive-template-error"
          >
            {error}
          </p>
        )}
      </div>

      <div className="archive-format-split" data-testid="archive-format-split">
        <span>{t(splitLabel)}</span>
        <Toggle
          label={t(splitLabel)}
          checked={split}
          onChange={(value) => onChange({ split: value })}
          disabled={disabled}
        />
      </div>
    </div>
  );
}

export function ArchivePreview({
  template,
  split,
  root,
  name,
  compact = false,
}: Format & { root: string; name?: string; compact?: boolean }) {
  const heading = useId();
  const valid = !archiveFormatError(template);
  const examplePath = renderDate(template).split(/[\\/]/);
  const folders = split ? [...examplePath, "RAW"] : examplePath;
  const destination = root || t("保存文件夹");

  return (
    <aside
      className={`archive-preview${compact ? " archive-preview-compact" : ""}`}
      aria-labelledby={heading}
      data-testid="archive-format-preview"
    >
      <div className="archive-preview-heading">
        <h2 id={heading}>{t("归档预览")}</h2>
        <span>{t("拍摄于 {date}", { date: "2026-06-08" })}</span>
      </div>
      {valid ? (
        compact ? (
          <p className="archive-preview-path" aria-live="polite">
            <FileImage aria-hidden="true" size={15} />
            <span>
              {[
                destination.replace(/[\\/]+$/, ""),
                ...folders,
                "DSC00001.ARW",
              ].join("\\")}
            </span>
          </p>
        ) : (
          <div className="archive-tree">
            <div className="archive-tree-root">
              <FolderOpen aria-hidden="true" size={19} />
              <span title={root || undefined}>{destination}</span>
            </div>
            <div className="archive-tree-branch">
              {folders.map((folder, index) => (
                <div
                  className="archive-tree-entry"
                  key={index}
                  style={{ marginInlineStart: Math.min(index * 14, 56) }}
                >
                  <Folder aria-hidden="true" size={16} />
                  <span>{folder}</span>
                </div>
              ))}
              <div
                className="archive-tree-entry archive-tree-file"
                style={{ marginInlineStart: Math.min(folders.length * 14, 56) }}
              >
                <FileImage aria-hidden="true" size={16} />
                <span>DSC00001.ARW</span>
              </div>
            </div>
          </div>
        )
      ) : (
        <p className="archive-preview-unavailable">
          {t("选择格式后即可预览。")}
        </p>
      )}
      {name && (
        <dl className="archive-preview-settings">
          <dt>{t("归档预设")}</dt>
          <dd title={name}>{name}</dd>
        </dl>
      )}
    </aside>
  );
}
