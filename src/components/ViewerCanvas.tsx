import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent, MouseEvent } from "react";
import { call, errorText } from "../types";
import { t } from "../i18n";

export type PreviewCache = Map<string, Promise<string>>;
export type ViewState = {
  zoom: "fit" | "original" | number;
  x: number;
  y: number;
};
export const fitView: ViewState = { zoom: "fit", x: 0, y: 0 };

export function requestPreview(
  cache: PreviewCache,
  token: string,
  group: number,
) {
  const key = token + ":" + group;
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const request = call<string>("preview", { token, group });
  cache.set(key, request);
  if (cache.size > 6) cache.delete(cache.keys().next().value!);
  void request.catch(() => {
    if (cache.get(key) === request) cache.delete(key);
  });
  return request;
}

export function usePreview(cache: PreviewCache, token: string, group: number) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    requestPreview(cache, token, group)
      .then((preview) => {
        if (live) setUrl(preview);
      })
      .catch(() => {
        if (live) setUrl("");
      });
    return () => {
      live = false;
    };
  }, [cache, group, token]);
  return url;
}

export function useOriginal(
  token: string,
  group: number,
  enabled: boolean,
  raw: boolean,
) {
  const [windowsRaw, setWindowsRaw] = useState(false);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setUrl("");
    setError(null);
    setLoading(enabled);
    setWindowsRaw(false);
    if (!enabled) return;
    let live = true;
    let objectUrl = "";
    async function load() {
      if (raw) {
        try {
          const decoded = await call<ArrayBuffer>("original", {
            token,
            group,
            windowsRaw: true,
          });
          if (live) setWindowsRaw(true);
          return decoded;
        } catch {
          if (!live) return;
        }
      }
      return call<ArrayBuffer>("original", { token, group });
    }
    load()
      .then((bytes) => {
        if (!live) return;
        if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength)
          throw new Error("原片数据无效");
        objectUrl = URL.createObjectURL(
          new Blob([bytes], { type: "image/jpeg" }),
        );
        setUrl(objectUrl);
      })
      .catch((reason) => {
        if (live) setError(reason);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [enabled, group, token, raw]);
  return {
    windowsRaw,
    url: enabled ? url : "",
    loading: enabled && loading,
    error:
      enabled && error
        ? t("无法打开原片 · {detail}", { detail: errorText(error) })
        : "",
  };
}

type Measurement = { width: number; height: number };
type PhotoCanvasProps = {
  url: string | null;
  name: string;
  angle: number;
  view: ViewState;
  setView: (view: ViewState) => void;
  onImageError?: () => void;
  onSize?: (width: number, height: number) => void;
};

