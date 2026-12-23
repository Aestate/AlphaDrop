import { Toast } from "./components/Toast";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { t, useLanguage } from "./i18n";
import { desktop } from "./types";
import { ViewerWindow } from "./components/Viewer";
import { SourceLocks } from "./components/SourceLocks";
import { AlertTriangle, LoaderCircle, X } from "lucide-react";
import { Welcome } from "./components/Welcome";
import { TopBar } from "./components/TopBar";
import { WorkspaceTabs } from "./components/WorkspaceTabs";
import { Sidebar } from "./components/Sidebar";
import { useGridColumns } from "./components/VirtualGallery";
import { Gallery } from "./components/Gallery";
import { Library } from "./components/Library";
import { ActionBar } from "./components/ActionBar";
import { Modals } from "./components/Modals";
import { CrossCardDialog, HdrQueueDialog } from "./components/HdrDialogs";
import { useWorkspace } from "./useWorkspace";
import "./style.css";

function App() {
  const ui = useWorkspace();
  const grid = useGridColumns();
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (ui.tab === "library") setVisited(true);
  }, [ui.tab]);
  useEffect(() => {
    if (!desktop) return;
    const listener = listen("photo-updated", (event) =>
      window.dispatchEvent(
        new CustomEvent("photo-update", { detail: event.payload }),
      ),
    );
    return () => {
      void listener.then((stop) => stop());
    };
  }, []);
  if (!ui.ready)
    return (
      <main className="flex h-screen flex-col items-center justify-center gap-4 text-sm">
        {ui.notice ? (
          <>
            <p role="alert">
              {t("读取设置失败")} · {ui.notice}
            </p>
            <button className="button subtle" onClick={() => location.reload()}>
              {t("重试")}
            </button>
          </>
        ) : (
          "AlphaDrop"
        )}
      </main>
    );
  if (ui.settings.first_run) return <Welcome ui={ui} />;
  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-[var(--canvas)] text-[var(--text)] tabular-nums">
      <TopBar ui={ui} />
      <WorkspaceTabs ui={ui} />
      {(visited || ui.tab === "library") && (
        <div
          className={
            ui.tab === "library"
              ? "flex flex-1 min-h-0 overflow-hidden"
              : "hidden"
          }
        >
          <Library ui={ui} grid={grid} />
        </div>
      )}
      <div
        className={
          ui.tab === "import" ? "flex min-h-0 flex-1 overflow-hidden" : "hidden"
        }
      >
        <Sidebar ui={ui} />
        <Gallery ui={ui} grid={grid} />
      </div>
      {ui.tab === "import" && <ActionBar ui={ui} />}
      {ui.notice && !ui.modal && (
        <div
          role="alert"
          className="absolute bottom-16 right-3 z-30 flex max-w-[70%] items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs shadow-xl"
        >
          <AlertTriangle size={14} className="shrink-0 text-[var(--warn)]" />
          <span>{ui.notice}</span>
          <button
            type="button"
            aria-label={t("关闭提示")}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-[var(--hover)]"
            onClick={ui.clearNotice}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {ui.crossRequest ? (
        <CrossCardDialog names={ui.crossRequest.names} answer={ui.answerCross} />
      ) : ui.preparing && !ui.running ? (
        <div role="status" className="absolute inset-0 z-40 flex items-center justify-center bg-black/25">
          <span className="flex items-center gap-2 rounded-lg bg-[var(--panel)] p-4 text-xs shadow-xl">
            <LoaderCircle size={15} className="spin" />{t("正在查找可生成的照片")}
          </span>
        </div>
      ) : ui.lockPaths.length ? (
        <SourceLocks ui={ui} />
      ) : ui.modal === "hdr-queue" ? (
        <HdrQueueDialog onFolder={ui.openFolderHdr} queue={ui.hdrQueue} onClose={ui.closeModal} />
      ) : (
        <Modals ui={ui} />
      )}
    </div>
  );
}

const viewer = desktop && getCurrentWindow().label === "viewer";
if (viewer) document.documentElement.dataset.theme = "dark";

function LocalizedWindow() {
  useLanguage();
  return <>{viewer ? <ViewerWindow /> : <App />}<Toast /></>;
}
createRoot(document.getElementById("root")!).render(<LocalizedWindow />);
