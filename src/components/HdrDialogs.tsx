import { HdrDisplayControls, useHdrDisplay } from "./HdrDisplay";
import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { t } from "../i18n";
import { call, errorText } from "../types";
import type { HdrAction, HdrJob, useHdrQueue } from "../hdr";
import { Modal } from "./ui/dialog";
import { TaskProgress } from "./TaskProgress";
import { CheckBox } from "./Controls";

const jobLabels: Record<HdrJob["state"], string> = {
  waiting: "等待处理",
  running: "正在处理",
  done: "已完成",
  failed: "失败",
  skipped: "已跳过",
  cancelled: "已取消",
};

export function CrossCardDialog({ names, answer }: {
  names: string[];
  answer: (usePairs: boolean | null) => void;
}) {
  return <Modal title={t("跨卡配对")} onClose={() => answer(null)}>
    <p className="muted my-3 text-xs">{t("这 {n} 组 RAW 和 JPG 分别来自两张卡，是否一起生成 HDR？", {n: names.length})}</p>
    <div className="max-h-44 overflow-auto text-xs">{names.map((name, index) => <p key={index}>{name}</p>)}</div>
    <div className="mt-5 flex justify-end gap-2">
      <button className="button subtle" onClick={() => answer(null)}>{t("取消")}</button>
      <button className="button subtle" onClick={() => answer(false)}>{t("跳过跨卡")}</button>
      <button className="button primary" onClick={() => answer(true)}>{t("使用跨卡配对")}</button>
    </div>
  </Modal>;
}

