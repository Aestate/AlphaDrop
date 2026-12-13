import { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  FolderOpen,
  History,
  Images,
  Search,
} from "lucide-react";
import type { Workspace } from "../useWorkspace";
import { baseName, statusLabel } from "../types";
import { locale, t, translateError } from "../i18n";
import { rootKey, stamp } from "../history";
import { displayPath } from "../sourceDetails";
import { Modal } from "./ui/dialog";
import { Report } from "./Report";

export function ImportHistory({ ui }: { ui: Workspace }) {
  const language = locale();
  const [query, setQuery] = useState("");
  const [onlyMedia, setOnlyMedia] = useState(false);

  const rows = useMemo(() => {
    const text = query.trim().toLowerCase();
    return ui.records.filter((row) => {
      if (onlyMedia && !row.count) return false;
      if (!text) return true;
      const { run } = row;
      return (
        [
          row.label,
          row.summary,
          displayPath(run.root),
          t(statusLabel(run.status)),
          run.error && translateError(run.error),
        ].some((v) => v?.toLowerCase().includes(text)) ||
        Object.values(run.outcome).some((paths) =>
          paths.some((p) => p.toLowerCase().includes(text)),
        )
      );
    });
  }, [ui.records, query, onlyMedia, language]);
  const focus = useCallback((row: HTMLDetailsElement | null) => {
    if (!row) return;
    row.open = true;
    requestAnimationFrame(() => {
      if (!row.isConnected) return;
      row.scrollIntoView({ block: "center" });
      row.querySelector("summary")?.focus({ preventScroll: true });
    });
  }, []);
  const today = stamp(new Date().toISOString()).day;
  return (
    <Modal title={t("导入历史")} onClose={ui.closeModal} wide>
      <div className="flex gap-3 mb-3 items-center">
        <label className="flex items-center gap-2 flex-1 min-w-0 rounded-lg bg-[var(--canvas)] px-3 h-9 border border-[var(--line)]">
          <Search size={14} className="muted" />
          <input
            type="search"
            aria-label={t("搜索导入记录")}
            placeholder={t("搜索日期、文件名或文件夹")}
            className="text-xs bg-transparent outline-none flex-1 min-w-0"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          aria-pressed={onlyMedia}
          className={"button subtle " + (onlyMedia ? "!bg-[var(--hover)]" : "")}
          onClick={() => setOnlyMedia(!onlyMedia)}
        >
          {onlyMedia && <Check size={13} />}
          {t("仅看新导入")}
        </button>
      </div>
      {(ui.historyError || ui.notice) && (
        <p role="alert" className="text-xs text-[var(--warn)]">
          {translateError(ui.historyError || ui.notice)}
        </p>
      )}
      <div className="max-h-[56vh] overflow-auto pr-1">
        {rows.map(({ run, key, day, time, summary, count }, i) => {
          const selected = ui.historyFocus === key;
          const profile = ui.settings.profiles.find(
            (p) => rootKey(p.root) === rootKey(run.root),
          );
          return (
            <div key={key} className="mb-2">
              {rows[i - 1]?.day !== day && (
                <h3 className="muted py-2 text-xs font-medium">
                  {day === today ? `${t("今天")} · ` : ""}
                  {day}
                </h3>
              )}
              <div
                className={
                  "relative rounded-xl border " +
                  (selected
                    ? "border-[var(--muted)] bg-[var(--card)]"
                    : "border-[var(--line)]")
                }
              >
                <details
                  ref={selected ? focus : undefined}
                  className="history-row group/history"
                  data-run={key}
                >
                  <summary className="cursor-pointer list-none flex gap-3 items-center pl-3 pr-44 py-3 hover:bg-[var(--hover)] rounded-xl text-xs">
                    <ChevronRight
                      size={14}
                      className="muted shrink-0 transition group-open/history:rotate-90"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <time dateTime={run.at} className="font-semibold">
                          {time}
                        </time>
                        <strong className="font-medium truncate">
                          {t(
                            count
                              ? "导入"
                              : run.outcome.deleted.length
                                ? "清理来源"
                                : "核对来源",
                          )}{" "}
                          · {profile?.name || baseName(run.root)}
                        </strong>
                        <span
                          className={
                            "inline-flex items-center gap-1 shrink-0 " +
                            (run.status === "completed"
                              ? "muted"
                              : "text-[var(--warn)]")
                          }
                        >
                          {run.status !== "completed" && (
                            <AlertTriangle size={12} />
                          )}
                          {t(statusLabel(run.status))}
                        </span>
                      </div>
                      {summary && <p>{summary}</p>}
                      <p
                        className="truncate muted text-[11px]"
                        title={displayPath(run.root)}
                      >
                        {displayPath(run.root)}
                      </p>
                    </div>
                  </summary>
                  <div className="space-y-2 border-t border-[var(--line)] px-3 py-3">
                    {run.error && (
                      <p className="text-xs text-[var(--warn)]">
                        {translateError(run.error)}
                      </p>
                    )}
                    <Report run={run} />
                  </div>
                </details>
                <div className="absolute right-3 top-3 flex items-center gap-1">
                  <button
                    className="icon-btn"
                    aria-label={t("打开记录文件夹")}
                    title={t("打开文件夹")}
                    onClick={() => ui.openHistoryFolder(run.root)}
                  >
                    <FolderOpen size={15} />
                  </button>
                  {count > 0 && (
                    <button
                      className="button subtle"
                      disabled={ui.running || ui.saving}
                      onClick={() => ui.browseRun(run)}
                      title={t(
                        profile
                          ? "在图库中查看本次写入的照片和视频"
                          : "原目录已移出预设，请重新确认保存位置",
                      )}
                    >
                      <Images size={14} />
                      {t(profile ? "查看本批" : "重新关联")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {!rows.length && (
          <div className="flex flex-col items-center gap-3 py-14 muted">
            <History size={24} />
            <p className="text-xs">
              {t(
                ui.historyLoading
                  ? "正在读取记录"
                  : ui.records.length
                    ? "没有匹配的记录"
                    : "暂无导入记录",
              )}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
