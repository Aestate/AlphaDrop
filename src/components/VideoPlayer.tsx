import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, LoaderCircle, X } from "lucide-react";
import { t } from "../i18n";
import { call, errorText } from "../types";
import { OriginalVideo, type VideoInfo } from "./OriginalVideo";
import "./VideoPlayer.css";

type Props = {
  token: string;
  group: number;
  title: string;
  onClose: () => void;
};

export default function VideoPlayer({ token, group, title, onClose }: Props) {
  const [ticket, setTicket] = useState<string>();
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [useOriginal, setUseOriginal] = useState(false);
  const [failure, setFailure] = useState("");
  const [externalBusy, setExternalBusy] = useState(false);
  const [externalError, setExternalError] = useState("");
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let closed = false;
    let active: string | undefined;
    setTicket(undefined);
    setInfo(null);
    setUseOriginal(false);
    setFailure("");
    setExternalError("");
    void call<string>("open_video", { token, group })
      .then(async (id) => {
        active = id;
        if (closed) void call("close_video", { ticket: id }).catch(() => {});
        else {
          const meta = await call<VideoInfo | null>("video_info", { ticket: id });
          if (closed) return;
          setInfo(meta);
          setUseOriginal(!!meta?.compatibility);
          setTicket(id);
        }
      })
      .catch((error) => {
        if (!closed) setFailure(errorText(error));
      });
    return () => {
      closed = true;
      if (active) void call("close_video", { ticket: active }).catch(() => {});
    };
  }, [token, group]);

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = document.getElementById("root");
    const wasInert = root?.inert ?? false;
    if (root) root.inert = true;
    closeButton.current?.focus();
    return () => {
      if (root) root.inert = wasInert;
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.fullscreenElement) return; // Native Escape first leaves fullscreen.
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [onClose]);

  async function openExternal() {
    setExternalBusy(true);
    setExternalError("");
    try {
      await call("play_video", { token, group });
      onClose();
    } catch (error) {
      setExternalError(errorText(error));
    } finally {
      setExternalBusy(false);
    }
  }

  return createPortal(
    <div className="video-player-backdrop">
      <section className="video-player-dialog" role="dialog" aria-modal="true" aria-label={t("视频播放")}>
        <header className="video-player-header">
          <div className="video-player-title" title={title}>{title}</div>
          <button
            type="button"
            className="video-player-close"
            aria-label={t("关闭")}
            title={t("关闭")}
            ref={closeButton}
            onClick={onClose}
          ><X size={20} /></button>
        </header>
        <div className="video-player-stage">
          {failure ? (
            <div className="video-player-message" role="alert">
              <p>{t("内置播放器无法播放此视频")}</p>
              <p className="video-player-detail">{failure}</p>
            </div>
          ) : ticket && useOriginal && info ? (
            <OriginalVideo ticket={ticket} info={info} fallback={() => setFailure(t("此视频格式或编码可能不受支持，请尝试系统播放器"))} />
          ) : ticket ? (
            <video
              key={ticket}
              src={"http://alphavideo.localhost/" + ticket}
              controls
              autoPlay
              autoFocus
              controlsList="nodownload"
              playsInline
              preload="metadata"
              onError={() => info ? setUseOriginal(true) : setFailure(t("此视频格式或编码可能不受支持，请尝试系统播放器"))}
              aria-label={title}
            />
          ) : (
            <div className="video-player-message" role="status">
              <LoaderCircle size={24} className="animate-spin" />
              {t("正在打开视频")}
            </div>
          )}
        </div>
        {failure && <footer className="video-player-footer">
          {externalError && <p role="alert" className="video-player-external-error">{externalError}</p>}
          <button type="button" className="video-player-external" disabled={externalBusy} onClick={() => void openExternal()}>
            <ExternalLink size={16} />{t("使用系统播放器打开")}
          </button>
        </footer>}
      </section>
    </div>,
    document.body,
  );
}