import { memo, useEffect, useRef, useState } from "react";
import { Film, Play, Image as ImageIcon } from "lucide-react";
import { call, desktop } from "../types";

const recent = new Map<string, string>();
const pending = new Set<() => Promise<void>>();
let active = 0;
function pump() {
  while (active < 3 && pending.size) {
    const task = pending.values().next().value!;
    pending.delete(task);
    active++;
    void task().finally(() => {
      active--;
      pump();
    });
  }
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
  const [loaded, setLoaded] = useState({ key, url: recent.get(key) });
  const url = loaded.key === key ? loaded.url : recent.get(key);
  useEffect(() => {
    const element = target.current;
    if (!element || !token || !desktop) return;
    const cached = recent.get(key);
    if (cached) {
      recent.delete(key);
      recent.set(key, cached);
      setLoaded({ key, url: cached });
      return;
    }
    let live = true;
    async function request() {
      try {
        const image = await call<string>("thumbnail", { token, group });
        recent.set(key, image);
        if (recent.size > 384) recent.delete(recent.keys().next().value!);
        if (live) setLoaded({ key, url: image });
      } catch {
        /* Unavailable embedded preview: keep the format icon. */
      }
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!live) return;
        if (entry.isIntersecting) {
          observer.disconnect();
          pending.add(request);
          pump();
        }
      },
      { rootMargin: "180px" },
    );
    observer.observe(element);
    return () => {
      live = false;
      observer.disconnect();
      pending.delete(request);
    };
  }, [key, token, group, video]);
  const sideways = rotation % 180 !== 0;
  return (
    <div ref={target} className="thumb" data-video={video || undefined}>
      {url && video && (
        <span className="absolute z-[1] grid h-7 w-7 place-items-center rounded-full bg-black/50 text-white pointer-events-none">
          <Play size={13} fill="currentColor" />
        </span>
      )}
      {url ? (
        <img
          src={url}
          alt=""
          decoding="async"
          style={{
            transform: `rotate(${rotation}deg)`,
            width: sideways ? "66.667%" : "100%",
            height: sideways ? "150%" : "100%",
            maxWidth: "none",
            flexShrink: 0,
          }}
        />
      ) : video ? (
        <Film size={24} />
      ) : (
        <ImageIcon size={24} />
      )}
    </div>
  );
});
