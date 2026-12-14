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
  PhotoCanvas,
  PreviewHistogram,
  requestPreview,
  useOriginal,
  usePreview,
} from "./ViewerCanvas";
import type { PreviewCache, ViewState } from "./ViewerCanvas";
import { usePhotoEdits } from "./ViewerEdits";
import type { Details, PhotoUpdate } from "./ViewerEdits";
import { PhotoMenu, type MenuTarget } from "./PhotoMenu";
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

export function ViewerWindow() {
  const language = locale();
  const [selection, setSelection] = useState<Selection>();
  const [info, setInfo] = useState(true);
  const [histogram, setHistogram] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const current = useRef<Selection>();
  const actions = useRef<PhotoActions>(null);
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
      if (actions.current && !(await actions.current.flush())) return;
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
    document.documentElement.dataset.theme = "dark";
    void getCurrentWindow()
      .setTheme("dark")
      .catch((e) => setError(e));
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
    const next = photos[index + delta];
    if (!next) return;
    transition(() => {
      select({
        ...selection!,
        index: index + delta,
        compare: next.id === compare ? photo.id : compare,
      });
    });
  }

  function toggleCompare() {
    const neighbor = photos[index + 1] ?? photos[index - 1];
    if (neighbor)
      select({ ...selection!, compare: second ? null : neighbor.id });
  }

  function comparisonIndex(delta: number) {
    const target = secondIndex + delta;
    return target === index ? target + delta : target;
  }

  function moveComparison(delta: number) {
    const target = comparisonIndex(delta);
    if (photos[target]) select({ ...selection!, compare: photos[target].id });
  }

  return (
    <PhotoView
      ref={actions}
      key={token + ":" + photo.id}
      token={token}
      photo={photo}
      next={photos[index + 1]}
      previous={photos[index - 1]}
      index={index}
      count={photos.length}
      cache={cache.current}
      error={error ? errorText(error) : ""}
      move={move}
      close={close}
      info={info}
      toggleInfo={() => setInfo((open) => !open)}
      histogram={histogram}
      toggleHistogram={() => setHistogram((open) => !open)}
      comparison={
        second && (
          <Comparison
            key={token + ":" + second.id}
            token={token}
            photo={second}
            cache={cache.current}
            move={moveComparison}
            hasPrevious={comparisonIndex(-1) >= 0}
            hasNext={comparisonIndex(1) < photos.length}
          />
        )
      }
      comparing={!!second}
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
  const [view, setView] = useState<ViewState>(fitView);
  const [originalMode, setOriginalMode] = useState(false);
  const [imageError, setImageError] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);
  const imeEnter = useRef(false);
  const url = usePreview(cache, token, group);
  const raw = (details?.name ?? photo.name).toLowerCase().endsWith(".arw");
  const original = useOriginal(token, group, originalMode, raw);
  const [originalSize, setOriginalSize] = useState("");
  const originalKind = raw
    ? original.windowsRaw
      ? "Windows RAW"
      : t("ARW 内嵌预览")
    : t("JPEG 原始尺寸");
  const activeUrl =
    !imageError && original.url ? original.url : previewFailed ? "" : url;
  const angle = library ? (edits?.rotation ?? 0) : temporaryAngle;
  const zoomed = view.zoom !== "fit" || originalMode;
  const displayError =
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
    if (url === null) return;
    const timer = window.setTimeout(() => {
      for (const neighbor of [next, previous]) {
        if (neighbor)
          void requestPreview(cache, token, neighbor.id).catch(() => {});
      }
    }, 135);
    return () => window.clearTimeout(timer);
  }, [cache, next, previous, token, url]);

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
    if (originalMode) {
      resetZoom();
      return;
    }
    setImageError("");
    setOriginalSize("");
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
      if (document.querySelector(".photo-menu, [data-photo-removal]")) return;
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
      } else if (!event.repeat && key === "i") {
        event.preventDefault();
        showInfo();
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  return (
    <div className="viewer-window">
      <header className="viewer-toolbar">
        <span className="muted viewer-source">
          {t(library ? "图库" : "来源卡")}
        </span>
        <h1 title={photo.name}>{photo.name}</h1>
        <span className="muted viewer-position">
          {index + 1} / {count}
        </span>
        {library && (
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
          <button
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
          </button>
          <button
            className="icon-btn"
            disabled={!activeUrl && !originalMode}
            title={t(zoomed ? "适应窗口" : "放大")}
            aria-label={t(zoomed ? "适应窗口" : "放大")}
            onClick={zoom}
          >
            {zoomed ? <ZoomOut size={17} /> : <ZoomIn size={17} />}
          </button>
          <button
            className={`icon-btn viewer-original ${originalMode ? "active" : ""}`}
            title={t(
              raw
                ? "100% 查看 · 优先使用 Windows RAW"
                : "100% 查看 · JPEG 原始尺寸",
            )}
            aria-label={t("100% 原片")}
            aria-pressed={originalMode && !original.error && !imageError}
            disabled={!details}
            onClick={toggleOriginal}
          >
            100%
          </button>
        </div>
        <div className="viewer-tool-group">
          <button
            className={`icon-btn ${comparing ? "active" : ""}`}
            title={t("并排比较")}
            aria-label={t("并排比较")}
            aria-pressed={comparing}
            disabled={count < 2}
            onClick={toggleCompare}
          >
            <Columns2 size={17} />
          </button>
          <button
            className={`icon-btn ${histogram ? "active" : ""}`}
            title={t("亮度直方图")}
            aria-label={t("亮度直方图")}
            aria-pressed={histogram}
            onClick={toggleHistogram}
          >
            <BarChart3 size={17} />
          </button>
          <button
            className={`icon-btn ${info ? "active" : ""}`}
            title={t("照片信息（I）")}
            aria-label={t("照片信息")}
            aria-pressed={info}
            onClick={showInfo}
          >
            <Info size={17} />
          </button>
        </div>
      </header>
      <div className="viewer-body">
        <main
          className="viewer-stage"
          aria-label={t("当前照片")}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenuError(undefined);
            if (details)
              setMenu({
                x: e.clientX,
                y: e.clientY,
                token,
                group,
                readonly: details.readonly,
              });
          }}
        >
          {menu && (
            <PhotoMenu
              target={menu}
              onClose={() => setMenu(undefined)}
              onError={setMenuError}
              onLock={editor.toggleLock}
              beforeRemove={editor.flush}
              onRemoved={close}
            />
          )}
          <PhotoCanvas
            onSize={(width, height) => {
              if (original.url) setOriginalSize(width + " × " + height);
            }}
            url={activeUrl}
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
              setView(nextView);
            }}
            onImageError={() => {
              if (original.url && !imageError)
                setImageError("原片 JPEG 无法解码");
              else setPreviewFailed(true);
            }}
          />
          <Navigation hasPrevious={!!previous} hasNext={!!next} move={move} />
          {originalMode && !original.error && !imageError && (
            <span className="viewer-stage-label" role="status">
              {original.loading || !original.url ? (
                <>
                  <LoaderCircle className="spin" size={13} /> {t("读取原片")}
                </>
              ) : (
                <>
                  {originalKind}
                  {originalSize && " · " + originalSize}
                  {view.zoom === "original" ? " · 100%" : ""}
                </>
              )}
            </span>
          )}
          {displayError && (
            <div role="alert" className="viewer-alert">
              <span>{displayError}</span>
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
              <div>{t("预览亮度")}</div>
              <PreviewHistogram url={previewFailed ? "" : url} />
            </section>
          )}
        </main>
        {comparison}
        {info && (
          <aside className="viewer-info" aria-label={t("照片信息")}>
            {details && edits && (
              <>
                <div className="break-all font-medium">{details.name}</div>
                <div className="muted mt-1.5">
                  {size(details.size)}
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

function Comparison({
  token,
  photo,
  cache,
  move,
  hasPrevious,
  hasNext,
}: { token: string; photo: Photo; cache: PreviewCache } & NavigationProps) {
  const url = usePreview(cache, token, photo.id);
  const [angle, setAngle] = useState(0);
  const [view, setView] = useState<ViewState>(fitView);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    call<Details>("photo_details", { token, group: photo.id })
      .then((result) => {
        if (live) setAngle(result.rotation);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [photo.id, token]);
  return (
    <section
      className="viewer-stage viewer-comparison"
      aria-label={t("比较照片")}
    >
      <PhotoCanvas
        url={failed ? "" : url}
        name={photo.name}
        angle={angle}
        view={view}
        setView={setView}
        onImageError={() => setFailed(true)}
      />
      <Navigation
        hasPrevious={hasPrevious}
        hasNext={hasNext}
        move={move}
        comparison
      />
      <span className="viewer-stage-label" title={photo.name}>
        {photo.name}
      </span>
    </section>
  );
}
