import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Heart,
  Info,
  LoaderCircle,
  Lock,
  LockOpen,
  RotateCcw,
  RotateCw,
  Star,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { call, errorText, size } from "../types";
import { locale, t } from "../i18n";
import {
  fitView,
  heifExtensionRequired,
  HeifExtensionHelp,
  PhotoCanvas,
  PreviewHistogram,
  requestPreview,
  useOriginal,
  usePreview,
} from "./ViewerCanvas";
import type { PreviewCache, ViewState } from "./ViewerCanvas";
import { usePhotoEdits } from "./ViewerEdits";
import { HdrDisplayControls, useHdrDisplay } from "./HdrDisplay";
import type { PhotoUpdate } from "./ViewerEdits";
import { PhotoMenu, type MenuTarget } from "./PhotoMenu";
import { slidePhoto } from "./slidePhoto";
import "./Viewer.css";

type Photo = { id: number; name: string };
type Selection = {
  token: string;
  photos: Photo[];
  index: number;
  compare?: number | null;
};
type PhotoActions = { flush: () => Promise<boolean> };

function exifValue(field: string, value: string) {
  if (field === "方向") return t(value);
  if (field === "快门" && value.endsWith(" 秒")) {
    return t("{n} 秒", { n: value.slice(0, -2) });
  }
  return value;
}

export function Viewer({
  token,
  photos,
  index,
  compare,
  onClose,
}: Selection & { onClose: () => void }) {
  const [error, setError] = useState<unknown>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    call("open_viewer", { selection: { token, photos, index, compare } })
      .then(onClose)
      .catch(setError);
  }, []);
  return error ? (
    <button
      className="absolute bottom-16 right-4 rounded bg-[var(--card)] p-3"
      onClick={onClose}
    >
      {errorText(error)} · {t("关闭")}
    </button>
  ) : null;
}

function useViewerPanel(key: string, initial: boolean) {
  const [visible, setVisible] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === "true" || saved === "false") return saved === "true";
    } catch {
      // The viewer also works when WebView storage is disabled.
    }
    return initial;
  });
  const toggle = () => {
    setVisible(!visible);
    try {
      localStorage.setItem(key, String(!visible));
    } catch {
      // Keep the change for this window.
    }
  };
  return [visible, toggle] as const;
}