export function HdrQueueDialog({ queue, onClose, onFolder }: {
  onFolder: () => void;
  queue: ReturnType<typeof useHdrQueue>;
  onClose: () => void;
}) {
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [previewId, setPreviewId] = useState("");
  const [preview, setPreview] = useState<{ base: string; gain: string }>();
  const [previewError, setPreviewError] = useState<unknown>();
  useEffect(() => {
    if (!previewId) return;
    let active = true;
    setPreview(undefined);
    setPreviewError(undefined);
    void call<{ base: string; gain: string }>("hdr_preview", { id: previewId }).then(
      (result) => { if (active) setPreview(result); },
      (reason) => { if (active) setPreviewError(reason); },
    );
    return () => { active = false; };
  }, [previewId]);
  const { jobs, paused, per_minute: rate, deferred } = queue.status;
  const remaining = jobs.filter(job => job.state === "waiting" || job.state === "running").length;
  const processed = queue.status.processed ?? 0;
  const entries = onlyErrors ? jobs.filter((job) => job.state === "failed") : jobs;
  const pending = remaining > 0;
  const failed = jobs.some((job) => job.state === "failed");
  async function action(action: HdrAction, id?: string) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await call("hdr_control", { action, ...(id ? { id } : {}) });
      await queue.refresh();
    } catch (reason) {
      setError(reason);
    } finally {
      setBusy(false);
    }
  }
  function togglePreview(id: string) {
    setPreview(undefined);
    setPreviewError(undefined);
    setPreviewId((current) => current === id ? "" : id);
  }
  async function reveal(id: string) {
    try {
      await call("hdr_reveal", { id });
    } catch (reason) {
      setError(reason);
    }
  }
  return (
    <Modal title={t("Ultra HDR 队列")} onClose={onClose} wide>
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-[var(--line)] p-3" role="status">
          {Object.entries(jobLabels).map(([state, label]) => (
            <span key={state} className="muted">{t(label)} <strong className="text-[var(--text)]">{jobs.filter((job) => job.state === state).length}</strong></span>
          ))}
          {!paused && (!deferred || !pending) && !!rate &&
            <span className="tabular-nums">{t("{n} 张/分钟", { n: Number(rate.toFixed(1)) })}</span>}
          {(pending || processed > 0) && <div className="w-full">
            <TaskProgress label={t("本轮 HDR")} done={processed} total={processed + remaining}
              rate={rate ?? null} waiting={pending && paused ? t("已暂停") : pending && deferred ? t("导入优先") : undefined} />
          </div>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="button subtle" disabled={busy} onClick={onFolder}>
            {busy ? <LoaderCircle size={14} className="spin" /> : null}{t("从本地文件夹生成…")}
          </button>
          <button className="button subtle" disabled={busy} onClick={() => void action(paused ? "resume" : "pause")}>{t(paused ? "继续队列" : "暂停队列")}</button>
          <button className="button subtle" disabled={busy || !pending} onClick={() => void action("cancel")}>{t("取消待处理任务")}</button>
          <button className="button subtle" disabled={busy || !failed} onClick={() => void action("retry")}>{t("重试失败任务")}</button>
          <div className="ml-auto flex items-center gap-2">
            <CheckBox label={t("只看错误")} checked={onlyErrors} onChange={setOnlyErrors} />
            <button type="button" onClick={() => setOnlyErrors(!onlyErrors)}>{t("只看错误")}</button>
          </div>
        </div>
        {(error != null || queue.error != null) && <p role="alert" className="break-all text-[var(--warn)]">{errorText(error ?? queue.error)}</p>}
        <div className="max-h-[52vh] overflow-auto rounded-lg border border-[var(--line)]">
          {entries.map((job) => (
            <div key={job.id} className="border-b border-[var(--line)] p-3 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <strong className="block truncate" title={job.name}>{job.name}</strong>
                  {job.output && <div className="muted truncate" title={job.output}>{job.output}</div>}
                  {job.detail && <p className="muted break-all">{errorText(job.detail)}</p>}
                </div>
                <span className="shrink-0">{t(jobLabels[job.state])}</span>
                {(job.state === "waiting" || job.state === "running") && <button className="button subtle" disabled={busy} onClick={() => void action("cancel", job.id)}>{t("取消当前任务")}</button>}
                {(job.state === "failed" || job.state === "cancelled") && <button className="button subtle" disabled={busy} onClick={() => void action("retry", job.id)}>{t("重试")}</button>}
                {job.state === "done" && (
                  <>
                    <button className="button subtle" aria-pressed={previewId === job.id} onClick={() => togglePreview(job.id)}>{t("预览成片")}</button>
                    <button className="button subtle" onClick={() => void reveal(job.id)}>{t("定位成片")}</button>
                  </>
                )}
              </div>
              {previewId === job.id && (
                <div className="mt-3">
                  {previewError != null ? <p role="alert">{errorText(previewError)}</p> : preview ? (
                    <QueuePicture key={job.id} id={job.id} preview={preview} />
                  ) : <p role="status" className="muted">{t("正在读取预览")}</p>}
                </div>
              )}
            </div>
          ))}
          {!entries.length && <p className="muted p-5 text-center">{t(onlyErrors ? "当前没有错误" : "暂无 Ultra HDR 任务")}</p>}
        </div>
      </div>
    </Modal>
  );
}


function QueuePicture({ id, preview }: {
  id: string;
  preview: { base: string; gain: string };
}) {
  const [original, setOriginal] = useState("");
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const display = useHdrDisplay(true, ready, failed);
  useEffect(() => {
    let live = true;
    let url = "";
    void call<ArrayBuffer>("hdr_original", { id }).then((bytes) => {
      if (!live) return;
      url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
      setOriginal(url);
    }).catch(() => { if (live) setFailed(true); });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id]);
  return (
    <div className="space-y-2">
      <HdrDisplayControls display={display} />
      <div className="grid grid-cols-2 gap-2">
        <figure>
          <img className="max-h-64 w-full rounded bg-black object-contain"
            src={failed || !original ? preview.base : original} alt={t("基础图")}
            key={original} style={display.style}
            onLoad={() => { if (original && !failed) setReady(true); }}
            onError={() => setFailed(true)} />
          <figcaption className="muted mt-1">Ultra HDR JPEG</figcaption>
        </figure>
        <figure>
          <img className="max-h-64 w-full rounded bg-black object-contain" src={preview.gain} alt={t("增益图")} />
          <figcaption className="muted mt-1">{t("增益图")}</figcaption>
        </figure>
      </div>
    </div>
  );
}
