import { t, locale } from "../i18n";
import { useState, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { desktop, type Progress } from "../types";
import { Download, LoaderCircle, Trash2 } from "lucide-react";
import { baseName, phases, size } from "../types";
import { cardsWithCopies, copyLabel, sourceName } from "../sourceDetails";
import type { Workspace } from "../useWorkspace";
import { Toggle } from "./Controls";

export function ActionBar({ ui }: { ui: Workspace }) {
  const [p, setProgress] = useState<Progress | null>(null);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    const handler = listen<Progress>("progress", (event) => {
      if (active && event.payload.phase !== "scan") setProgress(event.payload);
    });
    return () => {
      active = false;
      void handler.then((stop) => stop()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!ui.running) setProgress(null);
  }, [ui.running]);
  const percent = p?.total
    ? Math.min(100, Math.round((p.done / p.total) * 100))
    : 0;
  const cleanCards = ui.cards.filter((c) => ui.clean.includes(c.id));
  const cleanNames = cleanCards
    .map(sourceName)
    .join(locale() === "en" ? ", " : "、");
  const cleanNotice = cleanCards.length
    ? t("将清理 {sources}", { sources: cleanNames })
    : t("已保留全部来源");
  const copyCards = cardsWithCopies(
    ui.cards,
    ui.canDeleteLast ? ui.lastItems : ui.included,
  );
  const cleaning = cleanCards.length > 0;
  const { fresh, bytes } = ui.stats;
  const counts = { n: fresh, size: size(bytes) };
  const actionLabel =
    ui.restrictedImport && !ui.included.length ? t("请选择照片或视频") : fresh > 0
      ? t(
          cleaning
            ? "导入并清理 {n} 个文件 ({size})"
            : "导入 {n} 个文件 ({size})",
          counts,
        )
      : cleaning && ui.included.length > 0
        ? copyLabel(cleanCards, false)
        : ui.included.length
          ? t("均已导入")
          : t("导入");
  return (
    <footer
      className={`actionbar flex shrink-0 items-center gap-2 px-3 min-[900px]:gap-4 min-[900px]:px-4 ${ui.deleteOn ? "caution" : ""}`}
    >
      {ui.running ? (
        <>
          <div className="flex min-w-0 max-w-[46%] items-center gap-2 text-xs">
            <LoaderCircle size={14} className="spin shrink-0" />
            <strong className="shrink-0 font-medium">
              {ui.preparing ? t("正在查找可生成的照片") : t(phases[p?.phase || ""] || "准备导入")}
            </strong>
            <span className="muted truncate" title={p?.path}>
              {baseName(p?.path || "")}
            </span>
          </div>
          <span className="muted whitespace-nowrap text-xs">
            {size(p?.speed || 0)}/s
          </span>
          <div
            role="progressbar"
            aria-label={t("导入进度")}
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="progress-track flex-1"
          >
            <i style={{ width: percent + "%" }} />
          </div>
          <span className="w-9 text-right text-xs">{percent}%</span>
          <button className="button subtle" disabled={ui.preparing} onClick={ui.cancel}>
            {t("取消")}
          </button>
        </>
      ) : (
        <>
          {!ui.deleteOn && (ui.canDeleteLast || ui.canDeleteExisting) && (
            <button
              className="button subtle"
              onClick={ui.canDeleteLast ? ui.deleteLast : ui.showExisting}
              disabled={ui.saving}
            >
              <Trash2 size={14} />
              {copyLabel(copyCards, ui.canDeleteLast)}
            </button>
          )}
          <div className="flex min-w-0 flex-1 justify-end">
            {ui.deleteOn && (
              <span className="truncate text-xs" title={cleanNotice}>
                {cleanNotice}
              </span>
            )}
          </div>
          {ui.hdrPrefs.auto && !ui.deleteOn && (
            <button className="muted text-xs whitespace-nowrap" onClick={() => ui.openSettings("general")}
              title={t("导入后自动生成 Ultra HDR")}>Auto HDR</button>
          )}
          <div className="flex shrink-0 items-center gap-2">
            <Toggle
              checked={ui.deleteOn}
              onChange={ui.setDeleteOn}
              label={t("导完删除源文件")}
            />
            <button
              className="shrink-0 text-xs"
              onClick={() => ui.setDeleteOn(!ui.deleteOn)}
            >
              {t("导完删除源文件")}
            </button>
          </div>
          <button
            className={`button primary ${cleaning ? "danger" : ""}`}
            disabled={
              !ui.plan ||
              !ui.included.length ||
              ui.saving ||
              ui.scanning ||
              (!cleaning && fresh === 0)
            }
            onClick={ui.submit}
          >
            {cleaning && !fresh ? <Trash2 size={15} /> : <Download size={15} />}
            {actionLabel}
          </button>
        </>
      )}
    </footer>
  );
}