export function ViewerWindow() {
  const language = locale();
  const [selection, setSelection] = useState<Selection>();
  const [info, toggleInfo] = useViewerPanel("alphadrop.viewer.info", true);
  const [histogram, toggleHistogram] = useViewerPanel("alphadrop.viewer.histogram", false);
  const [error, setError] = useState<unknown>(null);
  const current = useRef<Selection>();
  const actions = useRef<PhotoActions>(null);
  const comparisonActions = useRef<PhotoActions>(null);
  const [activeSide, setActiveSide] = useState<"left" | "right">("left");
  const [compareView, setCompareView] = useState<ViewState>(fitView);
  const [compareOriginalMode, setCompareOriginalMode] = useState(false);
  async function flushBoth() {
    const saved = await Promise.all([actions.current?.flush(), comparisonActions.current?.flush()]);
    return saved.every((result) => result !== false);
  }
  const cache = useRef<PreviewCache>(new Map());
  const transitioning = useRef<Promise<void>>();
  const closing = useRef(false);

  const select = useCallback((next: Selection) => {
    current.current = next;
    setSelection(next);
  }, []);

  const transition = useCallback((action: () => void | Promise<void>) => {
    if (transitioning.current) return;
    setError(null);
    const job = (async () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement) focused.blur();
      await Promise.resolve();
      if (!(await flushBoth())) return;
      await action();
    })()
      .catch(setError)
      .finally(() => {
        transitioning.current = undefined;
      });
    transitioning.current = job;
  }, []);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    void (async () => {
      try {
        await transitioning.current?.catch(() => {});
        transition(() => getCurrentWindow().destroy());
        await transitioning.current?.catch(() => {});
      } finally {
        closing.current = false;
      }
    })();
  }, [transition]);

  useEffect(() => {
    document.title = t("AlphaDrop · 照片查看器");
  }, [language]);

  useEffect(() => {
    let live = true;
    let revision = 0;
    async function refresh() {
      const version = ++revision;
      try {
        const next = await call<Selection>("viewer_selection");
        if (!live || version !== revision) return;
        if (!current.current) {
          select(next);
          return;
        }
        await transitioning.current?.catch(() => {});
        if (live && version === revision) transition(() => select(next));
      } catch (reason) {
        if (live && version === revision) setError(reason);
      }
    }
    const events = listen("viewer-changed", refresh);
    const nativeClose = getCurrentWindow().onCloseRequested((event) => {
      if (!live) return;
      event.preventDefault();
      close();
    });
    void Promise.all([events, nativeClose])
      .then(refresh)
      .catch((reason) => {
        if (live) setError(reason);
      });
    return () => {
      live = false;
      void events.then((stop) => stop()).catch(() => {});
      void nativeClose.then((stop) => stop()).catch(() => {});
    };
  }, [close, select, transition]);

  if (!selection)
    return <div className="p-5">{error ? errorText(error) : ""}</div>;
  const { token, photos, index, compare } = selection;
  const photo = photos[index];
  if (!photo) return <div className="p-5">{t("未选择照片")}</div>;
  const secondIndex = photos.findIndex(
    ({ id }) => id === compare && id !== photo.id,
  );
  const second = photos[secondIndex];

  function move(delta: number) {
    const target = index + delta === secondIndex ? index + 2 * delta : index + delta;
    const next = photos[target];
    if (!next) return;
    transition(() => slidePhoto(delta, false, () => select({ ...selection!, index: target })));
  }

  function toggleCompare() {
    const neighbor = photos[index + 1] ?? photos[index - 1];
    if (neighbor || second)
      transition(() => {
        setActiveSide("left");
        setCompareView(fitView);
        setCompareOriginalMode(false);
        select({ ...selection!, compare: second ? null : neighbor!.id });
      });
  }

  function comparisonIndex(delta: number) {
    const target = secondIndex + delta;
    return target === index ? target + delta : target;
  }

  function moveComparison(delta: number) {
    const target = comparisonIndex(delta);
    if (photos[target]) transition(() =>
      slidePhoto(delta, true, () => select({ ...selection!, compare: photos[target].id })));
  }

  return (
    <PhotoView
      ref={actions}
      key={token + ":" + photo.id}
      token={token}
      photo={photo}
      next={photos[index + 1 === secondIndex ? index + 2 : index + 1]}
      previous={photos[index - 1 === secondIndex ? index - 2 : index - 1]}
      index={index}
      count={photos.length}
      cache={cache.current}
      error={error ? errorText(error) : ""}
      move={move}
      close={close}
      info={info}
      toggleInfo={toggleInfo}
      histogram={histogram}
      toggleHistogram={toggleHistogram}
      comparison={
        second && (
          <PhotoView
            ref={comparisonActions}
            paneOnly
            comparing
            active={activeSide === "right"}
            activate={() => setActiveSide("right")}
            sharedView={compareView}
            setSharedView={setCompareView}
            sharedOriginalMode={compareOriginalMode}
            setSharedOriginalMode={setCompareOriginalMode}
            beforeRemove={flushBoth}
            key={token + ":" + second.id}
            token={token}
            photo={second}
            cache={cache.current}
            move={moveComparison}
            previous={photos[comparisonIndex(-1)]}
            next={photos[comparisonIndex(1)]}
            index={secondIndex}
            count={photos.length}
            close={close}
            error=""
            info={false}
            toggleInfo={() => {}}
            histogram={histogram}
            toggleHistogram={toggleHistogram}
            comparison={null}
            toggleCompare={toggleCompare}
          />
        )
      }
      comparing={!!second}
      active={!second || activeSide === "left"}
      activate={() => setActiveSide("left")}
      sharedView={second ? compareView : undefined}
      setSharedView={setCompareView}
      sharedOriginalMode={second ? compareOriginalMode : undefined}
      setSharedOriginalMode={setCompareOriginalMode}
      beforeRemove={flushBoth}
      toggleCompare={toggleCompare}
    />
  );
}

