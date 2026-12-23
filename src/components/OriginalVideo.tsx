import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Maximize, Minimize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { t } from "../i18n";
import { call } from "../types";

export type VideoInfo = { duration: number; audio: boolean; compatibility: boolean };

type State = {
  ready: boolean; failed: string | null; paused: boolean; eof: boolean;
  width: number; height: number; fps: number; time: number; audio: number;
  hw: string; dropped: number;
};
type Action = "Play" | "Pause" | "Stop" | { Seek: number } | { Volume: number } | { Move: number[] };

function clock(value: number) {
  const s = Math.floor(value);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .slice(s >= 3600 ? 0 : 1).map(n => String(n).padStart(2, "0")).join(":");
}

export function OriginalVideo({ticket, info, fallback}: {
  ticket: string; info: VideoInfo; fallback: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<State>();
  const [full, setFull] = useState(false);
  const [volume, setVolume] = useState(100);
  const previous = useRef(100);
  const [drag, setDrag] = useState<number>();
  const control = (action?: Action) => call<State>("original_control", { ticket, action });
  const send = (action: Action) => void control(action).catch(() => {});
  const toggle = () => send(status?.paused || status?.eof ? "Play" : "Pause");
  const seek = (t: number) => send({Seek: Math.max(0, Math.min(info.duration, t))});
  const adjust = (v: number) => {
    if (v) previous.current = v;
    setVolume(v);
    send({ Volume: v });
  };

  useEffect(() => {
    const area = stage.current!;
    let stopped = false;
    let timer = 0;
    let frame = 0;
    const bounds = () => {
      const r = area.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height].map(n => Math.round(n * window.devicePixelRatio));
    };
    const move = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!stopped) send({ Move: bounds() });
      });
    };
    const resize = new ResizeObserver(move);
    const fullscreen = () => { setFull(!!document.fullscreenElement); move(); };
    const poll = async () => {
      try {
        const state = await control();
        if (stopped) return;
        if (state.failed) {
          console.warn("Original playback unavailable", state.failed);
          return fallback();
        }
        setStatus(state);
        timer = window.setTimeout(poll, state.paused ? 200 : 100);
      } catch {
        if (!stopped) fallback();
      }
    };
    void call("original_start", {ticket, rect: bounds()}).then(() => {
      if (stopped) return;
      resize.observe(area);
      window.addEventListener("resize", move);
      document.addEventListener("fullscreenchange", fullscreen);
      void poll();
    }).catch(() => { if (!stopped) fallback(); });
    return () => {
      stopped = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener("resize", move);
      document.removeEventListener("fullscreenchange", fullscreen);
      send("Stop");
    };
  }, [ticket]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!status?.ready || e.target instanceof HTMLInputElement) return;
      if (e.code === "Space") toggle();
      else if (e.key === "ArrowLeft") seek(status.time - 5);
      else if (e.key === "ArrowRight") seek(status.time + 5);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });

  const pos = drag ?? status?.time ?? 0;
  const paused = status?.paused || status?.eof;
  const label = paused ? t("播放") : t("暂停");
  return <div ref={root} className="video-original" data-ready={!!status?.ready}
    data-width={status?.width} data-height={status?.height} data-fps={status?.fps}
    data-time={status?.time} data-audio={status?.audio} data-paused={status?.paused}
    data-hw={status?.hw} data-dropped={status?.dropped}>
    <div ref={stage} className="original-stage">
      {!status?.ready && <LoaderCircle className="animate-spin" aria-label={t("正在打开视频")} />}
    </div>
    <div className="original-controls">
      <button type="button" disabled={!status?.ready} onClick={toggle} aria-label={label} title={label}>
        {paused ? <Play size={18}/> : <Pause size={18}/>}
      </button>
      <span>{clock(pos)} / {clock(info.duration)}</span>
      <input type="range" className="original-progress" min={0} max={info.duration} step={0.01}
        aria-label={t("播放进度")} value={pos} disabled={!status?.ready}
        onChange={e => {
          const value = e.currentTarget.valueAsNumber;
          if (e.currentTarget.matches(":active")) setDrag(value);
          else seek(value);
        }}
        onPointerUp={e => { seek(e.currentTarget.valueAsNumber); setDrag(undefined); }}
        onPointerCancel={() => setDrag(undefined)} />
      {status?.ready && <span className="original-spec">{t("原片")} · {status.width} × {status.height}
        {status.fps > 0 && " · " + Number(status.fps.toFixed(2)) + " fps"}</span>}
      {info.audio && <>
        <button type="button" aria-label={volume ? t("静音") : t("取消静音")} onClick={() => adjust(volume ? 0 : previous.current)}>
          {volume ? <Volume2 size={18}/> : <VolumeX size={18}/>}
        </button>
        <input type="range" className="original-volume" aria-label={t("音量")} min={0} max={100}
          value={volume} onChange={e => adjust(e.currentTarget.valueAsNumber)} />
      </>}
      <button type="button" aria-label={full ? t("退出全屏") : t("全屏")}
        onClick={() => void (full ? document.exitFullscreen() : root.current?.requestFullscreen())?.catch(() => {})}>
        {full ? <Minimize size={18}/> : <Maximize size={18}/>}
      </button>
    </div>
  </div>;
}
