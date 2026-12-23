import { useEffect, useRef, useState } from "react";
import { CheckCircle2, X, AlertTriangle, FolderOpen, Undo2 } from "lucide-react";
import { t } from "../i18n";
import { call, errorText } from "../types";
import { TaskProgress, useRemovalProgress } from "./TaskProgress";

type Feedback = { message: string; directory?: string; error?: boolean; undo?: string; total?: number };
type Restored = { restored: number; skipped: number; error?: string };
const eventName = "alphadrop:feedback";

export function toast(message: string, directory?: string, undo?: string, total?: number) {
  window.dispatchEvent(new CustomEvent<Feedback>(eventName, { detail: { message, directory, undo, total } }));
}

export function Toast() {
  const [item, setItem] = useState<Feedback>();
  const [hold, setHold] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const active = useRef(false);
  const {step, track} = useRemovalProgress();
  useEffect(() => {
    const show = (event: Event) => {
      if (active.current) return;
      const next = (event as CustomEvent<Feedback>).detail;
      setItem(next);
      setHold(false);
    };
    window.addEventListener(eventName, show);
    return () => window.removeEventListener(eventName, show);
  }, []);
  useEffect(() => {
    if (!item || item.error || hold || restoring) return;
    const timer = window.setTimeout(() => setItem(undefined), item.undo ? 20000 : item.directory ? 9000 : 4200);
    return () => window.clearTimeout(timer);
  }, [item, hold, restoring]);
  useEffect(() => {
    if (!item?.undo) return;
    const timer = window.setTimeout(() => { if (!active.current) setItem(undefined); }, 59000);
    return () => window.clearTimeout(timer);
  }, [item]);

  async function restore(id: string, total: number) {
    if (active.current) return;
    active.current = true;
    setRestoring(true);
    try {
      const result = await track(id, total, () => call<Restored>("undo_removal", {id}));
      const message = t("已恢复 {n} 个文件", {n:result.restored});
      setItem(result.skipped ? {message: message + " · " + t("跳过 {n} 个", {n:result.skipped}) +
        " · " + errorText(result.error), error:true} : {message});
    } catch (error) {
      setItem({message:errorText(error), error:true});
    } finally {
      active.current = false;
      setRestoring(false);
      setHold(false);
    }
  }
  if (!item) return null;
  if (restoring && step) return <div className="app-toast w-96"><div className="min-w-0 flex-1">
    <TaskProgress label={t("正在恢复")} {...step} /></div></div>;
  return (
    <div className="app-toast" role={item.error ? "alert" : "status"}
      onPointerEnter={() => setHold(true)}
      onPointerLeave={() => setHold(false)}
      onFocus={() => setHold(true)}
      onBlur={() => setHold(false)}>
      {item.error ? <AlertTriangle size={15} className="text-[var(--warn)]" /> : <CheckCircle2 size={15} />}
      <span>{item.message}</span>
      {item.undo && <button type="button" className="button subtle" onClick={() => void restore(item.undo!, item.total ?? 1)}>
        <Undo2 size={14} />{t("撤销")}</button>}
      {item.directory && <button type="button" className="button subtle" onClick={() => {
        void call("open_folder", { root: item.directory }).catch(reason =>
          setItem({ message: errorText(reason), error: true }));
      }}><FolderOpen size={14} />{t("打开文件夹")}</button>}
      <button type="button" className="icon-btn compact" title={t("关闭提示")} aria-label={t("关闭提示")}
        onClick={() => {setHold(false); setItem(undefined);}}><X size={14} /></button>
    </div>
  );
}
