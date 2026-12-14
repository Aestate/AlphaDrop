import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Folder, Plus, Trash2 } from "lucide-react";
import { t } from "../i18n";
import {
  call,
  size,
  errorText,
  type SettingsData,
  type Profile,
} from "../types";
import { Toggle } from "./Controls";
import {
  ArchiveFormat,
  archiveFormatError,
  ArchivePreview,
} from "./ArchiveFormat";
import { LanguagePicker } from "./LanguagePicker";
import { ExternalEditors } from "./PhotoMenu";
import { Modal } from "./ui/dialog";

const input =
  "w-full rounded-lg border border-[var(--line)] bg-[var(--canvas)] px-3 py-2.5 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]";
const secondary =
  "rounded-lg border border-[var(--line)] px-4 py-2 text-sm transition hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] disabled:opacity-40";
export function SettingsModal({
  relinking = false,
  settings,
  error,
  onClose,
  onSave,
}: {
  relinking?: boolean;
  settings: SettingsData;
  error: string;
  onClose: () => void;
  onSave: (settings: SettingsData) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<SettingsData>(() =>
    structuredClone(settings),
  );
  const [saving, setSaving] = useState(false),
    [localError, setLocalError] = useState("");
  const [cache, setCache] = useState<number>();
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    void call<number>("thumbnail_cache", { clear: false })
      .then(setCache)
      .catch(() => {});
  }, []);
  const p =
    draft.profiles.find((x) => x.id === draft.active) || draft.profiles[0];
  const change = (patch: Partial<Profile>) =>
    setDraft((d) => ({
      ...d,
      profiles: d.profiles.map((x) => (x.id === p.id ? { ...x, ...patch } : x)),
    }));
  const pick = async () => {
    try {
      const root = await open({
        directory: true,
        multiple: false,
        title: t("选择归档目录"),
      });
      if (typeof root === "string") change({ root });
    } catch (e) {
      setLocalError(errorText(e));
    }
  };
  const valid =
    draft.profiles.length > 0 &&
    draft.profiles.every(
      (x) => x.name.trim() && x.root.trim() && !archiveFormatError(x.template),
    );
  const invalidOtherFormat = draft.profiles.some(
    (x) => x.id !== p?.id && archiveFormatError(x.template),
  );
  return (
    <Modal
      headerActions={<LanguagePicker />}
      title={relinking ? t("重新关联历史目录") : t("归档设置")}
      onClose={() => {
        if (!saving) onClose();
      }}
      wide
    >
      {relinking && (
        <p className="text-xs muted mb-4">
          {t("保存后将添加原目录预设，当前导入位置保持不变。")}
        </p>
      )}
      <div className="grid gap-7 sm:grid-cols-[170px_minmax(0,1fr)]">
        <aside className="space-y-1 sm:border-r sm:border-[var(--line)] sm:pr-5">
          <p className="mb-3 text-[10px] tracking-[.18em] text-[var(--muted)]">
            {t("归档预设")}
          </p>
          {draft.profiles.map((x) => (
            <button
              disabled={saving}
              key={x.id}
              onClick={() => setDraft({ ...draft, active: x.id })}
              aria-pressed={p?.id === x.id}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-[var(--primary)] ${p?.id === x.id ? "bg-[var(--hover)] text-[var(--text)]" : "text-[var(--muted)] hover:bg-[var(--hover)]"}`}
            >
              <Folder size={15} className="shrink-0" />
              <span className="truncate">{x.name || t("未命名")}</span>
            </button>
          ))}
          <button
            disabled={saving}
            onClick={() => {
              const id = crypto.randomUUID();
              setDraft({
                ...draft,
                active: id,
                profiles: [
                  ...draft.profiles,
                  {
                    id,
                    name: t("新预设"),
                    root: "",
                    template: "{YYYY}/{YYYY}-{MM}-{DD}",
                    split: false,
                    xml: false,
                    proxy: false,
                    mtime: true,
                    clear_index: false,
                  },
                ],
              });
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-3 text-sm text-[var(--muted)] hover:text-[var(--text)]"
          >
            <Plus size={15} />
            {t("新建预设")}
          </button>
        </aside>
        <fieldset disabled={saving} className="min-w-0 space-y-5 border-0 p-0">
          {p && (
            <>
              <label className="block space-y-2 text-xs text-[var(--muted)]">
                <span>{t("预设名称")}</span>
                <input
                  className={input}
                  value={p.name}
                  onChange={(e) => change({ name: e.target.value })}
                />
              </label>
              <div className="space-y-2">
                <label
                  htmlFor="archive-root"
                  className="text-xs text-[var(--muted)]"
                >
                  {t("目标根目录")}
                </label>
                <div className="flex gap-2">
                  <input
                    id="archive-root"
                    className={input}
                    value={p.root}
                    onChange={(e) => change({ root: e.target.value })}
                  />
                  <button className={secondary + " shrink-0"} onClick={pick}>
                    {t("浏览")}
                  </button>
                </div>
              </div>
              <ArchiveFormat
                key={p.id}
                savedTemplate={
                  settings.profiles.find((x) => x.id === p.id)?.template ??
                  p.template
                }
                template={p.template}
                split={p.split}
                onChange={change}
                disabled={saving}
              />
              <ArchivePreview
                root={p.root}
                template={p.template}
                split={p.split}
                compact
              />
              <div className="space-y-4 border-t border-[var(--line)] pt-5">
                {(
                  [
                    ["xml", "同时导入视频 XML"],
                    ["proxy", "同时导入代理视频"],
                    ["mtime", "文件修改时间使用拍摄时间"],
                    ["clear_index", "整卡清理后归档并清理 AVF_INFO 索引"],
                  ] as const
                ).map(([key, label]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-4 text-xs"
                  >
                    <span>{t(label)}</span>
                    <Toggle
                      disabled={saving}
                      label={t(label)}
                      checked={!!p[key]}
                      onChange={(v) => change({ [key]: v })}
                    />
                  </div>
                ))}
              </div>
              {p.clear_index && (
                <p className="text-xs leading-relaxed text-[var(--warn)]">
                  {t("清空媒体后，先备份并校验索引，再删除卡内索引。")}
                </p>
              )}
              {draft.profiles.length > 1 && (
                <button
                  className="flex items-center gap-2 text-xs text-[var(--muted)] hover:text-[var(--warn)]"
                  onClick={() => {
                    const profiles = draft.profiles.filter(
                      (x) => x.id !== p.id,
                    );
                    setDraft({ ...draft, profiles, active: profiles[0].id });
                  }}
                >
                  <Trash2 size={13} />
                  {t("删除此预设")}
                </button>
              )}
            </>
          )}
          <ExternalEditors />
          <div className="border-t border-[var(--line)] pt-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p id="theme-label" className="text-xs text-[var(--muted)]">
                {t("外观")}
              </p>
            </div>
            <div
              role="group"
              aria-labelledby="theme-label"
              className="inline-flex gap-1 rounded-lg border border-[var(--line)] bg-[var(--canvas)] p-1"
            >
              {(
                [
                  ["system", "跟随系统"],
                  ["dark", "深色"],
                  ["light", "浅色"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  aria-pressed={draft.theme === value}
                  onClick={() => setDraft({ ...draft, theme: value })}
                  className={`rounded-md px-3 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] ${draft.theme === value ? "bg-[var(--hover)] text-[var(--text)]" : "text-[var(--muted)]"}`}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-[var(--line)] pt-4 text-xs">
            <span>
              {t("缩略图缓存")}{" "}
              <span className="muted ml-2">
                {cache === undefined ? "—" : size(cache)} / 256 MB
              </span>
            </span>
            <button
              className="button subtle"
              disabled={!cache || clearing}
              onClick={async () => {
                setClearing(true);
                try {
                  setCache(
                    await call<number>("thumbnail_cache", { clear: true }),
                  );
                } catch (e) {
                  setLocalError(errorText(e));
                } finally {
                  setClearing(false);
                }
              }}
            >
              {t("清空缓存")}
            </button>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span>{t("从来源删除的照片")}</span>
            <button
              className="button subtle"
              type="button"
              onClick={() => {
                setLocalError("");
                void call("open_recovery").catch((e) =>
                  setLocalError(errorText(e)),
                );
              }}
            >
              {t("打开恢复文件夹")}
            </button>
          </div>
        </fieldset>
      </div>
      {invalidOtherFormat && (
        <p role="alert" className="mt-5 text-sm text-[var(--warn)]">
          {t("请为其他预设重新选择归档格式。")}
        </p>
      )}
      {(localError || error) && (
        <p role="alert" className="mt-5 text-sm text-[var(--warn)]">
          {localError || error}
        </p>
      )}
      <div className="sticky -bottom-7 -mb-7 z-10 mt-5 flex justify-end gap-3 border-t border-[var(--line)] py-4 bg-[var(--panel)]">
        <button className={secondary} disabled={saving} onClick={onClose}>
          {t("取消")}
        </button>
        <button
          disabled={saving || !valid}
          className="rounded-lg bg-[var(--primary)] px-5 py-2 text-sm font-medium text-[var(--primary-fg)] hover:brightness-110 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
          onClick={async () => {
            setSaving(true);
            try {
              if (await onSave(draft)) onClose();
            } catch (e) {
              setLocalError(errorText(e));
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? t("正在保存…") : t("保存设置")}
        </button>
      </div>
    </Modal>
  );
}
