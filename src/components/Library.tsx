import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  AlertTriangle,
  Check,
  Film,
  Folder,
  FolderOpen,
  Heart,
  History,
  Clock3,
  Image as ImageIcon,
  LoaderCircle,
  Lock,
  LockOpen,
  X,
} from "lucide-react";
import type { Workspace } from "../useWorkspace";
import { call, errorText, size } from "../types";
import { locale, t } from "../i18n";
import {
  emptyFilters,
  LibraryBatch,
  LibraryControls,
  LibraryViewOptions,
  type BatchChange,
  type LibraryFilters,
} from "./LibraryControls";
import { SortMenu, useSort } from "./SortMenu";
import { groupLibraryFolders, type FolderSummary } from "./LibraryFolders";
import { LibraryFolderTree } from "./LibraryFolderTree";
import {
  LibraryExportDialog,
  LibraryRecycleDialog,
  type ExportRequest,
  type RecycleRequest,
} from "./LibraryFileDialogs";
import { isViewable, runKey } from "../history";
import { PhotoMenu, type MenuTarget } from "./PhotoMenu";
import { Thumb } from "./Thumb";
import { VirtualGallery } from "./VirtualGallery";
import { Viewer } from "./Viewer";
import type { Edits, PhotoUpdate } from "./ViewerEdits";
import "./Library.css";

type LibraryFile = Edits & {
  id: number;
  name: string;
  folder: string;
  path: string;
  size: number;
  readonly: boolean;
  video: boolean;
};
type LibraryData = { token: string; files: LibraryFile[] };
type LibraryEntry = {
  key: string;
  name: string;
  cover: LibraryFile;
  files: LibraryFile[];
};
type Photo = Pick<LibraryFile, "id" | "name">;
type ViewerSelection = {
  token: string;
  photos: Photo[];
  index: number;
  compare?: number;
};

const blank: LibraryData = { token: "", files: [] };
const folderName = (folder: string) => folder || t("根目录");
const itemCount = (n: number) => t(n === 1 ? "1 项" : "{n} 项", { n });
const extension = (name: string) =>
  name.slice(name.lastIndexOf(".") + 1).toLowerCase();
const stem = (name: string) => name.slice(0, name.lastIndexOf("."));
const formatOf = (file: LibraryFile) => {
  const ext = extension(file.name);
  if (file.video) return "video";
  if (ext === "arw") return "raw";
  if (ext === "jpg" || ext === "jpeg") return "jpg";
  return "heif";
};
const rejected = (file: LibraryFile) => !file.video && file.flag === "reject";
const favorite = (file: LibraryFile) => !file.video && file.flag === "favorite";

function suggestedExportDirectory(file: LibraryFile, split: boolean) {
  const { path } = file;
  const last = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const separator = path[last] ?? "\\";
  let parent = path.slice(0, last);
  const format = formatOf(file);
  if (
    split &&
    (format === "raw" || format === "jpg") &&
    parent.toLowerCase().endsWith(`${separator}${format}`)
  ) {
    parent = parent.slice(0, -4);
  }
  if (/[\\/]export$/i.test(parent)) return parent;
  return `${parent}${separator}Export`;
}

function pathKey(path: string) {
  const canonical = path
    .replaceAll("\\", "/")
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\//, "");
  return /^(?:[a-z]:\/|\/\/)/i.test(canonical)
    ? canonical.toLowerCase()
    : canonical;
}

function displayFolder(file: LibraryFile, combineSplit: boolean) {
  if (!combineSplit) return file.folder;
  const separator = Math.max(
    file.folder.lastIndexOf("/"),
    file.folder.lastIndexOf("\\"),
  );
  const leaf = file.folder.slice(separator + 1).toLowerCase();
  const kind = formatOf(file);
  if (
    (leaf === "raw" && kind === "raw") ||
    (leaf === "jpg" && (kind === "jpg" || kind === "heif"))
  ) {
    return separator < 0 ? "" : file.folder.slice(0, separator);
  }
  return file.folder;
}

