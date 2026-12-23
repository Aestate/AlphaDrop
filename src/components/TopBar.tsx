import { estimateLabel } from "./TaskProgress";
import { remainingSeconds } from "../remaining";
import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import {
  Aperture,
  ChevronDown,
  Check,
  RefreshCw,
  History,
  ListTodo,
  Settings,
  Sun,
  Moon,
} from "lucide-react";
import type { Workspace } from "../useWorkspace";
export function TopBar({ ui }: { ui: Workspace }) {
  const [open, setOpen] = useState(false),
    [active, setActive] = useState(0),
    root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const focusArchiveRoot = useRef(false);
  const profiles = ui.settings.profiles;
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  useEffect(() => {
    if (ui.modal !== "settings" || !focusArchiveRoot.current) return;
    const frame = requestAnimationFrame(() => {
      focusArchiveRoot.current = false;
      document.getElementById("archive-root")?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      focusArchiveRoot.current = false;
    };
  }, [ui.modal]);
  const manage = () => {
    setOpen(false);
    focusArchiveRoot.current = true;
    ui.openSettings("profiles");
  };
  const choose = (id: string) => {
    ui.switchProfile(id);
    setOpen(false);
    trigger.current?.focus();
  };
  const hdrPending = ui.hdrQueue.status.jobs.filter((job) => job.state === "waiting" || job.state === "running").length;
  const { processed = 0, paused, deferred, per_minute } = ui.hdrQueue.status;
  const hdrTotal = processed + hdrPending;
  const hdrHint = paused ? t("已暂停") : deferred ? t("导入优先") :
    estimateLabel(remainingSeconds(processed, hdrTotal, 0, per_minute ?? null));
  const shortPath = ui.profile.root
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .slice(-2)
    .join(" / ");
  return (
    <header className="topbar flex shrink-0 items-center gap-2 px-4 sm:gap-4">
      <div className="brand flex items-center gap-2">
        <Aperture size={21} className="brand-symbol" />
        <span>
          AlphaDrop<span className="brand-dot">.</span>
        </span>
      </div>
      <div className="top-divider" />
      <div
        ref={root}
        className="relative min-w-0"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setOpen(false);
            trigger.current?.focus();
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) {
              setOpen(true);
              setActive(
                Math.max(
                  0,
                  profiles.findIndex((p) => p.id === ui.profile.id),
                ),
              );
            } else
              setActive(
                (i) =>
                  (i + (e.key === "ArrowDown" ? 1 : -1) + profiles.length + 1) %
                  (profiles.length + 1),
              );
          }
          if (open && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            if (active === profiles.length) manage();
            else choose(profiles[active].id);
          }
          if (e.key === "Home" && open) {
            e.preventDefault();
            setActive(0);
          }
          if (e.key === "End" && open) {
            e.preventDefault();
            setActive(profiles.length);
          }
          if (e.key === "Tab") setOpen(false);
        }}
      >
        <button
          ref={trigger}
          className="profile-trigger flex items-center gap-2 w-max max-w-full"
          aria-label={t("导入预设")}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls="profile-menu"
          aria-activedescendant={open ? `profile-${active}` : undefined}
          disabled={ui.running || ui.saving}
          onClick={() => {
            setOpen((v) => !v);
            setActive(
              Math.max(
                0,
                profiles.findIndex((p) => p.id === ui.profile.id),
              ),
            );
          }}
        >
          <span
            className="font-medium truncate max-w-44"
            title={ui.profile.name}
          >
            {ui.profile.name}
          </span>
          <ChevronDown size={13} />
          <span className="top-path" title={ui.profile.root}>
            …{String.fromCharCode(92)}
            {shortPath.replaceAll(" / ", String.fromCharCode(92))}
          </span>
        </button>
        {open && (
          <div
            className="profile-menu"
            id="profile-menu"
            role="menu"
            aria-label={t("导入预设")}
          >
            {profiles.map((p, i) => (
              <button
                role="menuitemradio"
                aria-checked={p.id === ui.profile.id}
                id={`profile-${i}`}
                key={p.id}
                className={`profile-option ${active === i ? "highlighted" : ""}`}
                onPointerMove={() => setActive(i)}
                onClick={() => choose(p.id)}
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <strong className="truncate">{p.name}</strong>
                  <small title={p.root}>{p.root}</small>
                </span>
                {p.id === ui.profile.id && <Check size={14} />}
              </button>
            ))}
            <button
              role="menuitem"
              id={"profile-" + profiles.length}
              className={
                "profile-option mt-1 border-t border-[var(--line)] " +
                (active === profiles.length ? "highlighted" : "")
              }
              onPointerMove={() => setActive(profiles.length)}
              onClick={manage}
            >
              {t("管理预设…")}
              <Settings size={14} />
            </button>
          </div>
        )}
      </div>
      <nav
        className="ml-auto flex shrink-0 items-center gap-1"
        aria-label={t("应用工具")}
      >
        <button
          className="icon-btn"
          title={ui.tab === "library" ? t("刷新图库") : t("刷新来源")}
          aria-label={ui.tab === "library" ? t("刷新图库") : t("刷新来源")}
          disabled={ui.running || (ui.scanning && ui.tab === "import")}
          onClick={ui.refresh}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="icon-btn relative"
          title={t("Ultra HDR 队列") + (hdrPending ? " · " + processed + "/" + hdrTotal + " · " + hdrHint : "")}
          aria-label={t("Ultra HDR 队列")}
          disabled={ui.running || !!ui.modal || ui.lockPaths.length > 0}
          onClick={() => ui.setModal("hdr-queue")}
        >
          <ListTodo size={16} />
          {hdrPending > 0 && <span aria-hidden="true" className="absolute inset-x-1 bottom-0 h-[3px] overflow-hidden rounded-full bg-[var(--line)]">
            <span className={processed ? "block h-full bg-[var(--primary)]" : "block h-full w-full animate-pulse bg-[var(--muted)]"} style={{width: processed ? processed * 100 / hdrTotal + "%" : undefined}} />
          </span>}
        </button>
        <button
          className="icon-btn"
          title={t("导入历史")}
          aria-label={t("导入历史")}
          onClick={ui.showHistory}
        >
          <History size={16} />
        </button>
        <button
          className="icon-btn"
          title={t("设置")}
          aria-label={t("设置")}
          disabled={ui.running || ui.saving}
          onClick={() => ui.openSettings("general")}
        >
          <Settings size={16} />
        </button>
        <button
          className="icon-btn"
          title={t("切换主题")}
          aria-label={t("切换主题")}
          onClick={ui.toggleTheme}
        >
          {ui.dark ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </nav>
    </header>
  );
}
