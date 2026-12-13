import { useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Aperture, ArrowRight, FolderOpen } from "lucide-react";
import { t } from "../i18n";
import { errorText, type Profile } from "../types";
import type { Workspace } from "../useWorkspace";
import {
  ArchiveFormat,
  archiveFormatError,
  ArchivePreview,
} from "./ArchiveFormat";
import { LanguagePicker } from "./LanguagePicker";
import "./Welcome.css";

function folderError(root: string) {
  if (!root) return t("请输入或选择保存文件夹。");
  const path = root
    .replace(/\//g, "\\")
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\(?=[A-Z]:\\)/i, "");
  const drive = /^[A-Z]:\\/i.test(path);
  const network = /^\\\\[^\\]+\\[^\\]+(?:\\|$)/.test(path);
  if (!drive && !network) return t("请输入包含盘符的完整路径，或选择文件夹。");

  const parts = path
    .slice(drive ? 3 : 2)
    .split("\\")
    .filter(Boolean);
  if (parts.some((part) => /[<>:"|?*\x00-\x1f]|[. ]$/.test(part))) {
    return t("路径含有无效的文件夹名称。");
  }
  if (parts.length <= (network ? 2 : 0))
    return t("请选择盘符或共享目录下的子文件夹。");
  return "";
}

export function Welcome({ ui }: { ui: Workspace }) {
  const [rootDraft, setRoot] = useState<string>();
  const [nameDraft, setName] = useState<string>();
  const [format, setFormat] = useState<
    Partial<Pick<Profile, "template" | "split">>
  >({});
  const [localError, setLocalError] = useState("");
  const [choosing, setChoosing] = useState(false);
  const root = (rootDraft ?? ui.profile.root).trim();
  const defaultName =
    ui.profile.name === "我的照片" ? t("我的照片") : ui.profile.name;
  const name = (nameDraft ?? defaultName).trim() || t("我的照片");
  const template = format.template ?? ui.profile.template;
  const split = format.split ?? ui.profile.split;
  const rootError = folderError(root);
  const pathError = rootDraft !== undefined || root ? rootError : "";
  const valid = !rootError && !archiveFormatError(template);

  function changeRoot(path: string) {
    setRoot(path);
    setLocalError("");
    if (ui.notice) ui.clearNotice();
  }

  async function browse() {
    setChoosing(true);
    setLocalError("");
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: t("选择保存文件夹"),
      });
      if (typeof selected === "string") changeRoot(selected);
    } catch (error) {
      setLocalError(errorText(error));
    } finally {
      setChoosing(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ui.saving || choosing || !valid) return;
    setLocalError("");
    await ui.saveSettings({
      ...ui.settings,
      profiles: [{ ...ui.profile, root, name, template, split }],
    });
  }

  const message = localError || ui.notice;

  return (
    <main className="welcome" aria-labelledby="welcome-title">
      <div className="welcome-shell">
        <header className="welcome-brand-row">
          <div className="welcome-brand">
            <Aperture aria-hidden="true" size={24} strokeWidth={1.8} />
            <span>
              AlphaDrop<span className="welcome-brand-dot">.</span>
            </span>
          </div>
          <LanguagePicker />
        </header>

        <div className="welcome-layout">
          <section className="welcome-setup">
            <header>
              <h1 id="welcome-title">{t("设置照片归档")}</h1>
              <p>{t("选择保存文件夹，导入时按拍摄日期整理照片和视频。")}</p>
            </header>

            <form className="welcome-form" onSubmit={save}>
              <div className="welcome-field">
                <label htmlFor="welcome-root">{t("保存文件夹")}</label>
                <div className="welcome-path-row">
                  <input
                    id="welcome-root"
                    aria-label={t("保存文件夹")}
                    aria-invalid={Boolean(pathError)}
                    aria-describedby={
                      pathError ? "welcome-path-error" : undefined
                    }
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t("例如 D:\\照片\\AlphaDrop")}
                    value={rootDraft ?? ui.profile.root}
                    disabled={ui.saving}
                    onChange={(event) => changeRoot(event.target.value)}
                  />
                  <button
                    className="welcome-browse"
                    type="button"
                    disabled={ui.saving || choosing}
                    onClick={browse}
                  >
                    <FolderOpen aria-hidden="true" size={17} />
                    {t("浏览")}
                  </button>
                </div>
                {pathError && (
                  <p
                    id="welcome-path-error"
                    className="welcome-error"
                    role="alert"
                  >
                    {pathError}
                  </p>
                )}
              </div>

              <div className="welcome-field">
                <label htmlFor="welcome-name">
                  {t("预设名称")} <span>{t("可选")}</span>
                </label>
                <input
                  id="welcome-name"
                  aria-label={t("预设名称")}
                  autoComplete="off"
                  placeholder={t("我的照片")}
                  value={nameDraft ?? defaultName}
                  disabled={ui.saving}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>

              <ArchiveFormat
                savedTemplate={ui.profile.template}
                template={template}
                split={split}
                onChange={(patch) =>
                  setFormat((current) => ({ ...current, ...patch }))
                }
                disabled={ui.saving}
              />

              {message && (
                <p className="welcome-error" role="alert">
                  {message}
                </p>
              )}
              <button
                className="welcome-continue"
                type="submit"
                disabled={ui.saving || choosing || !valid}
              >
                {ui.saving ? t("正在保存…") : t("开始使用")}
                <ArrowRight aria-hidden="true" size={17} />
              </button>
            </form>
          </section>

          <ArchivePreview
            root={root}
            name={name}
            template={template}
            split={split}
          />
        </div>
      </div>
    </main>
  );
}
