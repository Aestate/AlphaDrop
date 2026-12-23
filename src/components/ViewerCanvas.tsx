import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent, CSSProperties } from "react";
import { call, errorText } from "../types";
import { t } from "../i18n";

export type PreviewCache = Map<string, Promise<string>>;
export type ViewState = {
  zoom: "fit" | "original" | "pixels" | number;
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
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    requestPreview(cache, token, group)
      .then((preview) => {
        if (live) { setError(null); setUrl(preview); }
      })
      .catch((reason) => {
        if (live) { setUrl(""); setError(reason); }
      });
    return () => {
      live = false;
    };
  }, [cache, group, token]);
  return { url, error };
}

export function heifExtensionRequired(error: unknown) {
  return String(error).includes("HEIF_EXTENSION_REQUIRED");
}

export function HeifExtensionHelp() {
  return (
    <button type="button" title={t("请检查文件是否完整，或在 Microsoft Store 获取 HEIF 图像扩展")}
      onClick={(event) => {
        event.stopPropagation();
        void call("open_heif_store");
      }}>
      {t("下载 HEIF 图像扩展")}
    </button>
  );
}

export function useOriginal(
  token: string,
  group: number,
  enabled: boolean,
  raw: boolean,
) {
  const [windowsRaw, setWindowsRaw] = useState(false);
  // PhotoView is keyed by token + group. Keep one decoded source per mounted
  // pane through fit, wheel and 1:1 changes, including an in-flight request.
  const [retained, setRetained] = useState(false);
  const requested = enabled || retained;
  const [source, setSource] = useState<{ url: string; size: Measurement }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setSource(undefined);
    setError(null);
    setLoading(requested);
    setWindowsRaw(false);
    if (!requested) return;
    setRetained(true);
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
      .then(async (bytes) => {
        if (!live) return;
        if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength)
          throw new Error("原片数据无效");
        objectUrl = URL.createObjectURL(
          new Blob([bytes], { type: "image/jpeg" }),
        );
        // Leave the preview on screen until both pixels and dimensions are ready.
        const decoded = new Image();
        decoded.src = objectUrl;
        await decoded.decode();
        if (live) setSource({
          url: objectUrl,
          size: { width: decoded.naturalWidth, height: decoded.naturalHeight },
        });
      })
      .catch((reason) => {
        if (!live) return;
        setRetained(false);
        setError(reason);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [requested, group, token, raw]);
  return {
    windowsRaw,
    heifError: enabled && heifExtensionRequired(error),
    url: source?.url ?? "",
    size: source?.size,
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
  originalSize?: Measurement;
  onZoom?: (percentage: number | undefined) => void;
  fullResolution: boolean;
  displayStyle?: CSSProperties;
};

export function PhotoCanvas({
  url,
  name,
  angle,
  view,
  setView,
  onImageError,
  originalSize,
  onZoom,
  fullResolution,
  displayStyle,
}: PhotoCanvasProps) {
  const frame = useRef<HTMLDivElement>(null);
  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  const [viewport, setViewport] = useState({ width: 0, height: 0, ratio: 1 });
  const [image, setImage] = useState<Measurement & { url: string }>();
  const drag = useRef<{
    id: number;
    moved: boolean;
    hold: number;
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
    let resolution: MediaQueryList;
    function monitorRatio() {
      resolution?.removeEventListener("change", monitorRatio);
      resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution.addEventListener("change", monitorRatio);
      measure();
    }
    monitorRatio();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    measure();
    const zoom = (event: WheelEvent) => wheel.current(event);
    element.addEventListener("wheel", zoom, { passive: false });
    window.addEventListener("resize", measure);
    return () => {
      resize.disconnect();
      resolution?.removeEventListener("change", monitorRatio);
      element.removeEventListener("wheel", zoom);
      window.removeEventListener("resize", measure);
    };
  }, []);

  const loaded = originalSize ?? (image?.url === url ? image : undefined);
  const rotated = angle % 180 !== 0;
  const width = (rotated ? loaded?.height : loaded?.width) || 1;
  const height = (rotated ? loaded?.width : loaded?.height) || 1;
  const fit = Math.min(viewport.width / width, viewport.height / height) || 1;
  // The last stop is a whole number of physical display pixels per image pixel.
  // Even small images should have room to zoom beyond the 2x click shortcut.
  const pixelScale = Math.max(12, Math.ceil(3 * fit * viewport.ratio)) / viewport.ratio;
  const pixelGrid = !!loaded && fullResolution && view.zoom === "pixels";
  const getScale = (zoom: ViewState["zoom"]) => {
    if (zoom === "pixels") return pixelScale;
    if (zoom === "original") return 1 / viewport.ratio;
    return zoom === "fit" ? fit : zoom * fit;
  };
  const scale = getScale(view.zoom);
  const percentage = loaded ? Math.round(scale * viewport.ratio * 1000) / 10 : undefined;
  useEffect(() => { onZoom?.(percentage); }, [onZoom, percentage]);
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
    if (view.zoom !== "original" && !pixelGrid) return position;
    const half = (imageSize * scale) / 2;
    return (
      Math.round((position - half) * viewport.ratio) / viewport.ratio + half
    );
  };

  const cx = center(viewport.width, width, offset.x);
  const cy = center(viewport.height, height, offset.y);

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
    const zoom = Math.max(minimum, (scale / fit) * multiplier);
    const atLimit = zoom * fit >= pixelScale - 1e-6;
    zoomAt(
      atLimit ? "pixels" : Math.abs(zoom - 1) < 0.001 ? "fit" : zoom,
      event.clientX,
      event.clientY,
    );
  };

  useEffect(() => () => {
    window.clearTimeout(drag.current?.hold);
    drag.current = undefined;
  }, [url]);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!loaded || event.button !== 0 || !event.isPrimary || !(event.target instanceof HTMLImageElement)) return;
    const id = event.pointerId;
    const hold = pannable ? window.setTimeout(() => {
      if (drag.current?.id !== id) return;
      drag.current.moved = true;
      setDragging(true);
    }, 200) : 0;
    drag.current = { id, hold, moved: false, startX: event.clientX, startY: event.clientY, ...offset };
    event.currentTarget.setPointerCapture(id);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (!active.moved && Math.hypot(dx, dy) < 5) return;
    active.moved = true;
    if (!pannable) return;
    setDragging(true);
    setView({ zoom: view.zoom, ...clamp(active.x + dx, active.y + dy, scale) });
  }

  function stopDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    window.clearTimeout(active.hold);
    drag.current = undefined;
    setDragging(false);
    if (event.type !== "pointerup" || active.moved) return;
    if (view.zoom === "fit") zoomAt(2, event.clientX, event.clientY);
    else setView(fitView);
  }

  return (
    <div
      ref={frame}
      className="viewer-canvas"
      data-ready={!!loaded && !!viewport.width}
      data-pannable={pannable}
      data-dragging={dragging}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={stopDrag}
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
          style={{ left: cx, top: cy }}
        >
          <img
            alt={name}
            src={url}
            draggable={false}
            className={view.zoom === "fit" ? "viewer-canvas-fit" : undefined}
            style={{
              ...displayStyle,
              imageRendering: pixelGrid ? "pixelated" : "auto",
              width: (loaded?.width || 1) * scale,
              height: (loaded?.height || 1) * scale,
              transform: "rotate(" + angle + "deg)",
            }}
            onLoad={(event) => {
              const img = event.currentTarget;
              if (originalSize) return;
              setImage({
                width: img.naturalWidth,
                height: img.naturalHeight,
                url,
              });
            }}
            onError={onImageError}
          />
        </div>
      ) : (
        <p className="muted viewer-canvas-status">
          {t(/\.(?:hif|heif|heic)$/i.test(name) ? "无法读取 HEIF 照片" : "无可用预览")}
        </p>
      )}
      {pixelGrid && (
        <PixelGrid left={cx - width * scale / 2} top={cy - height * scale / 2}
          width={width * scale} height={height * scale} step={scale}
          ratio={viewport.ratio} />
      )}
    </div>
  );
}

// A viewport-sized overlay, even for a 61 MP photo. Right-angle rotations swap
// the image bounds, so the pattern origin always follows the visible pixel edges.
function PixelGrid({ left, top, width, height, step, ratio }: {
  left: number; top: number; width: number; height: number; step: number; ratio: number;
}) {
  const line = 1 / ratio;
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const stripe = (direction: string) =>
    `linear-gradient(to ${direction}, #fff5 ${line}px, #0002 ${line}px, #0002 ${2 * line}px, transparent ${2 * line}px)`;
  return <div className="viewer-pixel-grid" aria-hidden="true" style={{
    left: x, top: y, right: 0, bottom: 0,
    maxWidth: width + left - x, maxHeight: height + top - y,
    backgroundImage: `${stripe("right")}, ${stripe("bottom")}`,
    backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `${(left - x) % step}px ${(top - y) % step}px`,
  }} />;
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
