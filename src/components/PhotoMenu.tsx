import { toast } from "./Toast";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AppWindow,
  Copy,
  ExternalLink,
  FolderSearch,
  Lock,
  LockOpen,
  Plus,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { call, errorText } from "../types";
import { t, locale } from "../i18n";
import { RemovePhoto } from "./RemovePhoto";
import type { Details } from "./ViewerEdits";

type Editor = { id: string; name: string };
export type MenuTarget = {
  x: number;
  y: number;
  token: string;
  group: number;
  groups?: number[];
  readonly: boolean;
  video?: boolean;
};

function useEditors() {
  const [editors, setEditors] = useState<Editor[]>([]);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    call<Editor[]>("external_editors")
      .then((list) => {
        if (live) setEditors(list);
      })
      .catch((e) => {
        if (live) setError(e);
      });
    return () => {
      live = false;
    };
  }, []);
  async function update(id?: string) {
    setBusy(true);
    setError(undefined);
    try {
      if (id) {
        await call("remove_external_editor", { id });
        setEditors((prev) => prev.filter((x) => x.id !== id));
      } else {
        const item = await call<Editor | null>("add_external_editor", {
          english: locale() === "en",
        });
        if (item)
          setEditors((prev) => [...prev.filter((x) => x.id !== item.id), item]);
        return item;
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return { editors, update, busy, error };
}

export function ExternalEditors() {
  const { editors, update, busy, error } = useEditors();
  return (
    <section className="border-t border-[var(--line)] pt-4 text-xs">
      <div className="flex items-center justify-between gap-3">
        <span>{t("外部修图软件")}</span>
        <button
          type="button"
          className="button subtle"
          disabled={busy}
          onClick={() => void update()}
        >
          <Plus size={14} />
          {t("添加应用…")}
        </button>
      </div>
      {editors.map((item) => (
        <div key={item.id} className="mt-2 flex items-center gap-2 muted">
          <AppWindow size={14} />
          <span className="flex-1 truncate">{item.name}</span>
          <button
            type="button"
            className="icon-btn"
            disabled={busy}
            aria-label={t("移除 {name}", { name: item.name })}
            onClick={() => void update(item.id)}
          >
            <X size={14} />
          </button>
        </div>
      ))}
      {!!error && (
        <p role="alert" className="text-[var(--warn)]">
          {errorText(error)}
        </p>
      )}
    </section>
  );
}

type MenuProps = {
  target: MenuTarget;
  onClose: () => void;
  onError: (error: unknown) => void;
  onHdr?: () => void;
  onLock?: () => void;
  beforeRemove?: () => Promise<boolean>;
  onRemoveSelected?: () => void;
  onRemoved?: () => void;
};

export function PhotoMenu(props: MenuProps) {
  const [removing, setRemoving] = useState(false);
  if (removing)
    return (
      <RemovePhoto
        target={props.target}
        onClose={props.onClose}
        onRemoved={props.onRemoved}
      />
    );
  return (
    <Actions
      {...props}
      remove={async () => {
        if (!props.beforeRemove || (await props.beforeRemove()))
          setRemoving(true);
      }}
    />
  );
}

function Actions({
  target,
  onClose,
  onError,
  onLock,
  onHdr,
  onRemoveSelected,
  remove,
}: MenuProps & { remove: () => Promise<void> }) {
  const { editors, update, busy, error } = useEditors();
  const menu = useRef<HTMLDivElement>(null);
  const { token, group, groups, readonly, video } = target;
  useLayoutEffect(() => {
    const el = menu.current!;
    el.style.left =
      Math.max(6, Math.min(target.x, innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top =
      Math.max(6, Math.min(target.y, innerHeight - el.offsetHeight - 8)) + "px";
  }, [target, editors, error]);
  useEffect(() => {
    const dismiss = (e: Event) => {
      if (!busy && !menu.current?.contains(e.target as Node)) onClose();
    };
    const keyboard = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Tab") {
        e.stopPropagation();
        e.preventDefault();
        onClose();
        return;
      }
      const buttons = Array.from(
        menu.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ??
          [],
      );
      if (
        !buttons.length ||
        !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)
      )
        return;
      e.stopPropagation();
      e.preventDefault();
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const n = buttons.length;
      buttons[
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? n - 1
            : (i + n + (e.key === "ArrowUp" ? -1 : 1)) % n
      ]?.focus();
    };
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("blur", dismiss);
    };
  }, [busy, onClose]);
  function action(action: string, editorId?: string) {
    onClose();
    void call("photo_action", {
      token,
      group,
      action,
      editorId,
      groups: action === "copy_files" ? groups : undefined,
    }).then(() => {
      if (action === "copy_files") toast(t("文件已复制"));
    }).catch(onError);
  }
  async function protect() {
    onClose();
    if (onLock) {
      onLock();
      return;
    }
    try {
      const files = await Promise.all(
        (groups ?? [group]).map(async (id) => ({
          id,
          details: await call<Details>("photo_details", { token, group: id }),
        })),
      );
      if (files.some((file) => file.details.readonly) !== readonly)
        throw Error(t("照片已更改，请刷新图库"));
      for (const { id, details } of files) {
        if (details.readonly === readonly)
          await call("set_library_lock", {
            token,
            group: id,
            stamp: details.stamp,
            readonly: !readonly,
          });
      }
      toast(t(readonly ? "已取消保护" : "已保护"));
    } catch (e) {
      onError(e);
    }
  }
  return createPortal(
    <div
      ref={menu}
      className="photo-menu"
      role="menu"
      aria-label={t("文件操作")}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" onClick={() => action("reveal")}>
        <FolderSearch />
        {t("在资源管理器中显示")}
      </button>
      <button role="menuitem" onClick={() => action("copy_files")}>
        <Copy />
        {t("复制文件")}
      </button>
      {onHdr && <button role="menuitem" onClick={() => {onClose(); onHdr();}}>
        <Sun />{t("生成 Ultra HDR 副本")}
      </button>}
      <button role="menuitem" onClick={() => action("open_default")}>
        <ExternalLink />
        {t("用默认程序打开")}
      </button>
      {video ? (
        <button role="menuitem" onClick={() => action("open_with")}>
          <AppWindow />{t("用其他程序打开…")}
        </button>
      ) : (
        <>
          <hr />
          {editors.length === 0 ? (
            <button
              role="menuitem"
              disabled={busy}
              onClick={async () => {
                const app = await update();
                if (app) action("open_external", app.id);
              }}
            >
              <AppWindow />
              {t("用外部软件打开…")}
            </button>
          ) : (
            editors.map((app) => (
              <button
                role="menuitem"
                key={app.id}
                onClick={() => action("open_external", app.id)}
              >
                <AppWindow />
                <span className="truncate">
                  {t("用 {name} 打开", { name: app.name })}
                </span>
              </button>
            ))
          )}
          {!!error && (
            <p role="alert" className="p-2 text-[var(--warn)]">
              {errorText(error)}
            </p>
          )}
        </>
      )}
      <hr />
      <button
        role="menuitem"
        title={t(readonly ? "已保护" : "未保护")}
        onClick={() => void protect()}
      >
        {readonly ? <Lock aria-hidden /> : <LockOpen aria-hidden />}
        {onLock && !token.startsWith("library-") && groups
          ? t("管理保护")
          : t(readonly ? "取消保护" : "保护")}
      </button>
      {onRemoveSelected ? (
        <button role="menuitem" onClick={() => { onClose(); onRemoveSelected(); }}>
          <Trash2 aria-hidden />{t("删除所选")}…
        </button>
      ) : !video && (
        <button role="menuitem" onClick={() => void remove().catch(onError)}>
          <Trash2 aria-hidden />
          {token.startsWith("library-") ? t("移入回收站…") : t("删除照片…")}
        </button>
      )}
    </div>,
    document.body,
  );
}
