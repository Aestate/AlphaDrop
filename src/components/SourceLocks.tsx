import { t, translateError } from "../i18n";
import { useState } from "react";
import { Lock, LockOpen } from "lucide-react";
import type { Workspace } from "../useWorkspace";
import { errorText } from "../types";
import { displayPath, sourceCopies, sourceName } from "../sourceDetails";
import { CheckBox } from "./Controls";
import { Modal } from "./ui/dialog";

export function SourceLocks({ ui }: { ui: Workspace }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const paths = new Set(ui.lockPaths);
  const files = sourceCopies(ui.plan?.items ?? [], ui.selected).filter((file) =>
    paths.has(file.path),
  );
  const unlocked = files.filter(
    (file) => !file.readonly && ui.unlockedPaths.includes(file.path),
  );
  const chosen = unlocked.filter(
    (file) => !ui.skippedUnlocked.includes(file.path),
  );
  async function change(path: string, readonly: boolean) {
    setBusy(true);
    setError("");
    try {
      await ui.setSourceLock(path, readonly);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function labelFor(id: string) {
    const card = ui.cards.find((row) => row.id === id);
    return card ? sourceName(card) : id;
  }
  if (confirming) {
    return (
      <Modal
        title={t("确认删除刚取消保护的文件")}
        onClose={() => setConfirming(false)}
      >
        <p className="muted mb-4 text-xs">
          {chosen.some((file) => file.card.startsWith("local:"))
            ? t("核对一致后删除原文件。")
            : t("核对一致后删除卡内文件。")}
        </p>
        <div className="max-h-[50vh] overflow-auto">
          {unlocked.map((file) => (
            <div
              key={file.path}
              className="flex items-start gap-3 border-t border-[var(--line)] py-3"
            >
              <CheckBox
                label={t("删除 {source} 的 {file}", {
                  source: labelFor(file.card),
                  file: file.name,
                })}
                checked={!ui.skippedUnlocked.includes(file.path)}
                onChange={(checked) => ui.chooseUnlocked(file.path, checked)}
              />
              <details className="min-w-0 flex-1 text-xs">
                <summary className="cursor-pointer break-all font-medium">
                  {file.name}
                  <span className="muted ml-2 font-normal">
                    {labelFor(file.card)}
                  </span>
                </summary>
                <p className="muted ml-4 mt-1 break-all font-mono">
                  {displayPath(file.path)}
                </p>
              </details>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button
            className="button subtle"
            onClick={() => setConfirming(false)}
          >
            {t("取消")}
          </button>
          <button
            className="button primary danger"
            disabled={!chosen.length || ui.running || ui.saving}
            onClick={() => ui.deleteUnlocked(chosen.map((file) => file.path))}
          >
            {t("确认删除 {n} 个文件", { n: chosen.length })}
          </button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      title={t("源文件保护")}
      onClose={() => {
        if (!busy) ui.closeLocks();
      }}
    >
      <div className="max-h-[55vh] overflow-auto">
        {files.map((file) => {
          const label = labelFor(file.card);
          return (
            <div
              key={file.path}
              className="flex items-center gap-3 border-t border-[var(--line)] py-3"
            >
              <details className="min-w-0 flex-1 text-xs">
                <summary className="cursor-pointer break-all font-medium">
                  {file.name}
                  <span className="muted ml-2 font-normal">{label}</span>
                </summary>
                <p className="muted ml-4 mt-1 break-all font-mono">
                  {displayPath(file.path)}
                </p>
              </details>
              <span
                className="inline-flex gap-1 items-center text-xs shrink-0"
                data-lock-state={file.readonly ? "readonly" : "writable"}
              >
                {file.readonly ? <Lock size={12} /> : <LockOpen size={12} />}
                {file.readonly ? t("已保护") : t("未保护")}
              </span>
              <button
                className="button subtle shrink-0"
                aria-label={
                  file.readonly
                    ? t("取消保护 {source} {file}", {
                        source: label,
                        file: file.name,
                      })
                    : t("保护 {source} {file}", {
                        source: label,
                        file: file.name,
                      })
                }
                disabled={busy}
                onClick={() => change(file.path, !file.readonly)}
              >
                {file.readonly ? t("取消保护") : t("保护")}
              </button>
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-[var(--warn)]">
          {translateError(error)}
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {unlocked.length > 0 && (
          <button
            disabled={busy}
            className="button subtle"
            onClick={() => setConfirming(true)}
          >
            {t("仅删除刚取消保护的 {n} 个文件", { n: unlocked.length })}
          </button>
        )}
        <button
          disabled={busy}
          className="button primary"
          onClick={ui.closeLocks}
        >
          {t("完成")}
        </button>
      </div>
    </Modal>
  );
}
