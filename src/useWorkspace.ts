import { toast } from "./components/Toast";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  call,
  desktop,
  errorText,
  fallback,
  type Card,
  type Item,
  type HdrPrefs,
  type ModalName,
  type Run,
  type SettingsData,
} from "./types";
import { t, locale, translateError } from "./i18n";
import { groupItems, summarize } from "./catalog";
import { rootKey, runKey, describe } from "./history";
import { displayPath, isLocalSource, sourceCopies } from "./sourceDetails";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useAutoPlan } from "./useAutoPlan";
import { useSources } from "./useSources";
import { useHdrQueue, type HdrPlan } from "./hdr";

const noItems: Item[] = [];
const hdrDefaults: HdrPrefs = {auto: false, location: "subfolder", strength: "normal", performance: "balanced"};
type ImportSelection = { token: string; ids: Set<number>; anchor?: number };

const noPaths: string[] = [];
const toggled = (ids: string[], id: string) =>
  ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
type CopyMode = "last" | "copies";
type CopyChoice = {
  scope: string;
  mode: CopyMode;
  ids: string[];
  excluded: string[];
};
type RetainedSources = { sources: string; ids: string[] };
type LockSession = {
  scope: string;
  paths: string[];
  unlocked: string[];
  skipped: string[];
  retained: boolean;
  open: boolean;
};
type Cleanup = { cards: string[]; paths?: string[]; dates?: string[] };