function makeEntries(
  folder: string,
  files: LibraryFile[],
  merge: boolean,
  order: Intl.Collator,
) {
  const pairs = new Map<string, LibraryFile[]>();
  const entries: LibraryEntry[] = [];
  const addFile = (file: LibraryFile) =>
    entries.push({
      key: `file:${file.id}`,
      name: file.name,
      cover: file,
      files: [file],
    });

  for (const file of files) {
    const kind = formatOf(file);
    if (!merge || (kind !== "raw" && kind !== "jpg")) {
      addFile(file);
      continue;
    }
    const path = pathKey(file.path);
    const key =
      file.folder === folder
        ? `file:${stem(path)}`
        : `split:${stem(path.slice(path.lastIndexOf("/") + 1))}`;
    const siblings = pairs.get(key);
    if (siblings) siblings.push(file);
    else pairs.set(key, [file]);
  }

  for (const [key, siblings] of pairs) {
    const jpg = siblings.find((file) => formatOf(file) === "jpg");
    if (jpg && siblings.some((file) => formatOf(file) === "raw")) {
      entries.push({
        key: `pair:${folder}:${key}`,
        name: stem(jpg.name),
        cover: jpg,
        files: siblings,
      });
    } else siblings.forEach(addFile);
  }
  return entries.sort(
    (a, b) => order.compare(a.name, b.name) || a.cover.id - b.cover.id,
  );
}

