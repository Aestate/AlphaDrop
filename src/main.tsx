import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { t, useLanguage } from "./i18n";
import { desktop } from "./types";
import { ViewerWindow } from "./components/Viewer";
import { SourceLocks } from "./components/SourceLocks";
import { AlertTriangle, X } from "lucide-react";
import { Welcome } from "./components/Welcome";
import { TopBar } from "./components/TopBar";
import { Sidebar } from "./components/Sidebar";
import { Gallery } from "./components/Gallery";
import { Library } from "./components/Library";
import { ActionBar } from "./components/ActionBar";
import { Modals } from "./components/Modals";
import { useWorkspace } from "./useWorkspace";
import "./style.css";

function App() {
  const ui = useWorkspace();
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
      {(visited || ui.tab === "library") && (
        <div
          className={
            ui.tab === "library"
              ? "flex flex-1 min-h-0 overflow-hidden"
              : "hidden"
          }
        >
          <Library ui={ui} />
        </div>
      )}
      <div
        className={
          ui.tab === "import" ? "flex min-h-0 flex-1 overflow-hidden" : "hidden"
        }
      >
        <Sidebar ui={ui} />
        <Gallery ui={ui} />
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
      {ui.lockPaths.length ? <SourceLocks ui={ui} /> : <Modals ui={ui} />}
    </div>
  );
}

const viewer = desktop && getCurrentWindow().label === "viewer";
function LocalizedWindow() {
  useLanguage();
  return viewer ? <ViewerWindow /> : <App />;
}
createRoot(document.getElementById("root")!).render(<LocalizedWindow />);
