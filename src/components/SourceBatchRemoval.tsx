import { useEffect, useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { type Card, type Item, call, errorText, size } from "../types";
import { t } from "../i18n";
import { displayPath } from "../sourceDetails";
import { Modal } from "./ui/dialog";
import { TaskProgress, useRemovalProgress } from "./TaskProgress";
import { toast } from "./Toast";

type Source = { card: Card; groups: number[]; count: number; bytes: number };
export type SourceRemovalRequest = { token: string; sources: Source[] };
type Preview = { confirmation: string; paths: string[]; protected: number };
type Result = { undo?: string; moved: number; error: string | null };

export function sourceRemovalRequest(token: string, cards: Card[], items: Item[]): SourceRemovalRequest {
  const sources = cards.flatMap(card => {
    const groups = new Set<number>();
    let count = 0;
    let bytes = 0;
    for (const item of items) {
      for (const file of item.sources) {
        if (file.card !== card.id || !["jpg", "raw", "heif", "video"].includes(file.kind)) continue;
        groups.add(item.group);
        count++;
        bytes += file.size;
      }
    }
    return count ? [{ card, groups: [...groups], count, bytes }] : [];
  });
  return { token, sources };
}

export function SourceBatchRemoval({ request, onClose, onChanged }: {
  request: SourceRemovalRequest;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { token, sources } = request;
  const { step, track } = useRemovalProgress();
  const [source, choose] = useState<Source | undefined>(sources.length === 1 ? sources[0] : undefined);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [finished, setFinished] = useState(false);
  const [shown, setShown] = useState(50);
  useEffect(() => {
    if (!source) return;
    let live = true;
    call<Preview>("prepare_source_batch", { token, groups: source.groups, card: source.card.id })
      .then(value => { if (live) setPreview(value); })
      .catch(e => { if (live) setFailure(errorText(e)); });
    return () => { live = false; };
  }, [source, token]);
  const n = preview?.paths.length ?? 0;
  async function remove() {
    if (!preview || !n || busy || failure || finished) return;
    setBusy(true);
    try {
      const result = await track(preview.confirmation, n, () =>
        call<Result>("remove_source_batch", { confirmation: preview.confirmation }));
      onChanged();
      const summary = t("已删除 {n} 个文件，可在设置中找回。", { n: result.moved });
      if (result.error && !result.moved) {
        setFinished(true);
        setFailure(summary + " " + errorText(result.error));
      } else {
        onClose();
        toast(result.error ? summary + " " + errorText(result.error) : summary, undefined, result.undo, result.moved);
      }
    } catch (e) {
      setFinished(true);
      setFailure(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t("从来源删除所选文件")} onClose={() => { if (!busy) onClose(); }}>
      <div className="grid min-w-0 grid-cols-1 gap-3 text-[13px]" data-batch-removal>
        {sources.length > 1 && <p>{t("选择要删除文件的卡，其他卡保持不变。")}</p>}
        {!sources.length && <p>{t("没有可删除的照片或视频")}</p>}
        {sources.map(entry => (
          <button key={entry.card.id} type="button" aria-pressed={entry === source}
            className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--line)] px-3 py-2 text-left aria-pressed:border-[var(--brand)] enabled:hover:bg-[var(--hover)]"
            disabled={busy || finished || sources.length === 1} style={sources.length === 1 ? {opacity: 1} : undefined}
            onClick={() => {
              if (entry === source) return;
              setPreview(undefined);
              setFailure("");
              setShown(50);
              choose(entry);
            }}>
            {entry === source && <Check size={15} />}
            <span className="min-w-0 flex-1 truncate" title={displayPath(entry.card.root)}>
              {entry.card.label} {displayPath(entry.card.root).match(/^[A-Za-z]:/)?.[0]}
            </span>
            <span>{t("{n} 个文件", { n: entry.count })} · {size(entry.bytes)}</span>
          </button>
        ))}
        {source && !preview && !failure && <LoaderCircle className="spin" size={16} />}
        {busy && step && <TaskProgress label={t("删除进度")} {...step} />}
        {preview && !finished && !busy && <>
          {!!preview.protected && <p>{t("含受保护文件，已保留 {n} 个文件。", { n: preview.protected })}</p>}
          {!!n && <>
            <div className="max-h-[28vh] min-w-0 overflow-auto text-xs">
              {preview.paths.slice(0, shown).map(path => {
                const full = displayPath(path);
                const parts = full.split(/[\\/]/);
                const name = parts.pop();
                return (
                  <div key={path} className="flex items-baseline gap-4 py-1" title={full}>
                    <strong className="max-w-[60%] shrink-0 break-all font-medium">{name}</strong>
                    <span className="muted ml-auto min-w-0 truncate" dir="rtl">
                      <bdi>{parts.join("\\")}</bdi>
                    </span>
                  </div>
                );
              })}
              {n > shown && <button className="button subtle" disabled={busy} onClick={() => setShown(shown + 100)}>{t("显示更多")}</button>}
            </div>
            <p className="muted text-xs">{t("先在电脑保存并校验，再删除所选文件。可在设置中打开恢复文件夹。")}</p>
          </>}
        </>}
        {failure && <p role="alert" className="break-all text-[var(--warn)]">{failure}</p>}
        <div className="flex justify-end gap-2">
          <button className="button subtle" disabled={busy} onClick={onClose}>{finished ? t("完成") : t("取消")}</button>
          {!finished && <button className="button primary" disabled={!n || busy || !!failure} onClick={() => void remove()}>
            {busy ? t("正在处理…") : n ? t("确认删除 {n} 个文件", { n }) : t("确认删除")}
          </button>}
        </div>
      </div>
    </Modal>
  );
}