export function Library({ ui }: { ui: Workspace }) {
  const language = locale();
  const order = useMemo(
    () => new Intl.Collator(language, { numeric: true }),
    [language],
  );
  const profile = ui.libraryProfile;
  const source = JSON.stringify([profile.id, profile.root]);
  const [folderSort, setFolderSort] = useSort("folders");
  const [batchSort, setBatchSort] = useSort("batches");
  const [more, setMore] = useState(false);
  const orderedBatches = useMemo(() => {
    const list = [...ui.batches];
    if (batchSort === "asc") list.reverse();
    if (batchSort === "count") list.sort((a, b) => b.count - a.count);
    return list;
  }, [ui.batches, batchSort]);
  const [catalog, setCatalog] = useState({ source: "", data: blank });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const [filters, setFilters] = useState(emptyFilters);
  const [view, setView] = useState<"grid" | "list">("grid");
  const [thumbnailWidth, setThumbnailWidth] = useState(170);
  const [merge, setMerge] = useState(true);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [opened, setOpened] = useState<ViewerSelection>();
  const [menu, setMenu] = useState<MenuTarget>();
  const [recycleRequest, setRecycleRequest] = useState<RecycleRequest>();
  const [exportRequest, setExportRequest] = useState<ExportRequest>();
  const [batchBusy, setBatchBusy] = useState(false);
  const [failure, setFailure] = useState<{ source: string; message: unknown }>({
    source: "",
    message: "",
  });
  const lastRequest = useRef<{
    source: string;
    revision: number;
    retry: number;
  }>();
  const sidebar = useRef<HTMLDivElement>(null);
  const sidebarScroll = useRef({ source, top: 0 });
  const data = catalog.source === source ? catalog.data : blank;
  const combineSplit = merge && profile.split;
  const operationError =
    failure.source === source && failure.message
      ? errorText(failure.message)
      : "";
  const { folder, query, minRating, format, tag, flag, batch } = filters;

  useLayoutEffect(() => {
    if (sidebarScroll.current.source !== source)
      sidebarScroll.current = { source, top: 0 };
    if (ui.tab === "library" && sidebar.current) {
      sidebar.current.scrollTop = sidebarScroll.current.top;
    }
  }, [source, ui.tab]);

  useEffect(
    () => () => {
      lastRequest.current = undefined;
    },
    [],
  );
  useEffect(() => {
    if (ui.tab !== "library") return;
    const previous = lastRequest.current;
    const revision = ui.libraryRevision;
    if (
      previous?.source === source &&
      previous.revision === revision &&
      previous.retry === retry
    )
      return;

    const request = { source, revision, retry };
    lastRequest.current = request;
    setLoading(true);
    setError(null);
    setFailure({ source, message: "" });
    setOpened(undefined);
    setMenu(undefined);
    setSelected([]);
    call<LibraryData>("library", {
      profileId: profile.id,
      refresh: previous?.source === source,
    })
      .then((result) => {
        if (lastRequest.current !== request) return;
        setCatalog({ source, data: result });
      })
      .catch((reason: unknown) => {
        if (lastRequest.current === request) setError(reason);
      })
      .finally(() => {
        if (lastRequest.current === request) setLoading(false);
      });
  }, [source, profile.id, ui.libraryRevision, ui.tab, retry]);

  useLayoutEffect(() => {
    const target = ui.historyTarget;
    setFilters({
      ...emptyFilters,
      batch: target && target.id === profile.id ? runKey(target.run) : "",
    });
    setSelected([]);
    setSelecting(false);
    setOpened(undefined);
    setMenu(undefined);
    setMore(false);
    if (sidebar.current) sidebar.current.scrollTop = 0;
  }, [source, ui.historyTarget, profile.id]);

  function applyUpdates(updates: PhotoUpdate[]) {
    if (!updates.length) return;
    const changed = new Map(updates.map((update) => [update.group, update]));
    setCatalog((current) => {
      if (current.data.token !== updates[0].token) return current;
      const files = current.data.files.map((file) => {
        const update = changed.get(file.id);
        if (!update) return file;
        const { rating, tag, rotation, readonly, flag } = update;
        return { ...file, rating, tag, rotation, readonly, flag };
      });
      return { ...current, data: { ...current.data, files } };
    });
  }

  useEffect(() => {
    const update = (event: Event) => {
      const detail = (event as CustomEvent<PhotoUpdate>).detail;
      if (detail) applyUpdates([detail]);
    };
    window.addEventListener("photo-update", update);
    return () => window.removeEventListener("photo-update", update);
  }, []);

  const { folders, tags } = useMemo(() => {
    const summaries = new Map<string, FolderSummary>();
    const tags = new Set<string>();
    for (const file of data.files) {
      const path = displayFolder(file, combineSplit);
      const folder = summaries.get(path);
      if (folder) {
        folder.bytes += file.size;
        folder.count += 1;
      } else summaries.set(path, { path, count: 1, bytes: file.size });
      if (file.tag) tags.add(file.tag);
    }
    return {
      folders: [...summaries.values()],
      tags: [...tags].sort(order.compare),
    };
  }, [data.files, combineSplit, order]);
  const folderTree = useMemo(
    () => groupLibraryFolders(folders, folderSort, order.compare),
    [folders, folderSort, order],
  );

  useEffect(() => {
    if (
      data.token &&
      folder !== null &&
      !folders.some(({ path }) => path === folder)
    ) {
      setFilters((current) => ({ ...current, folder: null }));
    }
  }, [data.token, folder, folders]);
  useEffect(() => {
    if (data.token && tag && !tags.includes(tag)) {
      setFilters((current) => ({ ...current, tag: "" }));
    }
  }, [data.token, tag, tags]);
  const selectedBatch = ui.batches.find((b) => b.key === batch);
  const batchPaths = useMemo(
    () =>
      new Set(
        selectedBatch?.run.outcome.written.filter(isViewable).map(pathKey),
      ),
    [selectedBatch],
  );
  const missing = useMemo(() => {
    if (!selectedBatch || !data.token || error || loading) return 0;
    let n = batchPaths.size;
    for (const file of data.files) if (batchPaths.has(pathKey(file.path))) n--;
    return n;
  }, [selectedBatch, batchPaths, data, error, loading]);
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matchesMetadata = (file: LibraryFile) =>
      file.rating >= minRating &&
      (!tag || file.tag === tag) &&
      (flag === "all" || (!file.video && file.flag === flag)) &&
      (!needle || `${file.name} ${file.tag}`.toLowerCase().includes(needle));
    const grouped = new Map<string, LibraryFile[]>();
    for (const file of data.files) {
      const path = displayFolder(file, combineSplit);
      if (
        (folder !== null && path !== folder) ||
        (batch && !batchPaths.has(pathKey(file.path))) ||
        (format !== "all" && format !== formatOf(file))
      )
        continue;
      const items = grouped.get(path);
      if (items) items.push(file);
      else grouped.set(path, [file]);
    }
    return [...grouped]
      .sort(([a], [b]) => order.compare(b, a))
      .flatMap(([path, files]) => {
        const items = makeEntries(path, files, merge, order).flatMap(
          (entry) => {
            if (matchesMetadata(entry.cover)) return [entry];
            const cover = entry.files.find(matchesMetadata);
            return cover ? [{ ...entry, cover }] : [];
          },
        );
        if (!items.length) return [];
        const shown = items.flatMap((entry) => entry.files);
        return [
          {
            key: path,
            path,
            items,
            bytes: shown.reduce((sum, file) => sum + file.size, 0),
            files: shown.length,
          },
        ];
      });
  }, [
    data.files,
    combineSplit,
    folder,
    query,
    minRating,
    format,
    tag,
    flag,
    merge,
    batch,
    batchPaths,
    order,
  ]);
  const visible = useMemo(
    () => groups.flatMap((group) => group.items),
    [groups],
  );
  const { photos, count, bytes } = useMemo(
    () => ({
      photos: visible.map(({ cover }) => cover).filter((file) => !file.video),
      count: groups.reduce((sum, group) => sum + group.files, 0),
      bytes: groups.reduce((sum, group) => sum + group.bytes, 0),
    }),
    [groups, visible],
  );
  const selectedKeys = useMemo(() => new Set(selected), [selected]);
  const selectedEntries = useMemo(
    () => visible.filter((entry) => selectedKeys.has(entry.key)),
    [visible, selectedKeys],
  );
  const editableFiles = useMemo(
    () =>
      selectedEntries.flatMap(({ files }) =>
        files.filter((file) => !file.video),
      ),
    [selectedEntries],
  );
  const canCompare =
    selectedEntries.length === 2 &&
    selectedEntries.every(({ cover }) => !cover.video);
  const canRunFileAction = !!data.token && !loading && !batchBusy;
  const hasRejected = (entries: LibraryEntry[]) =>
    entries.some(({ files }) => files.some(rejected));
  const filtered =
    folder !== null ||
    query.trim() ||
    minRating ||
    format !== "all" ||
    tag ||
    flag !== "all" ||
    batch;

  function setFilter(change: Partial<LibraryFilters>) {
    setFilters((current) => ({ ...current, ...change }));
    setSelected([]);
    setMenu(undefined);
    setFailure({ source, message: "" });
  }

  function toggleEntry(key: string) {
    if (loading || batchBusy) return;
    setSelecting(true);
    setSelected((current) =>
      current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key],
    );
  }

  function openFile(file: LibraryFile) {
    if (loading || !data.token) return;
    setFailure({ source, message: "" });
    if (file.video) {
      void call("play_video", { token: data.token, group: file.id }).catch(
        (reason: unknown) => setFailure({ source, message: reason }),
      );
      return;
    }
    const index = photos.findIndex((photo) => photo.id === file.id);
    if (index >= 0)
      setOpened({
        token: data.token,
        photos: photos.map(({ id, name }) => ({ id, name })),
        index,
      });
  }

  function compare() {
    if (!canCompare || loading) return;
    const photos = selectedEntries.map(({ cover: { id, name } }) => ({
      id,
      name,
    }));
    setOpened({ token: data.token, photos, index: 0, compare: photos[1].id });
  }

  async function editBatch(change: BatchChange) {
    if (loading || batchBusy || !editableFiles.length || !data.token)
      return false;
    setBatchBusy(true);
    setFailure({ source, message: "" });
    try {
      applyUpdates(
        await call<PhotoUpdate[]>("batch_edit", {
          token: data.token,
          groups: editableFiles.map((file) => file.id),
          change,
        }),
      );
      return true;
    } catch (reason: unknown) {
      setFailure({ source, message: reason });
      return false;
    } finally {
      setBatchBusy(false);
    }
  }

  function cleanUp(entries: LibraryEntry[]) {
    if (!canRunFileAction) return;
    const targets = entries
      .filter(({ files }) => files.some(rejected))
      .map(({ files }) => [...new Set(files.map(({ id }) => id))]);
    const groups = [...new Set(targets.flat())];
    if (!groups.length) return;
    setRecycleRequest({
      token: data.token,
      groups,
      mergedGroups: targets.filter((ids) => ids.length > 1),
    });
  }

  function exportPhotos(entries: LibraryEntry[], favoritesOnly = false) {
    if (!canRunFileAction) return;
    const files = entries.flatMap(({ cover, files }) => {
      const file = favoritesOnly ? files.find(favorite) : cover;
      return file && !file.video ? [file] : [];
    });
    if (!files.length) return;
    const firstSupported =
      files.find((file) => ["raw", "jpg"].includes(formatOf(file))) ?? files[0];
    setExportRequest({
      token: data.token,
      groups: [...new Set(files.map(({ id }) => id))],
      defaultDirectory: suggestedExportDirectory(firstSupported, profile.split),
    });
  }

  function openMenu(event: MouseEvent<HTMLDivElement>, entry: LibraryEntry) {
    event.preventDefault();
    if (!canRunFileAction) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({
      x: event.clientX || rect.left + 12,
      y: event.clientY || rect.top + 12,
      token: data.token,
      group: entry.cover.id,
      groups: entry.files.map(({ id }) => id),
      readonly: entry.files.some(({ readonly }) => readonly),
      video: entry.cover.video,
    });
  }

  return (
    <div className="library flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <aside
        className="sidebar flex shrink-0 flex-col overflow-hidden"
        aria-label={t("归档文件夹")}
      >
        <div
          ref={sidebar}
          key={source}
          className="min-h-0 flex-1 overflow-y-auto px-3 py-4"
          onScroll={(event) => {
            if (event.currentTarget.clientHeight)
              sidebarScroll.current = {
                source,
                top: event.currentTarget.scrollTop,
              };
          }}
        >
          {profile.id !== ui.profile.id && (
            <div className="mb-3 text-xs flex items-center justify-between gap-2">
              <strong className="truncate" title={profile.root}>
                {profile.name}
              </strong>
              <button
                className="button subtle shrink-0"
                onClick={ui.returnToLibrary}
              >
                {t("返回当前图库")}
              </button>
            </div>
          )}
          <button
            type="button"
            className={`date-option flex w-full items-center gap-2 text-left ${folder === null && !batch ? "selected" : ""}`}
            aria-pressed={folder === null && !batch}
            onClick={() => setFilter(emptyFilters)}
          >
            <ImageIcon size={14} className="muted shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t("全部文件")}</span>
            <span className="muted">{data.files.length}</span>
          </button>
          {orderedBatches.length > 0 && (
            <section aria-label={t("导入批次")} className="mt-4">
              <div className="section-label flex items-center justify-between mb-1">
                <span>{t("导入批次 · {n}", { n: orderedBatches.length })}</span>
                <SortMenu
                  kind="batch"
                  label={t("导入批次排序")}
                  value={batchSort}
                  choose={setBatchSort}
                />
              </div>
              <div className="flex flex-col gap-1">
                {orderedBatches
                  .filter(
                    (row, index) => more || index < 5 || row.key === batch,
                  )
                  .map((row) => (
                    <button
                      type="button"
                      key={row.key}
                      className={`batch-row date-option flex w-full gap-2 items-center text-left ${batch === row.key ? "selected" : ""}`}
                      aria-pressed={batch === row.key}
                      title={row.label + " · " + row.summary}
                      onClick={() =>
                        setFilter({ ...emptyFilters, batch: row.key })
                      }
                    >
                      <Clock3 size={14} className="muted shrink-0" />
                      <span className="flex-1 truncate">{row.label}</span>
                      <span className="muted">{row.count}</span>
                    </button>
                  ))}
                {orderedBatches.length > 5 && (
                  <button
                    className="muted text-xs py-1"
                    onClick={() => setMore(!more)}
                  >
                    {t(more ? "收起" : "展开全部批次")}
                  </button>
                )}
              </div>
            </section>
          )}
          <div className="section-label mt-4 mb-1 flex items-center justify-between">
            <span>{t("文件夹 · {n}", { n: folders.length })}</span>
            <SortMenu
              kind="folder"
              label={t("文件夹排序")}
              value={folderSort}
              choose={setFolderSort}
            />
          </div>
          <LibraryFolderTree
            key={source}
            {...folderTree}
            selected={folder}
            choose={(path) => setFilter({ folder: path, batch: "" })}
          />
        </div>
      </aside>
      <section
        className={`gallery library-gallery flex min-w-0 flex-1 flex-col overflow-hidden${selecting ? " is-selecting" : ""}`}
        aria-label={t("归档照片")}
      >
        <div className="gallery-toolbar library-toolbar">
          <div
            className="toolbar-stats flex min-w-0 items-center gap-3 whitespace-nowrap"
            role="status"
          >
            <span>
              <strong>{itemCount(visible.length)}</strong>
              {count !== visible.length &&
                ` · ${t(count === 1 ? "1 个文件" : "{n} 个文件", { n: count })}`}
            </span>
            <span className="library-stats-size">{size(bytes)}</span>
            {loading && data.token && (
              <LoaderCircle
                size={13}
                className="spin"
                aria-label={t("正在刷新图库")}
              />
            )}
          </div>
          <LibraryControls
            filters={filters}
            update={setFilter}
            tags={tags}
            merge={merge}
            setMerge={(value) => {
              setMerge(value);
              setSelected([]);
            }}
            cleanUp={() => cleanUp(visible)}
            exportPhotos={() => exportPhotos(visible, true)}
            canCleanUp={
              canRunFileAction && flag === "reject" && hasRejected(visible)
            }
            canExport={
              canRunFileAction && flag === "favorite" && visible.length > 0
            }
          />
          <LibraryViewOptions
            view={view}
            setView={setView}
            thumbnailWidth={thumbnailWidth}
            setThumbnailWidth={setThumbnailWidth}
            selecting={selecting}
            toggleSelection={() => {
              setSelecting(!selecting);
              setSelected([]);
            }}
          />
          {selectedBatch && (
            <div
              className="library-current-batch"
              role="region"
              aria-label={t("当前导入批次")}
            >
              <Clock3 size={14} className="muted shrink-0" />
              <span
                className="library-batch-label truncate"
                title={`${t("{label} 导入", { label: selectedBatch.label })} · ${selectedBatch.summary}`}
              >
                {t("{label} 导入", { label: selectedBatch.label })}
              </span>
              {missing > 0 && (
                <span
                  className="library-batch-missing text-[var(--warn)]"
                  title={`${t(missing === 1 ? "1 个文件未找到" : "{n} 个文件未找到", { n: missing })} · ${t("文件可能已移动或重命名")}`}
                >
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    {t(missing === 1 ? "1 个文件未找到" : "{n} 个文件未找到", {
                      n: missing,
                    })}
                  </span>
                </span>
              )}
              <button
                type="button"
                className="library-toggle library-batch-history shrink-0"
                aria-label={t("查看记录")}
                title={t("查看记录")}
                onClick={() => ui.locateHistory(selectedBatch.key)}
              >
                <History size={13} />
                <span className="library-button-label">{t("查看记录")}</span>
              </button>
              <button
                type="button"
                className="icon-btn compact"
                aria-label={t("退出批次")}
                title={t("退出批次")}
                onClick={() => setFilter({ batch: "" })}
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>
        {operationError && (
          <div className="library-error" role="alert">
            <span>{operationError}</span>
            <button
              type="button"
              className="icon-btn compact"
              aria-label={t("关闭提示")}
              onClick={() => setFailure({ source, message: "" })}
            >
              <X size={14} />
            </button>
          </div>
        )}
        <VirtualGallery
          key={source + batch}
          groups={error ? [] : groups}
          view={view}
          bodyHeight={54}
          thumbnailWidth={thumbnailWidth}
          itemKey={(entry) => entry.key}
          renderHeader={(group) => (
            <div className="date-head flex w-full items-center gap-2 px-4">
              <Folder size={13} className="muted shrink-0" />
              <strong
                className="min-w-0 truncate"
                title={folderName(group.path)}
              >
                {folderName(group.path)}
              </strong>
              <span className="shrink-0">
                {itemCount(group.items.length)} · {size(group.bytes)}
              </span>
            </div>
          )}
          renderItem={(entry) => (
            <LibraryCard
              entry={entry}
              token={data.token}
              selecting={selecting}
              selected={selectedKeys.has(entry.key)}
              toggle={() => toggleEntry(entry.key)}
              open={() => openFile(entry.cover)}
              openMenu={(event) => openMenu(event, entry)}
            />
          )}
          empty={
            loading ? (
              <div
                className="empty-state flex h-full flex-col items-center justify-center gap-3"
                role="status"
              >
                <LoaderCircle size={24} className="spin" />
                <span>{t("正在读取图库")}</span>
              </div>
            ) : error ? (
              <div
                className="empty-state flex h-full flex-col items-center justify-center gap-3 px-6"
                role="alert"
              >
                <AlertTriangle size={26} />
                <span>{t("无法读取归档目录")}</span>
                <small className="max-w-lg break-all text-center">
                  {errorText(error)}
                </small>
                <button
                  type="button"
                  className="button subtle"
                  onClick={() => setRetry((value) => value + 1)}
                >
                  {t("重试")}
                </button>
              </div>
            ) : (
              <div className="empty-state flex h-full flex-col items-center justify-center gap-3">
                <FolderOpen size={30} strokeWidth={1} />
                <span>
                  {t(
                    selectedBatch && missing === batchPaths.size
                      ? "原位置找不到本批文件，可能已移动或重命名"
                      : filtered
                        ? "没有匹配的照片或视频"
                        : "归档目录暂无照片或视频",
                  )}
                </span>
                {filtered && (
                  <button
                    type="button"
                    className="button subtle"
                    onClick={() => setFilter(emptyFilters)}
                  >
                    {t("清除筛选")}
                  </button>
                )}
              </div>
            )
          }
        />
        {selecting && (
          <LibraryBatch
            count={selectedEntries.length}
            editable={editableFiles.length > 0 && !loading}
            comparable={canCompare && !loading}
            busy={batchBusy}
            clearSelection={() => setSelected([])}
            compare={compare}
            apply={editBatch}
            cleanUp={() => cleanUp(selectedEntries)}
            exportPhotos={() => exportPhotos(selectedEntries)}
            canCleanUp={canRunFileAction && hasRejected(selectedEntries)}
            canExport={canRunFileAction && editableFiles.length > 0}
          />
        )}
      </section>
      {menu && (
        <PhotoMenu
          target={menu}
          onClose={() => setMenu(undefined)}
          onError={(reason) => setFailure({ source, message: reason })}
        />
      )}
      {recycleRequest && (
        <LibraryRecycleDialog
          request={recycleRequest}
          onClose={() => setRecycleRequest(undefined)}
          onRecycled={() => setRetry((value) => value + 1)}
        />
      )}
      {exportRequest && (
        <LibraryExportDialog
          request={exportRequest}
          onClose={() => setExportRequest(undefined)}
        />
      )}
      {opened && <Viewer {...opened} onClose={() => setOpened(undefined)} />}
    </div>
  );
}

function LibraryCard({
  entry,
  token,
  selecting,
  selected,
  toggle,
  open,
  openMenu,
}: {
  entry: LibraryEntry;
  token: string;
  selecting: boolean;
  selected: boolean;
  toggle: () => void;
  open: () => void;
  openMenu: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  const { cover, files } = entry;
  const tags = [...new Set(files.map((file) => file.tag).filter(Boolean))];
  const rating = Math.max(...files.map((file) => file.rating));
  const readonly = files.some((file) => file.readonly);
  const favorite = files.some((file) => file.flag === "favorite");
  const reject = files.some((file) => file.flag === "reject");
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const label = t(cover.video ? "播放 {name}" : "查看 {name}", {
    name: cover.name,
  });
  const stars = t(rating === 1 ? "1 星" : "{n} 星", { n: rating });
  const tagSeparator = locale() === "en" ? ", " : "、";
  return (
    <div
      className={`media library-card ${selected ? "is-selected" : ""}`}
      onContextMenu={openMenu}
    >
      <button
        type="button"
        className="media-open"
        title={`${files.map((file) => file.name).join(" · ")} · ${size(bytes)}${rating ? ` · ${stars}` : ""}${tags.length ? ` · ${tags.join(tagSeparator)}` : ""}`}
        aria-label={
          selecting
            ? t(selected ? "取消选择 {name}" : "选择 {name}", {
                name: entry.name,
              })
            : label
        }
        aria-pressed={selecting ? selected : undefined}
        onClick={(event) => {
          if (selecting || event.ctrlKey || event.metaKey) toggle();
          else open();
        }}
        onDoubleClick={() => {
          if (selecting) open();
        }}
      >
        <div className="media-image aspect-[3/2]">
          <Thumb
            key={token}
            token={token}
            group={cover.id}
            video={cover.video}
            rotation={cover.rotation}
          />
          <span className="format-badge library-format">
            {cover.video && <Film size={10} />}
            {files.length > 1 ? "RAW+JPG" : extension(cover.name).toUpperCase()}
          </span>
          <span
            className={"photo-locked" + (readonly ? "" : " unprotected")}
            aria-label={t(readonly ? "已保护" : "未保护")}
            title={t(readonly ? "已保护，可在大图中修改" : "未保护")}
          >
            {readonly ? <Lock size={12} /> : <LockOpen size={12} />}
          </span>
          {selecting && (
            <span aria-hidden="true" className="library-check">
              {selected && <Check size={13} />}
            </span>
          )}
        </div>
        <div className="media-body">
          <span>{entry.name}</span>
          <div className="photo-metadata">
            {favorite && (
              <span
                className="library-favorite"
                aria-label={t("收藏")}
                title={t("收藏")}
              >
                <Heart size={12} fill="currentColor" />
              </span>
            )}
            {reject && (
              <span
                className="library-reject"
                aria-label={t("废片")}
                title={t("废片")}
              >
                <X size={13} />
              </span>
            )}
            {rating > 0 && (
              <span className="photo-rating" aria-label={stars}>
                {"★".repeat(Math.min(5, rating))}
              </span>
            )}
            {tags.map((tag) => (
              <span className="photo-tag" key={tag} title={tag}>
                {tag}
              </span>
            ))}
          </div>
          <small className="list-detail">{size(bytes)}</small>
        </div>
      </button>
    </div>
  );
}
