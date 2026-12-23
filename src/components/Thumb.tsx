import { memo, useEffect, useRef, useState } from "react";
import { Film, Play, Image as ImageIcon } from "lucide-react";
import { call, desktop } from "../types";
import { t } from "../i18n";
import { heifExtensionRequired } from "./ViewerCanvas";

type Thumbnail = {url: string; hdr: boolean};
const recent = new Map<string, Thumbnail>();
type Job = { video: boolean; run: () => Promise<void> };
const visible = new Set<Job>();
const nearby = new Set<Job>();
const loading = new Map<string, Promise<Thumbnail>>();
const limit = Math.max(2, Math.min(5, Math.floor((navigator.hardwareConcurrency || 6) / 3)));
let active = 0;
let videos = 0;

function pump() {
  while (active < limit) {
    // Keep capacity for a new viewport. Video seeks are especially expensive.
    const queue = visible.size ? visible : nearby;
    if (queue === nearby && active >= Math.min(2, limit - 1)) break;
    const job = [...queue].find(job => !job.video || videos < 2);
    if (!job) break;
    queue.delete(job);
    active++;
    if (job.video) videos++;
    void job.run().finally(() => {
      active--;
      if (job.video) videos--;
      pump();
    });
  }
}

async function fetchThumb(key: string, token: string, group: number): Promise<Thumbnail> {
  const [url, hdr] = await call<[string, boolean]>("thumbnail_info", { token, group });
  const image = { url, hdr };
  recent.set(key, image);
  if (recent.size > 384) recent.delete(recent.keys().next().value!);
  return image;
}
type Props = {
  token: string;
  group: number;
  imageKey?: string;
  video: boolean;
  rotation?: number;
};
export const Thumb = memo(function Thumb({
  token,
  group,
  imageKey = token,
  video,
  rotation = 0,
}: Props) {
  const key = imageKey + ":" + group;
  const target = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState({ key, info: recent.get(key) });
  const info = loaded.key === key ? loaded.info : recent.get(key);
  const url = info?.url;
  const [failedHeif, setFailedHeif] = useState("");
  useEffect(() => {
    const element = target.current;
    if (!element || !token || !desktop) return;
    const cached = recent.get(key);
    if (cached) {
      recent.delete(key);
      recent.set(key, cached);
      setLoaded({ key, info: cached });
      return;
    }
    let live = true;
    let started = false;
    let onScreen = false;
    let near = false;
    const job: Job = { video, run: request };
    async function request() {
      started = true;
      viewport.disconnect();
      buffer.disconnect();
      try {
        const id = token + ":" + group;
        const hit = recent.get(key);
        if (!hit && !loading.has(id)) {
          loading.set(id, fetchThumb(key, token, group).finally(() => loading.delete(id)));
        }
        const info = hit ?? await loading.get(id);
        if (live) setLoaded({ key, info });
      } catch (error) {
        if (live && heifExtensionRequired(error)) setFailedHeif(key);
      }
    }
    function schedule() {
      if (!live || started) return;
      visible.delete(job);
      nearby.delete(job);
      if (onScreen) visible.add(job);
      else if (near) nearby.add(job);
      pump();
    }
    const root = element.closest(".virtual-gallery");
    const viewport = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      schedule();
    }, { root });
    const buffer = new IntersectionObserver(([entry]) => {
      near = entry.isIntersecting;
      schedule();
    }, { root, rootMargin: "180px 0px" });
    viewport.observe(element);
    buffer.observe(element);
    return () => {
      live = false;
      viewport.disconnect();
      buffer.disconnect();
      visible.delete(job);
      nearby.delete(job);
    };
  }, [key, token, group, video]);
  const sideways = rotation % 180 !== 0;
  return (
    <div ref={target} className="thumb" data-video={video || undefined}>
      {info?.hdr && <span className="hdr-badge" title="Ultra HDR" aria-label="Ultra HDR">HDR</span>}
      {url && video && (
        <span className="absolute z-[1] grid h-7 w-7 place-items-center rounded-full bg-black/50 text-white pointer-events-none">
          <Play size={13} fill="currentColor" />
        </span>
      )}
      {url ? (
        <img
          src={url}
          data-sideways={sideways || undefined}
          alt=""
          decoding="async"
          style={{
            transform: `rotate(${rotation}deg)`,
            maxWidth: "none",
            flexShrink: 0,
          }}
        />
      ) : failedHeif === key ? (
        <span className="text-xs p-1" title={t("请检查文件是否完整，或在 Microsoft Store 获取 HEIF 图像扩展")}>
          {t("无法读取 HEIF 照片")}
        </span>
      ) : video ? (
        <Film size={24} />
      ) : (
        <ImageIcon size={24} />
      )}
    </div>
  );
});