export function useWorkspace() {
  const [settings, setSettings] = useState(fallback);
  const [ready, setReady] = useState(!desktop);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [revision, rescan] = useState(0);
  const [note, setNote] = useState("");
  // Keep the verified plan available for immediate cleanup in the result dialog.
  const [completedNote, setCompletedNote] = useState("");
  const [notice, setNotice] = useState("");
  const [lockSession, setLockSession] = useState<LockSession | null>(null);
  const [modal, setModal] = useState<ModalName>("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [running, setRunning] = useState(false);
  const [tab, setTab] = useState<"import" | "library">("import");
  const [libraryRevision, refreshLibrary] = useState(0);
  const [historyTarget, setHistoryTarget] = useState<{
    id: string;
    run: Run;
  }>();
  const [historyError, setHistoryError] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [relinkRun, setRelinkRun] = useState<Run>();
  const [relink, setRelink] = useState<SettingsData>();
  const historyRevision = useRef(0);
  const runLock = useRef(false);
  const [result, setResult] = useState<Run | null>(null);
  const [resultCards, setResultCards] = useState<Card[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [ejecting, setEjecting] = useState(false);
  const [deleteOn, setDeleteMode] = useState(false);
  const [cleanIds, setCleanIds] = useState<string[]>([]);
  const [cleanExisting, setCleanExisting] = useState(false);
  const [copyChoice, setCopyChoice] = useState<CopyChoice | null>(null);
  const [retainedSources, setRetainedSources] =
    useState<RetainedSources | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [excludedDates, exclude] = useState<string[]>([]);
  const [settingsPage, setSettingsPage] = useState<"general" | "profiles">("general");
  const [selection, setSelection] = useState<ImportSelection>();
  const [preparing, setPreparing] = useState(false);
  const [crossRequest, setCrossRequest] = useState<{
    names: string[]; resolve: (choice: boolean | null) => void;
  }>();
  const hdrPrefs = { ...hdrDefaults, ...settings.hdr };
  const hdrQueue = useHdrQueue(ready && !settings.first_run, modal === "hdr-queue");
  useEffect(() => {
    if (!desktop) return;
    const events = listen<[boolean, boolean, string?]>(
      "photo-removed",
      ({ payload: [library, ok, undo] }) => {
        refreshLibrary((n) => n + 1);
        if (!library) {
          setResult(null);
          setLockSession(null);
          rescan((n) => n + 1);
        }
        if (ok || undo)
          toast(
            !ok ? t("部分文件已移入回收站") : library
              ? t("已移入回收站")
              : t("已删除，可在设置中打开恢复文件夹。"),
            undefined, undo,
          );
      },
    );
    return () => {
      void events.then((stop) => stop());
    };
  }, []);
  const sources = useSources(setNotice, ready && !settings.first_run);
  const { cards, selected, setSelected } = sources;
  const clean = deleteOn ? cleanIds.filter((id) => selected.includes(id)) : [];
  useEffect(() => {
    setCleanIds((prev) => prev.filter((id) => selected.includes(id)));
  }, [selected]);
  const profile =
    settings.profiles.find((p) => p.id === settings.active) ||
    settings.profiles[0];
  const libraryProfile =
    settings.profiles.find(
      (p) =>
        p.id === historyTarget?.id &&
        rootKey(p.root) === rootKey(historyTarget.run.root),
    ) ?? profile;
  const records = useMemo(() => runs.map(describe), [runs, locale()]);
  const batches = useMemo(
    () =>
      records.filter(
        (row) =>
          row.count && rootKey(row.run.root) === rootKey(libraryProfile.root),
      ),
    [records, libraryProfile.root],
  );
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const dark =
    settings.theme === "dark" || (settings.theme === "system" && systemDark);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => document.documentElement.classList.add("theme-ready"));
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  useEffect(() => {
    if (!desktop || !ready) return;
    const theme = settings.first_run
      ? "dark"
      : settings.theme === "system"
        ? null
        : dark
          ? "dark"
          : "light";
    void getCurrentWindow()
      .setTheme(theme)
      .catch((e) => setNotice(errorText(e)));
  }, [ready, settings.first_run, settings.theme, dark]);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    call<SettingsData>("get_settings")
      .then((s) => {
        if (active) {
          setSettings(s);
          setReady(true);
        }
      })
      .catch((e) => {
        if (active) setNotice(errorText(e));
      });
    return () => {
      active = false;
    };
  }, []);
  async function loadHistory() {
    const revision = ++historyRevision.current;
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const rows = await call<Run[]>("history");
      if (historyRevision.current === revision) setRuns(rows);
    } catch (e) {
      if (historyRevision.current === revision) setHistoryError(errorText(e));
    } finally {
      if (historyRevision.current === revision) setHistoryLoading(false);
    }
  }
  useEffect(() => {
    if (desktop && ready && !settings.first_run) void loadHistory();
    return () => {
      historyRevision.current++;
    };
  }, [ready, settings.first_run]);
  async function saveSettings(s: SettingsData) {
    if (saveLock.current || runLock.current) return false;
    saveLock.current = true;
    setSaving(true);
    try {
      if (desktop) await call("save_settings", { settings: s });
      if (s.active !== settings.active || s.profiles !== settings.profiles)
        setHistoryTarget(undefined);
      setSettings({ ...s, first_run: false });
      setReady(true);
      setNotice("");
      return true;
    } catch (e) {
      setNotice(errorText(e));
      return false;
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }
  const activeCards = cards.filter((c) => selected.includes(c.id));
  const scan = useAutoPlan(
    activeCards,
    profile,
    revision,
    desktop && ready && !settings.first_run,
    running || ejecting || modal === "result" || tab === "library",
    completedNote || note,
  );
  const { scanning } = scan;
  const plan = scan.plan;
  const { groups, cardStats } = useMemo(
    () => groupItems(plan?.items || noItems),
    [plan],
  );
  const picked = useMemo(() => {
    const hidden = new Set(excludedDates);
    return groups.filter((g) => !hidden.has(g.date));
  }, [groups, excludedDates]);
  const dates = useMemo(() => picked.map((g) => g.date), [picked]);
  const sourceSet = JSON.stringify(
    activeCards.map((card) => [card.id, card.root]),
  );
  // A stale or filtered-out scope must never implicitly widen a pending import.
  const restrictedImport = selection !== undefined;
  const importIds = useMemo(() => {
    if (!selection || selection.token !== plan?.token) return new Set<number>();
    const visible = new Set(picked.flatMap(day => day.groups.map(g => g.id)));
    return new Set([...selection.ids].filter(id => visible.has(id)));
  }, [picked, selection, plan?.token]);
  const groupIds = useMemo(() => restrictedImport ? [...importIds] : undefined, [restrictedImport, importIds]);
  const scope = useMemo(() => plan ? JSON.stringify([plan.token, sourceSet, dates, groupIds]) : "", [plan, sourceSet, dates, groupIds]);
  function selectImports(ids: number[], anchor?: number) {
    if (!plan || runLock.current || saving) return;
    setSelection({ token: plan.token, ids: new Set(ids), anchor });
  }
  function clearImportSelection() {
    if (runLock.current || saving) return;
    setSelection(undefined);
    // Restoring the date scope must not extend cleanup to other files.
    if (deleteOn) setDeleteOn(false);
  }
  function pickImport(id: number, order: number[], range: boolean) {
    const next = new Set(importIds);
    const anchor = selection?.token === plan?.token ? selection?.anchor : undefined;
    const from = anchor === undefined ? -1 : order.indexOf(anchor);
    const to = order.indexOf(id);
    if (range && from >= 0 && to >= 0) {
      for (const key of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(key);
      selectImports([...next], anchor);
    } else {
      if (next.has(id)) next.delete(id); else next.add(id);
      if (next.size) selectImports([...next], id);
      else clearImportSelection();
    }
  }
  // A note changes the destination plan, never the user’s choice of backup card.
  const retainedIds =
    retainedSources?.sources === sourceSet ? retainedSources.ids : noPaths;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const locks =
    lockSession?.open && lockSession.scope === scope ? lockSession : null;
  const lockPaths = locks?.paths ?? noPaths;
  const { included, stats } = useMemo(() => {
    if (!restrictedImport) return summarize(picked);
    return summarize(picked.map(day => {
      const groups = day.groups.filter(g => importIds.has(g.id));
      return { ...day, groups, items: groups.flatMap(g => g.items) };
    }));
  }, [picked, importIds, restrictedImport]);
  const lastItems = useMemo(() => {
    if (!plan || result?.next?.token !== plan.token) return [];
    const written = new Set(result.outcome.written);
    return included.filter((item) => written.has(item.target));
  }, [plan, result, included]);
  const canDeleteLast = lastItems.some((i) =>
    i.sources.some((s) => !s.readonly),
  );
  const canDeleteExisting =
    stats.fresh === 0 &&
    included.some((i) => i.sources.some((s) => !s.readonly));
  const copyCards = activeCards.filter(
    (card) => modal === "last" || !deleteOn || clean.includes(card.id),
  );
  const savedChoice = copyChoice?.scope === scope ? copyChoice : null;
  const copyIds = savedChoice?.mode === modal ? savedChoice.ids : noPaths;
  const setDates = (chosen: string[]) => {
    const keep = new Set(chosen);
    if (selection) selectImports(picked.filter(day => keep.has(day.date))
      .flatMap(day => day.groups.map(group => group.id)).filter(id => importIds.has(id)));
    exclude(groups.map((g) => g.date).filter((date) => !keep.has(date)));
  };
  useEffect(() => {
    if (["confirm", "last", "copies"].includes(modal) && scope !== confirmation)
      setModal("");
  }, [modal, scope, confirmation]);
  useEffect(() => {
    if (!modal && !running && !locks?.open && completedNote)
      setCompletedNote("");
  }, [modal, running, locks?.open, completedNote]);
  function closeModal() {
    setRelink(undefined);
    setRelinkRun(undefined);
    setModal("");
    setCleanExisting(false);
    setNotice("");
  }
  function setDeleteOn(on: boolean) {
    setDeleteMode(on);
    const keep = new Set([...retainedIds, ...(savedChoice?.excluded ?? [])]);
    setCleanIds(on ? selected.filter((id) => !keep.has(id)) : []);
    setCleanExisting(false);
  }
  async function refresh() {
    if (runLock.current) return;
    if (tab === "library") {
      refreshLibrary((n) => n + 1);
      return;
    }
    await sources.refresh();
    rescan((n) => n + 1);
  }
  async function start(confirmed: boolean, cleanup?: Cleanup) {
    const cleaning = cleanup?.cards ?? clean;
    if (
      !plan ||
      !included.length ||
      (!cleaning.length && stats.fresh === 0) ||
      runLock.current ||
      saveLock.current ||
      !ready
    )
      return;
    if (cleanup?.paths) {
      if (!cleanup.paths.length || !cleaning.length || !locks?.retained) return;
    } else if (cleaning.length && (!confirmed || confirmation !== scope))
      return;
    if (!cleanup && confirmed && modal !== "confirm") return;
    runLock.current = true;
    setRunning(true);
    setNotice("");
    setModal("");
    setLockSession(null);
    setResultCards(activeCards.filter((card) => !isLocalSource(card)));
    try {
      let hdr: { ticket: string; cross: boolean } | undefined;
      let hdrError = "";
      if (!cleanup && hdrPrefs.auto && stats.fresh && included.some(item => item.sources[0].kind === "raw")
          && included.some(item => item.sources[0].kind === "jpg")) {
        setPreparing(true);
        try {
          const prepared = await call<HdrPlan>("hdr_plan", {
            token: plan.token, dates, groupIds, profileId: profile.id,
            location: hdrPrefs.location, strength: hdrPrefs.strength,
          });
          const choice = await chooseHdr(prepared);
          if (choice === null) return;
          hdr = choice;
        } catch (e) {
          hdrError = errorText(e);
        } finally {
          setPreparing(false);
        }
        if (currentScope.current !== scope) {
          setNotice(t("来源已变化，请重新确认"));
          return;
        }
      }
      const outcome = await call<Run>("run_import", {
        groupIds,
        token: plan.token,
        dates: cleanup?.dates ?? dates,
        clean: confirmed ? cleaning : [],
        cleanExisting:
          !!cleanup || (confirmed && clean.length > 0 && cleanExisting),
        lastOnly: !cleanup?.paths && modal === "last",
        ...(cleanup?.paths ? { onlyPaths: cleanup.paths } : {}),
        ...(hdr ? { hdrTicket: hdr.ticket, hdrCross: hdr.cross } : {}),
      });
      if (hdr) void hdrQueue.refresh();
      if (hdrError) outcome.outcome.warnings.push(t("Ultra HDR 未排队 · {reason}", {reason: hdrError}));
      if (outcome.status === "completed") setSelection(undefined);
      if (outcome.status === "completed" && note) {
        setCompletedNote(note);
        setNote("");
      }
      if (outcome.next) {
        scan.accept(outcome.next);
        const ids =
          cleaning.length && !cleanup?.paths
            ? selected.filter((id) => !cleaning.includes(id))
            : retainedIds;
        setRetainedSources({
          sources: sourceSet,
          ids,
        });
      } else rescan((n) => n + 1);
      if (outcome.status === "completed" || outcome.outcome.written.length)
        refreshLibrary((n) => n + 1);
      historyRevision.current++;
      setHistoryLoading(false);
      const { next: _next, ...record } = outcome;
      setRuns((rows) => [
        record,
        ...rows.filter((r) => runKey(r) !== runKey(record)),
      ]);
      setDeleteOn(false);
      setResult(outcome);
      setModal("result");
    } catch (e) {
      setNotice(errorText(e));
      rescan((n) => n + 1);
    } finally {
      setCleanExisting(false);
      setRunning(false);
      runLock.current = false;
    }
  }
  async function chooseHdr(plan: HdrPlan) {
    const names = plan.rows.filter(row => row.state === "cross").map(row => row.name);
    const cross = names.length ? await new Promise<boolean | null>(resolve => setCrossRequest({ names, resolve })) : false;
    if (cross === null) return null;
    if (!cross && !plan.rows.some(row => row.state === "ready")) return undefined;
    return { ticket: plan.ticket, cross };
  }
  async function enqueueHdr(input: Promise<HdrPlan | null>) {
    if (preparing || running || saving) return;
    setPreparing(true);
    setNotice("");
    try {
      const prepared = await input;
      if (!prepared) return;
      const choice = await chooseHdr(prepared);
      if (choice === null) return;
      if (!choice) {
        setModal("");
        const exists = prepared.rows.some(row => row.state === "existing");
        const problem = prepared.rows.find(row => row.state === "conflict" || row.state === "unsupported");
        setNotice(problem ? errorText(problem.detail) : exists ? t("没有新的 HDR 副本需要生成") : t("请选择同拍的 RAW 和 JPG"));
        return;
      }
      await call("hdr_enqueue", choice);
      await hdrQueue.refresh();
      setModal("hdr-queue");
    } catch (e) {
      setModal("");
      setNotice(errorText(e));
    } finally {
      setPreparing(false);
    }
  }
  function openLibraryHdr(token: string, profileId: string, ids: number[]) {
    if (!ids.length || preparing || running || saving || modal || locks) return;
    void enqueueHdr(call<HdrPlan>("hdr_plan", {token, profileId, ids,
      location: hdrPrefs.location, strength: hdrPrefs.strength}));
  }
  function openImportHdr(ids: number[]) {
    if (!plan || preparing || running || saving || modal || locks || !ids.length) return;
    void enqueueHdr(call<HdrPlan>("hdr_plan", {token: plan.token, profileId: profile.id, dates,
      groupIds: ids, location: hdrPrefs.location, strength: hdrPrefs.strength}));
  }
  function openCopyDialog(mode: CopyMode, preselected?: string[]) {
    const excluded = savedChoice?.excluded ?? noPaths;
    if (preselected || savedChoice?.mode !== mode) {
      const ids =
        preselected?.filter((id) => !excluded.includes(id)) ?? noPaths;
      setCopyChoice({ scope, mode, ids, excluded });
    }
    setConfirmation(scope);
    setModal(mode);
  }
  function submit() {
    if (!plan || !included.length || running || saving) return;
    if (clean.length && stats.fresh) {
      setCleanExisting(false);
      setConfirmation(scope);
      setModal("confirm");
    } else if (clean.length) {
      openCopyDialog("copies", clean);
    } else void start(false);
  }
  function deleteCopies(ids: string[]) {
    if (!["last", "copies"].includes(modal) || !ids.length) return;
    const eligible = new Set(
      sourceCopies(
        modal === "last" ? lastItems : included,
        copyCards.map((card) => card.id),
      )
        .filter((file) => !file.readonly)
        .map((file) => file.card),
    );
    if (ids.every((id) => copyIds.includes(id) && eligible.has(id)))
      return start(true, { cards: ids });
  }
  function deleteUnlocked(paths: string[]) {
    if (!plan || !locks?.retained || !paths.length) return;
    if (
      paths.some(
        (path) =>
          !locks.unlocked.includes(path) || locks.skipped.includes(path),
      )
    )
      return;
    const authorized = new Set(paths);
    if (authorized.size !== paths.length) return;
    const selectedCards = new Set<string>();
    const selectedDates = new Set<string>();
    for (const item of included) {
      if (item.action !== "exists") continue;
      for (const source of item.sources) {
        if (
          source.readonly ||
          !selected.includes(source.card) ||
          !authorized.delete(source.path)
        )
          continue;
        selectedCards.add(source.card);
        selectedDates.add(item.date);
      }
    }
    if (authorized.size) return;
    return start(true, {
      cards: [...selectedCards],
      paths,
      dates: [...selectedDates],
    });
  }
  function openFolder(root?: string) {
    if (root)
      void call("open_folder", { root }).catch((e) => setNotice(errorText(e)));
  }
  function showHistory() {
    setModal("history");
    void loadHistory();
  }
  function browseRun(run: Run) {
    if (running || saving) return;
    const match = [profile, ...settings.profiles].find(
      (p) => rootKey(p.root) === rootKey(run.root),
    );
    if (!match) {
      // Only an explicitly saved preset can grant access to a former destination.
      const id = crypto.randomUUID();
      const restored = {
        ...fallback.profiles[0],
        id,
        name: run.root.split(/[\\/]/).filter(Boolean).at(-1) || t("历史目录"),
        root: run.root,
      };
      setRelinkRun(run);
      setRelink({
        ...settings,
        active: id,
        profiles: [...settings.profiles, restored],
      });
      setModal("settings");
      return;
    }
    closeModal();
    setHistoryTarget({ id: match.id, run });
    setTab("library");
  }
  async function eject(id: string) {
    if (ejecting || running) return;
    setEjecting(true);
    try {
      await call("eject", { id });
      setResultCards((prev) => prev.filter((c) => c.id !== id));
      await sources.refresh();
    } catch (e) {
      setNotice(errorText(e));
    } finally {
      setEjecting(false);
    }
  }
  return {
    settingsPage: relink ? "profiles" as const : settingsPage,
    openSettings: (page: "general" | "profiles") => {setSettingsPage(page); setModal("settings");},
    restrictedImport, importIds, clearImportSelection, pickImport, selectImports,
    hdrPrefs, preparing, crossRequest,
    answerCross: (answer: boolean | null) => {
      crossRequest?.resolve(answer);
      setCrossRequest(undefined);
    },
    hdrQueue, openLibraryHdr, openImportHdr,
    openFolderHdr: () => {
      if (modal !== "hdr-queue" || running || preparing) return;
      void enqueueHdr(call<HdrPlan | null>("hdr_folder", {english: locale() === "en",
        location: hdrPrefs.location, strength: hdrPrefs.strength}));
    },
    note,
    setNote,
    lockPaths,
    unlockedPaths: locks?.unlocked ?? noPaths,
    skippedUnlocked: locks?.skipped ?? noPaths,
    chooseUnlocked: (path: string, checked: boolean) => {
      setLockSession((current) =>
        current?.scope === scope && current.unlocked.includes(path)
          ? {
              ...current,
              skipped: checked
                ? current.skipped.filter((file) => file !== path)
                : [...new Set([...current.skipped, path])],
            }
          : current,
      );
    },
    deleteUnlocked,
    editLocks: (items: Item[]) => {
      if (!running && plan)
        setLockSession({
          scope,
          paths: items.flatMap((i) => i.sources.map((s) => s.path)),
          unlocked: [],
          skipped: [],
          retained: false,
          open: true,
        });
    },
    manageRetained: () => {
      if (plan && result?.next?.token === plan.token)
        setLockSession((current) =>
          current?.scope === scope && current.retained
            ? { ...current, open: true }
            : {
                scope,
                paths: result.outcome.protected,
                unlocked: [],
                skipped: [],
                retained: true,
                open: true,
              },
        );
    },
    closeLocks: () =>
      setLockSession((current) =>
        current?.retained ? { ...current, open: false } : null,
      ),
    setSourceLock: async (path: string, readonly: boolean) => {
      const source = plan?.items
        .find((item) => item.sources.some((file) => file.path === path))
        ?.sources.find((file) => file.path === path);
      if (!plan || !source || !locks?.paths.includes(path) || running)
        throw Error("清单不可用，请刷新");
      await call("set_card_lock", { token: plan.token, path, readonly });
      if (currentScope.current !== scope) throw Error("来源已变化，请重新确认");
      scan.accept({
        ...plan,
        items: plan.items.map((i) =>
          i.sources.some((s) => s.path === path)
            ? {
                ...i,
                sources: i.sources.map((s) =>
                  s.path === path ? { ...s, readonly } : s,
                ),
              }
            : i,
        ),
      });
      if (locks.retained && (readonly || source.readonly))
        setLockSession((current) =>
          current === locks
            ? {
                ...current,
                unlocked: readonly
                  ? current.unlocked.filter((file) => file !== path)
                  : [...new Set([...current.unlocked, path])],
              }
            : current,
        );
    },
    tab,
    setTab,
    libraryRevision,
    ready,
    records,
    batches,
    historyTarget,
    libraryProfile,
    historyLoading,
    historyError: translateError(historyError),
    relink,
    browseRun,
    returnToLibrary: () => setHistoryTarget(undefined),
    openRecent: () => {
      if (result) browseRun(result);
    },
    openHistoryFolder: (root: string) => openFolder(root),
    canDeleteLast,
    canDeleteExisting,
    showExisting: () => {
      if (!plan || !canDeleteExisting || running || saving) return;
      openCopyDialog("copies");
    },
    lastItems,
    deleteLast: () => {
      if (!plan || !canDeleteLast || running || saving || ejecting) return;
      openCopyDialog("last");
    },
    copyCards,
    copyIds,
    toggleCopyCard: (id: string, checked: boolean) => {
      if (!plan) return;
      setCopyChoice((current) =>
        current?.scope === scope && current.mode === modal
          ? {
              ...current,
              ids: checked
                ? [...new Set([...current.ids, id])]
                : current.ids.filter((card) => card !== id),
              excluded: checked
                ? current.excluded.filter((card) => card !== id)
                : [...new Set([...current.excluded, id])],
            }
          : current,
      );
    },
    deleteCopies,
    cards,
    selected,
    clean,
    deleteOn,
    dates,
    plan,
    profile,
    settings,
    dark,
    scanning,
    running,
    saving: saving || preparing,
    groups,
    picked,
    stats,
    cardStats,
    included,
    view,
    setView,
    setDates,
    setDeleteOn,
    refresh,
    addLocal: sources.addLocal,
    toggleCard: (id: string) => setSelected((prev) => toggled(prev, id)),
    toggleClean: (id: string) => {
      const keep = clean.includes(id);
      setCleanIds((prev) => toggled(prev, id));
      // Switching the master toggle off and on must not silently re-arm a backup.
      const ids = keep
        ? [...new Set([...retainedIds, id])]
        : retainedIds.filter((c) => c !== id);
      setRetainedSources({ sources: sourceSet, ids });
      setCopyChoice((current) =>
        current?.scope === scope
          ? {
              ...current,
              ids: current.ids.filter((c) => c !== id),
              excluded: keep
                ? [...new Set([...current.excluded, id])]
                : current.excluded.filter((c) => c !== id),
            }
          : current,
      );
    },
    switchProfile: async (id: string) => {
      if (await saveSettings({ ...settings, active: id }))
        setHistoryTarget(undefined);
    },
    toggleTheme: () =>
      saveSettings({ ...settings, theme: dark ? "light" : "dark" }),
    showHistory,
    setModal,
    modal,
    submit,
    cancel: () => call("cancel").catch((e) => setNotice(errorText(e))),
    cleanExisting,
    setCleanExisting,
    result,
    runs,
    resultCards,
    notice: translateError(notice || (tab === "import" ? scan.error : "")),
    saveSettings,
    savePreset: async (draft: SettingsData) => {
      if (!relinkRun || !relink) return saveSettings(draft);
      const match = draft.profiles.find(
        (p) => rootKey(p.root) === rootKey(relinkRun.root),
      );
      if (!match || !draft.profiles.some((p) => p.id === settings.active)) {
        setNotice("请保留当前预设并确认原目录，重新关联不会移动文件");
        return false;
      }
      if (!(await saveSettings({ ...draft, active: settings.active })))
        return false;
      setHistoryTarget({ id: match.id, run: relinkRun });
      setTab("library");
      return true;
    },
    startConfirmed: () => start(true),
    openFolder: () => openFolder(result?.root),
    openSourceFolder: (path: string) => {
      const separator = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
      const folder = path.slice(0, separator + 1);
      openFolder(displayPath(folder));
    },
    eject,
    closeModal,
    ejecting,
    clearNotice: () => {
      setNotice("");
      scan.clearError();
    },
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;
