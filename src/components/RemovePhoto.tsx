import { useEffect, useState } from "react";
import { Check, Lock } from "lucide-react";
import { t } from "../i18n";
import { call, errorText } from "../types";
import { displayPath } from "../sourceDetails";
import type { MenuTarget } from "./PhotoMenu";
import { Modal } from "./ui/dialog";

type Preview = {
  confirmation: string;
  choices: { paths: string[]; protected: boolean }[];
};

export function RemovePhoto({
  target,
  onClose,
  onRemoved,
}: {
  target: MenuTarget;
  onClose: () => void;
  onRemoved?: () => void;
}) {
  const { token, group, groups } = target;
  const library = token.startsWith("library-");
  const [preview, setPreview] = useState<Preview>();
  const [choice, setChoice] = useState<number>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void call<Preview>("prepare_removal", { token, group, groups })
      .then((next) => {
        if (!live) return;
        setPreview(next);
        if (next.choices.length === 1 && !next.choices[0].protected)
          setChoice(0);
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [token, group, groups]);
  async function confirm() {
    if (!preview || busy || choice === undefined || error) return;
    setBusy(true);
    try {
      await call("remove_photo", {
        confirmation: preview.confirmation,
        choice,
      });
      onClose();
      onRemoved?.();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  const multiple = (preview?.choices.length ?? 0) > 1;
  return (
    <Modal
      title={library ? t("移入回收站") : t("从来源删除照片")}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="grid gap-3 text-[13px]" data-photo-removal>
        {preview && (
          <>
            {library && preview.choices[0]?.paths.length > 1 && (
              <p>{t("已合并的 RAW+JPG 会成对移入回收站。")}</p>
            )}
            {multiple && <p>{t("选择一个要删除的文件，其他文件保留。")}</p>}
            <div className="grid gap-2 max-h-[38vh] overflow-auto">
              {preview.choices.map((entry, index) => {
                const pathList = (
                  <span className="min-w-0 flex-1">
                    {entry.paths.map((path) => {
                      const full = displayPath(path);
                      const parts = full.split(/[\\/]/);
                      const name = parts.pop();
                      const dcim = parts.findIndex(
                        (part) => part.toUpperCase() === "DCIM",
                      );
                      const source = dcim > 0 ? parts[dcim - 1] : parts[0];
                      return (
                        <span key={path} className="block py-1" title={full}>
                          <strong className="block break-all font-semibold">
                            {!library && source ? source + " · " : ""}
                            {name}
                          </strong>
                          <span className="muted block break-all text-xs mt-1">
                            {parts.join("\\")}
                          </span>
                        </span>
                      );
                    })}
                  </span>
                );
                if (!multiple)
                  return (
                    <div key={index} className="flex gap-2 items-center">
                      {pathList}
                    </div>
                  );
                return (
                  <button
                    type="button"
                    key={index}
                    disabled={busy || entry.protected}
                    className="flex w-full items-center gap-2 text-left rounded-lg border border-[var(--line)] px-3 py-2 enabled:hover:bg-[var(--hover)] aria-pressed:border-[#ff6a00]"
                    aria-pressed={choice === index}
                    onClick={() => setChoice(index)}
                  >
                    {pathList}
                    {entry.protected ? (
                      <>
                        <Lock size={13} />
                        {t("已保护")}
                      </>
                    ) : choice === index ? (
                      <Check size={16} />
                    ) : null}
                  </button>
                );
              })}
            </div>
            <p className="muted text-xs">
              {library
                ? t("可以从 Windows 回收站还原这些文件。")
                : t(
                    "先在电脑保存并校验，再删除所选文件。可在设置中打开恢复文件夹。",
                  )}
            </p>
            {preview.choices.every((x) => x.protected) && (
              <p role="alert">{t("请先取消保护")}</p>
            )}
          </>
        )}
        {!preview && !error && <span role="status">{t("正在检查照片…")}</span>}
        {error && (
          <p role="alert" className="text-[var(--warn)]">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 mt-2">
          <button className="button subtle" disabled={busy} onClick={onClose}>
            {t("取消")}
          </button>
          <button
            className="button primary"
            disabled={!preview || choice === undefined || busy || !!error}
            onClick={() => void confirm()}
          >
            {busy ? t("正在处理…") : library ? t("移入回收站") : t("确认删除")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