type PhotoViewProps = {
  token: string;
  photo: Photo;
  next?: Photo;
  previous?: Photo;
  index: number;
  count: number;
  cache: PreviewCache;
  error: string;
  move: (delta: number) => void;
  close: () => void;
  info: boolean;
  toggleInfo: () => void;
  histogram: boolean;
  toggleHistogram: () => void;
  comparison: React.ReactNode;
  comparing: boolean;
  toggleCompare: () => void;
  paneOnly?: boolean;
  active: boolean;
  activate: () => void;
  sharedView?: ViewState;
  setSharedView: (view: ViewState) => void;
  sharedOriginalMode?: boolean;
  setSharedOriginalMode: (enabled: boolean) => void;
  beforeRemove: () => Promise<boolean>;
};

const PhotoView = forwardRef<PhotoActions, PhotoViewProps>(function PhotoView(
  {
    token,
    photo,
    next,
    previous,
    index,
    count,
    cache,
    error,
    move,
    close,
    info,
    toggleInfo,
    histogram,
    toggleHistogram,
    comparison,
    comparing,
    toggleCompare,
    paneOnly = false,
    active,
    activate,
    sharedView,
    setSharedView,
    sharedOriginalMode,
    setSharedOriginalMode,
    beforeRemove,
  },
  ref,
) {
  const group = photo.id;
  const library = token.startsWith("library-");
  const editor = usePhotoEdits(token, group);
  const { details, pending, tag } = editor;
  const edits = details && { ...details, ...pending };
  const [menu, setMenu] = useState<MenuTarget>();
  const [menuError, setMenuError] = useState<unknown>();
  const [temporaryAngle, setTemporaryAngle] = useState(0);
  const [localView, setLocalView] = useState<ViewState>(fitView);
  const [localOriginalMode, setLocalOriginalMode] = useState(false);
  const view = sharedView ?? localView;
  const setView = sharedView ? setSharedView : setLocalView;
  const originalMode = sharedOriginalMode ?? localOriginalMode;
  const setOriginalMode = sharedOriginalMode !== undefined ? setSharedOriginalMode : setLocalOriginalMode;
  const [imageError, setImageError] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);
  useEffect(() => {
    if (comparing) setImageError("");
  }, [comparing, originalMode]);
  const imeEnter = useRef(false);
  const { url, error: previewError } = usePreview(cache, token, group);
  const [percentage, setPercentage] = useState<number>();
  const raw = (details?.name ?? photo.name).toLowerCase().endsWith(".arw");
  const hdr = !!details?.hdr;
  const heif = /\.(hif|heif|heic)$/i.test(details?.name ?? photo.name);
  const original = useOriginal(token, group, originalMode || hdr, raw);
  const originalSize = original.size && !imageError
    ? original.size.width + " × " + original.size.height : "";
  const hdrDisplay = useHdrDisplay(hdr, !!original.url && !!originalSize && !imageError, !!original.error || !!imageError);
  const originalKind = raw
    ? original.windowsRaw
      ? "Windows RAW"
      : t("ARW 内嵌预览")
    : t(heif ? "HEIF 原始尺寸" : "JPEG 原始尺寸");
  const activeUrl =
    !imageError && original.url ? original.url : previewFailed ? "" : url;
  const angle = library ? (edits?.rotation ?? 0) : temporaryAngle;
  const zoomed = view.zoom !== "fit" || originalMode;
  const heifError = original.heifError || heifExtensionRequired(previewError);
  const displayError =
    (heifError ? t("请检查文件是否完整，或在 Microsoft Store 获取 HEIF 图像扩展") : "") ||
    editor.error ||
    original.error ||
    t(imageError) ||
    (menuError ? errorText(menuError) : error);
  const dirty =
    !!details &&
    (tag.trim() !== details.tag || Object.keys(pending).length > 0);

  useImperativeHandle(ref, () => ({ flush: editor.flush }));

  const applyBatch = useRef(editor.applyBatch);
  applyBatch.current = editor.applyBatch;
  useEffect(() => {
    let live = true;
    const subscription = listen<PhotoUpdate[]>(
      "batch-updated",
      ({ payload }) => {
        if (!live) return;
        const update = payload.find(
          (photo) => photo.token === token && photo.group === group,
        );
        if (update) applyBatch.current(update);
      },
    );
    return () => {
      live = false;
      void subscription.then((stop) => stop()).catch(() => {});
    };
  }, [group, token]);

  useEffect(() => {
    if (!active) return;
    // usePreview has issued the foreground request. Warm one neighbour at
    // a time, dropping the remaining work on navigation or a pane switch.
    let live = true;
    async function warm() {
      for (const neighbor of [next, previous]) {
        if (!live) break;
        if (neighbor) await requestPreview(cache, token, neighbor.id).catch(() => {});
      }
    }
    void warm();
    return () => { live = false; };
  }, [active, cache, next, previous, token]);

  function changeRating(rating: number) {
    editor.change({ rating });
  }

  function toggleFlag(flag: "favorite" | "reject") {
    editor.change({ flag: edits?.flag === flag ? "none" : flag });
  }

  function rotate(delta: number) {
    const rotation = (angle + delta + 360) % 360;
    if (library) editor.change({ rotation });
    else setTemporaryAngle(rotation);
    setView({ ...view, x: 0, y: 0 });
  }

  function resetZoom() {
    setOriginalMode(false);
    setImageError("");
    setView(fitView);
  }

  function zoom() {
    if (zoomed) resetZoom();
    else setView({ zoom: 2, x: 0, y: 0 });
  }

  function toggleOriginal() {
    if (originalMode && view.zoom === "original") {
      resetZoom();
      return;
    }
    setImageError("");
    setOriginalMode(true);
    setView({ ...fitView, zoom: "original" });
  }

  function showInfo() {
    if (!info) toggleInfo();
    else
      void editor.flush().then((saved) => {
        if (saved) toggleInfo();
      });
  }

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (!active || document.querySelector(".photo-menu, [data-photo-removal]")) return;
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        editor.composing.current ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.defaultPrevented
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "arrowleft" || key === "arrowright") {
        event.preventDefault();
        move(key === "arrowleft" ? -1 : 1);
      } else if (!event.repeat && library && /^[0-5]$/.test(key)) {
        event.preventDefault();
        changeRating(Number(key));
      } else if (!event.repeat && library && (key === "f" || key === "x")) {
        event.preventDefault();
        toggleFlag(key === "f" ? "favorite" : "reject");
      } else if (!event.repeat && key === "i" && !comparing) {
        event.preventDefault();
        showInfo();
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  const stage = (
        <main
          className={`viewer-stage${paneOnly ? " viewer-comparison" : ""}${comparing ? " viewer-compare-stage" : ""}${comparing && active ? " viewer-compare-active" : ""}`}
          aria-label={t(paneOnly ? "比较照片" : "当前照片")}
          tabIndex={comparing ? 0 : undefined}
          onPointerDownCapture={comparing ? activate : undefined}
          onFocusCapture={comparing ? activate : undefined}
          onWheelCapture={comparing ? activate : undefined}
          onContextMenu={(e) => {
            e.preventDefault();
            if (comparing) activate();
            setMenuError(undefined);
            if (details)
              setMenu({ x: e.clientX, y: e.clientY, token, group, readonly: details.readonly });
          }}
        >
          {menu && (
            <PhotoMenu
              target={menu}
              onClose={() => setMenu(undefined)}
              onError={setMenuError}
              onLock={editor.toggleLock}
              beforeRemove={beforeRemove}
              onRemoved={close}
            />
          )}
          <PhotoCanvas
            onZoom={setPercentage}
            originalSize={imageError ? undefined : original.size}
            url={activeUrl}
            fullResolution={!!original.url && !imageError}
            displayStyle={hdrDisplay.style}
            name={photo.name}
            angle={angle}
            view={
              original.url && !imageError
                ? view
                : view.zoom === "original"
                  ? fitView
                  : view
            }
            setView={(nextView) => {
              if (nextView.zoom === "fit") setOriginalMode(false);
              else if (nextView.zoom === "pixels" ||
                  (typeof nextView.zoom === "number" && nextView.zoom >= 3)) {
                setOriginalMode(true);
              }
              setView(nextView);
            }}
            onImageError={() => {
              if (original.url && !imageError)
                setImageError("原片 JPEG 无法解码");
              else setPreviewFailed(true);
            }}
          />
          {hdr && <div className="viewer-hdr-display"><HdrDisplayControls display={hdrDisplay} /></div>}
          <Navigation hasPrevious={!!previous} hasNext={!!next} move={move} comparison={paneOnly} />
          <span className="viewer-stage-label" title={photo.name}>
            {photo.name}{percentage !== undefined && " · " + percentage + "%"}
            {raw && originalSize && !original.windowsRaw && " · " + originalKind}
          </span>
          {comparing && (
            <ComparePhotoTools library={library} editor={editor} rotate={rotate} activeUrl={activeUrl} />
          )}
          {displayError && (
            <div role="alert" className="viewer-alert">
              <span>{displayError}</span>
              {heifError && <HeifExtensionHelp />}
              {editor.error && dirty && (
                <button
                  className="button subtle"
                  onClick={() => void editor.flush()}
                >
                  {t("重试保存")}
                </button>
              )}
            </div>
          )}
          {histogram && (
            <section
              className="viewer-histogram-panel"
              aria-label={t("亮度直方图")}
            >
              <div>{t(hdr ? "基础预览亮度" : "预览亮度")}</div>
              <PreviewHistogram url={previewFailed ? "" : url} />
            </section>
          )}
        </main>
  );
  if (paneOnly) return stage;

  return (
    <div className="viewer-window">
      <header className="viewer-toolbar">
        <span className="muted viewer-source">
          {t(library ? "图库" : "来源卡")}
        </span>
        <h1 title={comparing ? undefined : photo.name}>{comparing ? t("并排比较") : photo.name}</h1>
        <span className="muted viewer-position">
          {!comparing && `${index + 1} / ${count}`}
        </span>
        {library && !comparing && (
          <div className="viewer-tool-group" aria-label={t("挑片标记")}>
            <button
              className={`icon-btn ${edits?.flag === "favorite" ? "active viewer-favorite" : ""}`}
              aria-label={t("收藏")}
              title={t("收藏（F）")}
              aria-pressed={edits?.flag === "favorite"}
              disabled={!details || editor.locking}
              onClick={() => toggleFlag("favorite")}
            >
              <Heart
                size={17}
                fill={edits?.flag === "favorite" ? "currentColor" : "none"}
              />
            </button>
            <button
              className={`icon-btn ${edits?.flag === "reject" ? "active viewer-reject" : ""}`}
              aria-label={t("标记废片")}
              title={t("标记废片（X）")}
              aria-pressed={edits?.flag === "reject"}
              disabled={!details || editor.locking}
              onClick={() => toggleFlag("reject")}
            >
              <X size={18} />
            </button>
          </div>
        )}
        <div className="viewer-tool-group">
          {!comparing && <><button
            className="icon-btn"
            disabled={!activeUrl || !details || editor.locking}
            title={t(library ? "向左旋转" : "临时向左旋转")}
            aria-label={t("向左旋转")}
            onClick={() => rotate(-90)}
          >
            <RotateCcw size={17} />
          </button>
          <button
            className="icon-btn"
            disabled={!activeUrl || !details || editor.locking}
            title={t(library ? "向右旋转" : "临时向右旋转")}
            aria-label={t("向右旋转")}
            onClick={() => rotate(90)}
          >
            <RotateCw size={17} />
          </button></>}
          <button
            className="icon-btn"
            disabled={!comparing && !activeUrl && !originalMode}
            title={t(zoomed ? "适应窗口" : "放大")}
            aria-label={t(zoomed ? "适应窗口" : "放大")}
            onClick={zoom}
          >
            {zoomed ? <ZoomOut size={17} /> : <ZoomIn size={17} />}
          </button>
          <button
            className={`icon-btn viewer-original ${originalMode ? "active" : ""}`}
            title={t(
              comparing ? "100% 原片" : raw
                ? "100% 查看 · 优先使用 Windows RAW"
                : heif ? "100% 查看 · HEIF 原始尺寸" : "100% 查看 · JPEG 原始尺寸",
            )}
            aria-label={t("100% 原片")}
            aria-pressed={originalMode && view.zoom === "original" && (comparing || (!original.error && !imageError))}
            disabled={!comparing && !details}
            onClick={toggleOriginal}
          >
            {original.loading ? <LoaderCircle className="spin" size={14} aria-label={t("读取原片")} /> : "1:1"}
          </button>
        </div>
        <div className="viewer-tool-group">
          <button
            className={`icon-btn ${histogram ? "active" : ""}`}
            title={t("亮度直方图")}
            aria-label={t("亮度直方图")}
            aria-pressed={histogram}
            onClick={toggleHistogram}
          >
            <BarChart3 size={17} />
          </button>
          {!comparing && <button
            className={`icon-btn ${info ? "active" : ""}`}
            title={t("照片信息（I）")}
            aria-label={t("照片信息")}
            aria-pressed={info}
            onClick={showInfo}
          >
            <Info size={17} />
          </button>}
        </div>
        <div className="viewer-tool-group viewer-compare-action">
          <button
            className={`icon-btn ${comparing ? "active" : ""}`}
            title={t(comparing ? "退出并排比较" : "并排比较")}
            aria-label={t(comparing ? "退出并排比较" : "并排比较")}
            aria-pressed={comparing}
            disabled={count < 2}
            onClick={toggleCompare}
          >
            <Columns2 size={17} />
            <span className="viewer-compare-text">{t(comparing ? "退出并排比较" : "并排比较")}</span>
          </button>
        </div>
      </header>
      <div className={`viewer-body${comparing ? " viewer-compare-body" : ""}`}>
        {stage}
        {comparison}
        {info && !comparing && (
          <aside className="viewer-info" aria-label={t("照片信息")}>
            {details && edits && (
              <>
                <div className="break-all font-medium">{details.name}</div>
                <div className="muted mt-1.5">
                  {size(details.size)}
                  {originalSize && <span className="viewer-source-size"> · {originalKind} · {originalSize}</span>}
                  {!library && details.readonly && ` · ${t("已保护")}`}
                </div>
                {library ? (
                  <>
                    <div className="viewer-stars" aria-label={t("星级")}>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          disabled={editor.locking}
                          aria-label={t(n === 1 ? "1 星" : "{n} 星", { n })}
                          aria-pressed={edits.rating === n}
                          title={t(
                            n === 1 ? "1 星（再点取消）" : "{n} 星（再点取消）",
                            { n },
                          )}
                          className="rounded p-1.5 hover:bg-white/10"
                          onClick={() =>
                            changeRating(edits.rating === n ? 0 : n)
                          }
                        >
                          <Star
                            size={18}
                            fill={n <= edits.rating ? "currentColor" : "none"}
                            className={
                              n <= edits.rating
                                ? "text-amber-400"
                                : "text-zinc-500"
                            }
                          />
                        </button>
                      ))}
                    </div>
                    <form
                      className="viewer-tag"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!imeEnter.current && !editor.composing.current)
                          void editor.saveTag();
                      }}
                    >
                      <input
                        aria-label={t("标签")}
                        placeholder={t("添加标签")}
                        maxLength={64}
                        className="min-w-0 flex-1 bg-transparent px-2 py-1.5"
                        value={tag}
                        onChange={(event) =>
                          editor.updateTag(event.currentTarget.value)
                        }
                        onBlur={editor.leaveTag}
                        onCompositionStart={editor.beginComposition}
                        onCompositionEnd={(event) =>
                          editor.endComposition(event.currentTarget.value)
                        }
                        onKeyDown={(event) => {
                          if (
                            event.key === "Enter" &&
                            (event.nativeEvent.isComposing ||
                              event.keyCode === 229 ||
                              editor.composing.current)
                          ) {
                            imeEnter.current = true;
                            window.setTimeout(() => {
                              imeEnter.current = false;
                            }, 0);
                          }
                        }}
                      />
                      <button
                        type="submit"
                        aria-label={t("保存标签")}
                        title={t("保存标签")}
                        className="icon-btn"
                        disabled={details.tag === tag.trim()}
                      >
                        <Check size={16} />
                      </button>
                    </form>
                    <div className="viewer-save-status muted" role="status">
                      {editor.saving
                        ? t("正在保存…")
                        : dirty
                          ? t("待保存")
                          : ""}
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span
                        className="inline-flex items-center gap-1 text-xs"
                        data-lock-state={
                          details.readonly ? "readonly" : "writable"
                        }
                      >
                        {details.readonly ? (
                          <Lock size={12} />
                        ) : (
                          <LockOpen size={12} />
                        )}
                        {t(details.readonly ? "已保护" : "未保护")}
                      </span>
                      <button
                        className="button subtle shrink-0"
                        aria-label={t(details.readonly ? "取消保护" : "保护")}
                        disabled={editor.locking}
                        onClick={editor.toggleLock}
                      >
                        {t(details.readonly ? "取消保护" : "保护")}
                      </button>
                    </div>
                  </>
                ) : null}
                <h2 className="viewer-exif">EXIF</h2>
                {details.exif.length ? (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-3 text-[11px]">
                    {details.exif.map(([field, value]) => (
                      <div key={field} className="contents">
                        <dt className="muted">{t(field)}</dt>
                        <dd className="break-words text-right">
                          {exifValue(field, value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="muted">{t("无拍摄参数")}</p>
                )}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
});

type NavigationProps = {
  hasPrevious: boolean;
  hasNext: boolean;
  move: (delta: number) => void;
  comparison?: boolean;
};

function Navigation({
  hasPrevious,
  hasNext,
  move,
  comparison,
}: NavigationProps) {
  return (
    <>
      <button
        className="viewer-arrow viewer-previous"
        aria-label={t(comparison ? "比较图上一张" : "上一张")}
        disabled={!hasPrevious}
        onClick={() => move(-1)}
      >
        <ChevronLeft size={20} />
      </button>
      <button
        className="viewer-arrow viewer-next"
        aria-label={t(comparison ? "比较图下一张" : "下一张")}
        disabled={!hasNext}
        onClick={() => move(1)}
      >
        <ChevronRight size={20} />
      </button>
    </>
  );
}

function ComparePhotoTools({ library, editor, rotate, activeUrl }: {
  library: boolean;
  editor: ReturnType<typeof usePhotoEdits>;
  rotate: (delta: number) => void;
  activeUrl: string | null;
}) {
  const { details, pending } = editor;
  const edits = details && { ...details, ...pending };
  const disabled = !details || editor.locking;
  return (
    <div className="viewer-compare-footer">
      {library && <>
        <div className="viewer-compare-stars" aria-label={t("星级")}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} className="icon-btn" disabled={disabled}
              aria-label={t(n === 1 ? "1 星" : "{n} 星", { n })}
              title={t(n === 1 ? "1 星（再点取消）" : "{n} 星（再点取消）", { n })}
              aria-pressed={edits?.rating === n}
              onClick={() => editor.change({ rating: edits?.rating === n ? 0 : n })}>
              <Star size={15} className={n <= (edits?.rating ?? 0) ? "text-amber-400" : "text-zinc-500"} fill={n <= (edits?.rating ?? 0) ? "currentColor" : "none"} />
            </button>
          ))}
        </div>
        <div className="viewer-tool-group">
          <button className={`icon-btn ${edits?.flag === "favorite" ? "active viewer-favorite" : ""}`}
            title={t("收藏（F）")} aria-label={t("收藏")} aria-pressed={edits?.flag === "favorite"} disabled={disabled}
            onClick={() => editor.change({ flag: edits?.flag === "favorite" ? "none" : "favorite" })}>
            <Heart size={16} fill={edits?.flag === "favorite" ? "currentColor" : "none"} />
          </button>
          <button className={`icon-btn ${edits?.flag === "reject" ? "active viewer-reject" : ""}`}
            title={t("标记废片（X）")} aria-label={t("标记废片")} aria-pressed={edits?.flag === "reject"} disabled={disabled}
            onClick={() => editor.change({ flag: edits?.flag === "reject" ? "none" : "reject" })}><X size={17} /></button>
        </div>
      </>}
      <div className="viewer-tool-group">
        <button className="icon-btn" disabled={disabled || !activeUrl} title={t(library ? "向左旋转" : "临时向左旋转")}
          aria-label={t("向左旋转")} onClick={() => rotate(-90)}><RotateCcw size={15} /></button>
        <button className="icon-btn" disabled={disabled || !activeUrl} title={t(library ? "向右旋转" : "临时向右旋转")}
          aria-label={t("向右旋转")} onClick={() => rotate(90)}><RotateCw size={15} /></button>
        <button className="icon-btn" disabled={disabled} aria-pressed={!!details?.readonly}
          title={t(details?.readonly ? "取消保护" : "保护")} aria-label={t(details?.readonly ? "取消保护" : "保护")}
          onClick={editor.toggleLock}>{details?.readonly ? <Lock size={14} /> : <LockOpen size={14} />}</button>
      </div>
    </div>
  );
}
