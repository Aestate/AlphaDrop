import { useEffect, useRef, useState } from "react";
import { call, errorText } from "../types";
import { t } from "../i18n";

export type Edits = {
  rating: number;
  tag: string;
  rotation: number;
  flag: "none" | "favorite" | "reject";
};
export type Details = Edits & {
  name: string;
  size: number;
  readonly: boolean;
  stamp: string;
  hdr: boolean;
  exif: [string, string][];
};
export type PhotoUpdate = Edits & {
  token: string;
  group: number;
  readonly: boolean;
};

type EditError =
  { kind: "save" | "command"; reason: unknown } | { kind: "composition" };

export function usePhotoEdits(token: string, group: number) {
  const library = token.startsWith("library-");
  const [details, setDetails] = useState<Details>();
  const [tag, setTag] = useState("");
  const [pending, setPending] = useState<Partial<Edits>>({});
  const [saving, setSaving] = useState(false);
  const [locking, setLocking] = useState(false);
  const [error, setError] = useState<EditError>();
  const committed = useRef<Details>();
  const draft = useRef("");
  const unsaved = useRef<Partial<Edits>>({});
  const sending = useRef<Partial<Edits>>({});
  const writing = useRef<Promise<boolean>>();
  const lockingFile = useRef<Promise<boolean>>();
  const composing = useRef(false);
  const blurred = useRef(false);

  function updateTag(value: string) {
    draft.current = value;
    setTag(value);
  }

  function updateDetails(value: Details) {
    committed.current = value;
    setDetails(value);
  }

  useEffect(() => {
    let active = true;
    call<Details>("photo_details", { token, group })
      .then((value) => {
        if (!active) return;
        updateDetails(value);
        updateTag(value.tag);
      })
      .catch((e) => {
        if (active) setError({ kind: "command", reason: e });
      });
    return () => {
      active = false;
    };
  }, [token, group]);

  function applyBatch(update: PhotoUpdate) {
    const current = committed.current;
    if (!current) return;
    const { flag, rating, rotation, tag, readonly } = update;
    if (!composing.current && draft.current.trim() === current.tag)
      updateTag(tag);
    updateDetails({ ...current, flag, rating, rotation, tag, readonly });
  }

  function stage(change: Partial<Edits>) {
    unsaved.current = { ...unsaved.current, ...change };
    setPending({ ...sending.current, ...unsaved.current });
  }

  function write() {
    if (writing.current) return writing.current;
    if (!Object.keys(unsaved.current).length) return Promise.resolve(true);
    setSaving(true);
    setError(undefined);
    const job = (async () => {
      while (Object.keys(unsaved.current).length) {
        const current = committed.current;
        if (!current) return false;
        const change = unsaved.current;
        unsaved.current = {};
        sending.current = change;
        const { rating, tag, rotation, flag } = { ...current, ...change };
        try {
          await call("save_photo", {
            token,
            group,
            stamp: current.stamp,
            edits: { rating, tag, rotation, flag },
            changed: Object.keys(change),
          });
          updateDetails({ ...committed.current!, ...change });
          sending.current = {};
          setPending(unsaved.current);
        } catch (e) {
          sending.current = {};
          stage({ ...change, ...unsaved.current });
          setError({ kind: "save", reason: e });
          return false;
        }
      }
      return true;
    })();
    writing.current = job;
    void job.finally(() => {
      writing.current = undefined;
      setSaving(false);
    });
    return job;
  }

  function change(change: Partial<Edits>) {
    if (!library || !committed.current || lockingFile.current) return;
    stage(change);
    void write();
  }

  async function saveTag() {
    if (!library || !committed.current || composing.current) return true;
    const value = draft.current.trim();
    const target =
      unsaved.current.tag ?? sending.current.tag ?? committed.current.tag;
    if (value !== target) stage({ tag: value });
    return write();
  }

  async function flush() {
    if (!library || !committed.current) return true;
    if (lockingFile.current) {
      const ok = await lockingFile.current;
      if (!ok) return false;
    }
    for (;;) {
      if (composing.current) {
        setError({ kind: "composition" });
        return false;
      }
      if (!(await saveTag())) return false;
      if (draft.current.trim() === committed.current.tag) return true;
    }
  }

  function toggleLock() {
    if (!committed.current || composing.current || lockingFile.current) return;
    setLocking(true);
    const job = (async () => {
      if (!(await saveTag())) return false;
      const current = committed.current!;
      const readonly = !current.readonly;
      setError(undefined);
      try {
        await call(library ? "set_library_lock" : "set_viewer_protection", {
          token,
          group,
          stamp: current.stamp,
          readonly,
        });
        updateDetails({ ...committed.current!, readonly });
        return true;
      } catch (e) {
        setError({ kind: "command", reason: e });
        return false;
      }
    })();
    lockingFile.current = job;
    void job.finally(() => {
      lockingFile.current = undefined;
      setLocking(false);
    });
  }

  function beginComposition() {
    composing.current = true;
    blurred.current = false;
  }

  function endComposition(value: string) {
    updateTag(value);
    composing.current = false;
    if (blurred.current) void saveTag();
  }

  function leaveTag() {
    blurred.current = true;
    if (!composing.current) void saveTag();
  }

  function errorMessage() {
    if (!error) return "";
    if (error.kind === "composition") return t("请先完成标签输入");
    const detail = errorText(error.reason);
    return error.kind === "save"
      ? t("保存失败 · {detail}", { detail })
      : detail;
  }

  return {
    details,
    tag,
    pending,
    saving,
    locking,
    error: errorMessage(),
    composing,
    updateTag,
    applyBatch,
    change,
    saveTag,
    flush,
    toggleLock,
    beginComposition,
    endComposition,
    leaveTag,
  };
}
