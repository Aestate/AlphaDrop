import { TaskProgress, useRemovalProgress } from "./TaskProgress";
import { toast } from "./Toast";
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { t } from "../i18n";
import { call, errorText } from "../types";
import { ExportEstimate } from "./ExportEstimate";
import { QualityControl } from "./QualityControl";
import { Toggle } from "./Controls";
import { Modal } from "./ui/dialog";

export type RecycleRequest = {
  selected: boolean;
  token: string;
  groups: number[];
  mergedGroups: number[][];
};
type RecycleCounts = {
  fileCount: number;
  groupCount: number;
  protectedCount: number;
  protectedFileCount: number;
  skippedCount: number;
};
type RecyclePreview = RecycleCounts & { confirmation: string };
type RecycleResult = RecycleCounts & { undo?: string; failedCount: number; error?: string };
export type ExportRequest = {
  token: string;
  groups: number[];
  defaultDirectory: string;
};
type ExportProgress = {
  token: string;
  done: number;
  total: number;
  name: string;
};
type ExportResult = {
  directory: string;
  exported: { group: number; path: string }[];
  skipped: { group: number; name: string; error: string }[];
  cancelled: boolean;
};

export function LibraryRecycleDialog({
  request,
  onClose,
  onRecycled,
}: {
  request: RecycleRequest;
  onClose: () => void;
  onRecycled: () => void;
}) {
  const {step, track} = useRemovalProgress();
  const [preview, setPreview] = useState<RecyclePreview>();
  const [result, setResult] = useState<RecycleResult>();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    call<RecyclePreview>("recycle_preflight", request).then(
      (value) => {
        if (!cancelled) setPreview(value);
      },
      (reason: unknown) => {
        if (!cancelled) setFailure(errorText(reason));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [request]);

  async function recycle() {
    if (!preview?.fileCount || busy || result) return;
    setBusy(true);
    setFailure("");
    try {
      const completed = await track(preview.confirmation, preview.fileCount, () =>
        call<RecycleResult>("recycle_photos", { confirmation: preview.confirmation }));
      onRecycled();
      if ((completed.error || completed.failedCount) && !completed.undo) {
        setResult(completed);
      } else {
        const messages = [t("已将 {n} 个文件移入回收站。", { n: completed.fileCount })];
        if (completed.protectedFileCount) messages.push(t(request.selected ? "含受保护或收藏文件，已保留 {n} 个文件。" : "已保护，跳过 {n} 个文件。", { n: completed.protectedFileCount }));
        if (completed.skippedCount) messages.push(t("另跳过 {n} 项。", { n: completed.skippedCount }));
        onClose();
        if (completed.failedCount) messages.push(t("{n} 个文件移动失败。", {n: completed.failedCount}));
        if (completed.error) messages.push(errorText(completed.error));
        toast(messages.join(" "), undefined, completed.undo, completed.fileCount);
      }
    } catch (reason: unknown) {
      setFailure(errorText(reason));
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }

  const counts = result ?? preview;
  return (
    <Modal
      title={request.selected ? t("删除所选") : t("清理废片")}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="library-file-dialog" aria-busy={busy}>
        <div className="library-dialog-details" role="status">
          {busy && step && <TaskProgress label={t("删除进度")} {...step} />}
          {!counts && !failure && <p>{request.selected ? t("正在检查照片…") : t("正在检查废片…")}</p>}
          {counts && !busy && (
            <>
              <p>
                {t(
                  result
                    ? "已将 {n} 个文件移入回收站。"
                    : "将把 {n} 个文件移入 Windows 回收站。",
                  { n: counts.fileCount },
                )}
              </p>
              <p className="muted">
                {t("可以从 Windows 回收站还原这些文件。")}
              </p>
              {!result && request.mergedGroups.length > 0 && (
                <p className="muted">
                  {t("已合并的 RAW+JPG 会成对移入回收站。")}
                </p>
              )}
              {counts.protectedFileCount > 0 && (
                <p>
                  {t(request.selected ? "含受保护或收藏文件，已保留 {n} 个文件。" : "已保护，跳过 {n} 个文件。", {
                    n: counts.protectedFileCount,
                  })}
                </p>
              )}
              {counts.skippedCount > 0 && (
                <p>{t("另跳过 {n} 项。", { n: counts.skippedCount })}</p>
              )}
              {!!result?.failedCount && (
                <p>{t("{n} 个文件移动失败。", { n: result.failedCount })}</p>
              )}
            </>
          )}
        </div>
        {(failure || result?.error) && (
          <p className="library-dialog-error" role="alert">
            {failure || errorText(result?.error)}
          </p>
        )}
        <div className="library-dialog-actions">
          <button
            type="button"
            className="button subtle"
            disabled={busy}
            onClick={onClose}
          >
            {t(result ? "完成" : "取消")}
          </button>
          {!result && (
            <button
              type="button"
              className="button primary danger"
              disabled={!preview?.fileCount || busy}
              onClick={() => void recycle()}
            >
              {busy && (
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
              )}
              {t("移入回收站")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

const exportDirectoryKey = "alphadrop.library.export.directory";
function lastExportDirectory() {
  try {
    return localStorage.getItem(exportDirectoryKey) ?? "";
  } catch {
    return "";
  }
}

export function LibraryExportDialog({
  request,
  onClose,
}: {
  request: ExportRequest;
  onClose: () => void;
}) {
  const [directory, setDirectory] = useState(lastExportDirectory);
  const [longEdge, setLongEdge] = useState(2048);
  const [quality, setQuality] = useState(85);
  const [stripExif, setStripExif] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(0);
  const [progress, setProgress] = useState<ExportProgress>();
  const [result, setResult] = useState<ExportResult>();
  const [failure, setFailure] = useState("");

  async function chooseDirectory() {
    setChoosing(true);
    setFailure("");
    try {
      const path = await open({
        directory: true,
        multiple: false,
        defaultPath: directory || undefined,
      });
      if (path) setDirectory(path);
    } catch (reason: unknown) {
      setFailure(errorText(reason));
    } finally {
      setChoosing(false);
    }
  }

  async function exportPhotos() {
    if (busy || choosing || result) return;
    setBusy(true);
    setFailure("");
    setProgress(undefined);
    setStarted(performance.now());
    let stop: (() => void) | undefined;
    try {
      stop = await listen<ExportProgress>("export-progress", ({ payload }) => {
        if (payload.token === request.token) setProgress(payload);
      });
      const completed = await call<ExportResult>("export_jpg", {
        token: request.token,
        groups: request.groups,
        options: { directory: directory || null, longEdge, quality, stripExif },
      });
      if (completed.cancelled || completed.skipped.length || !completed.exported.length) {
        setResult(completed);
      } else {
        onClose();
        toast(t("已导出 {n} 张照片。", { n: completed.exported.length }), completed.directory);
      }
      if (completed.directory && completed.exported.length > 0) {
        try {
          localStorage.setItem(exportDirectoryKey, completed.directory);
        } catch {
          // Export is complete even if WebView storage is unavailable.
        }
      }
    } catch (reason: unknown) {
      setFailure(errorText(reason));
    } finally {
      stop?.();
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t("导出小图")}
      onClose={() => {
        if (!busy && !choosing) onClose();
      }}
    >
      <div className="library-file-dialog">
        <div className="library-export-directory">
          <span>{t("导出目录")}</span>
          <output
            aria-label={t("导出目录")}
            title={result?.directory || directory || request.defaultDirectory}
          >
            {result?.directory || directory || request.defaultDirectory}
          </output>
          {!result && (
            <button
              type="button"
              className="button subtle"
              disabled={busy || choosing}
              onClick={() => void chooseDirectory()}
            >
              {t("浏览")}
            </button>
          )}
        </div>
        {!result && (
          <fieldset
            className="library-export-options"
            disabled={busy || choosing}
          >
            <div className="library-export-option">
              <span>{t("长边")}</span>
              <div
                className="library-segments"
                role="group"
                aria-label={t("长边")}
              >
                {[1920, 2048, 3840, 0].map((edge) => (
                  <button
                    type="button"
                    key={edge}
                    aria-pressed={edge === longEdge}
                    onClick={() => setLongEdge(edge)}
                  >
                    {edge ? t("{n} 像素", { n: edge }) : t("原尺寸")}
                  </button>
                ))}
              </div>
            </div>
            <QualityControl quality={quality} change={setQuality} />
            <div className="library-export-option">
              <span>{t("清除拍摄和定位 EXIF")}</span>
              <Toggle
                label={t("清除拍摄和定位 EXIF")}
                checked={stripExif}
                onChange={setStripExif}
              />
            </div>
            {!busy && (
              <ExportEstimate
                key={longEdge + ":" + stripExif}
                token={request.token}
                groups={request.groups}
                longEdge={longEdge}
                quality={quality}
                stripExif={stripExif}
              />
            )}
          </fieldset>
        )}
        {busy && (
          <TaskProgress label={t("导出进度")} start={started} done={progress?.done ?? 0}
            total={progress?.total || request.groups.length} name={progress?.name} />
        )}
        {result && (
          <div className="library-dialog-details" role="status">
            <p>{t("已导出 {n} 张照片。", { n: result.exported.length })}</p>
            {result.cancelled && <p>{t("已取消")}</p>}
            {result.skipped.length > 0 && (
              <details>
                <summary>
                  {t("另跳过 {n} 项。", { n: result.skipped.length })}
                </summary>
                <ul className="library-export-skipped">
                  {result.skipped.map(({ group, name, error }) => (
                    <li key={group}>
                      {name} · {errorText(error)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        {failure && (
          <p className="library-dialog-error" role="alert">
            {failure}
          </p>
        )}
        <div className="library-dialog-actions">
          <button
            type="button"
            className="button subtle"
            disabled={busy || choosing}
            onClick={onClose}
          >
            {t(result ? "完成" : "取消")}
          </button>
          {result ? (
            <button
              type="button"
              className="button primary"
              disabled={!result.exported.length}
              onClick={() => {
                setFailure("");
                void call("open_folder", { root: result.directory }).catch(
                  (reason: unknown) => setFailure(errorText(reason)),
                );
              }}
            >
              <FolderOpen size={14} aria-hidden="true" />
              {t("打开文件夹")}
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={busy || choosing}
              onClick={() => void exportPhotos()}
            >
              {t("开始导出")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