export function PhotoCanvas({
  url,
  name,
  angle,
  view,
  setView,
  onImageError,
  onSize,
}: PhotoCanvasProps) {
  const frame = useRef<HTMLDivElement>(null);
  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  const [viewport, setViewport] = useState({ width: 0, height: 0, ratio: 1 });
  const [image, setImage] = useState<Measurement & { url: string }>();
  const drag = useRef<{
    id: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
  }>();
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const element = frame.current!;
    function measure() {
      setViewport({
        width: element.clientWidth,
        height: element.clientHeight,
        ratio: window.devicePixelRatio || 1,
      });
    }
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    measure();
    const zoom = (event: WheelEvent) => wheel.current(event);
    element.addEventListener("wheel", zoom, { passive: false });
    window.addEventListener("resize", measure);
    return () => {
      resize.disconnect();
      element.removeEventListener("wheel", zoom);
      window.removeEventListener("resize", measure);
    };
  }, []);

  const loaded = image && image.url === url ? image : undefined;
  const rotated = angle % 180 !== 0;
  const width = (rotated ? loaded?.height : loaded?.width) || 1;
  const height = (rotated ? loaded?.width : loaded?.height) || 1;
  const fit = Math.min(viewport.width / width, viewport.height / height) || 1;
  const getScale = (zoom: ViewState["zoom"]) => {
    if (zoom === "original") return 1 / viewport.ratio;
    return zoom === "fit" ? fit : zoom * fit;
  };
  const scale = getScale(view.zoom);
  const bounds = (factor: number) => ({
    x: Math.max(0, (width * factor - viewport.width) / 2),
    y: Math.max(0, (height * factor - viewport.height) / 2),
  });
  const clamp = (x: number, y: number, factor: number) => {
    const edge = bounds(factor);
    return {
      x: Math.max(-edge.x, Math.min(edge.x, x)),
      y: Math.max(-edge.y, Math.min(edge.y, y)),
    };
  };
  const offset = clamp(view.x, view.y, scale);
  const limits = bounds(scale);
  const pannable = !!loaded && (limits.x > 0 || limits.y > 0);
  const center = (frameSize: number, imageSize: number, shift: number) => {
    const position = frameSize / 2 + shift;
    if (view.zoom !== "original") return position;
    const half = (imageSize * scale) / 2;
    return (
      Math.round((position - half) * viewport.ratio) / viewport.ratio + half
    );
  };

  function zoomAt(zoom: ViewState["zoom"], clientX: number, clientY: number) {
    const rect = frame.current!.getBoundingClientRect();
    const anchorX = clientX - rect.left - rect.width / 2;
    const anchorY = clientY - rect.top - rect.height / 2;
    const next = getScale(zoom);
    const factor = next / scale;
    setView({
      zoom,
      ...clamp(
        anchorX + (offset.x - anchorX) * factor,
        anchorY + (offset.y - anchorY) * factor,
        next,
      ),
    });
  }

  wheel.current = (event) => {
    if (!loaded) return;
    event.preventDefault();
    const delta =
      event.deltaY *
      (event.deltaMode === 1 ? 14 : event.deltaMode === 2 ? 300 : 1);
    if (!delta) return;
    const multiplier = Math.exp(Math.max(-1, Math.min(1, -delta / 390)));
    const minimum = Math.min(1, scale / fit);
    const zoom = Math.max(minimum, Math.min(12, (scale / fit) * multiplier));
    zoomAt(
      Math.abs(zoom - 1) < 0.001 ? "fit" : zoom,
      event.clientX,
      event.clientY,
    );
  };

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!pannable || event.button !== 0) return;
    drag.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      ...offset,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    setView({
      zoom: view.zoom,
      ...clamp(
        active.x + event.clientX - active.startX,
        active.y + event.clientY - active.startY,
        scale,
      ),
    });
  }

  function stopDrag() {
    drag.current = undefined;
    setDragging(false);
  }

  function onClick(event: MouseEvent<HTMLImageElement>) {
    if (view.zoom === "fit") zoomAt(2, event.clientX, event.clientY);
  }

  return (
    <div
      ref={frame}
      className="viewer-canvas"
      data-pannable={pannable}
      data-dragging={dragging}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onLostPointerCapture={stopDrag}
      onPointerCancel={stopDrag}
    >
      {url === null ? (
        <LoaderCircle
          className="spin viewer-canvas-status"
          aria-label={t("加载照片")}
          size={23}
        />
      ) : url ? (
        <div
          className="viewer-canvas-center"
          style={{
            left: center(viewport.width, width, offset.x),
            top: center(viewport.height, height, offset.y),
          }}
        >
          <img
            key={url}
            alt={name}
            src={url}
            draggable={false}
            className={view.zoom === "fit" ? "viewer-canvas-fit" : undefined}
            style={{
              width: (loaded?.width || 1) * scale,
              height: (loaded?.height || 1) * scale,
              transform: "rotate(" + angle + "deg)",
            }}
            onLoad={(event) => {
              const img = event.currentTarget;
              onSize?.(img.naturalWidth, img.naturalHeight);
              setImage({
                width: img.naturalWidth,
                height: img.naturalHeight,
                url,
              });
            }}
            onClick={onClick}
            onError={onImageError}
          />
        </div>
      ) : (
        <p className="muted viewer-canvas-status">{t("无可用预览")}</p>
      )}
    </div>
  );
}

export function PreviewHistogram({ url }: { url: string | null }) {
  const [histogram, setHistogram] = useState<number[]>();
  useEffect(() => {
    setHistogram(undefined);
    if (!url) return;
    let active = true;
    const image = new Image();
    image.onload = () => {
      if (!active) return;
      const canvas = document.createElement("canvas");
      const scale = Math.min(
        1,
        256 / Math.max(image.naturalWidth, image.naturalHeight),
      );
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const bins = Array<number>(64).fill(0);
      for (let i = 0; i < data.length; i += 4) {
        const luma =
          0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        bins[Math.min(bins.length - 1, Math.floor(luma / 4))]++;
      }
      setHistogram(bins);
    };
    image.src = url;
    return () => {
      active = false;
      image.onload = null;
    };
  }, [url]);

  if (!histogram) return <p className="muted text-xs">{t("暂无亮度数据")}</p>;
  const highest = Math.max(1, ...histogram);
  return (
    <div
      className="viewer-histogram"
      role="img"
      aria-label={t("预览亮度直方图")}
    >
      {histogram.map((value, index) => (
        <span key={index} style={{ height: (100 * value) / highest + "%" }} />
      ))}
    </div>
  );
}
