import { useCallback, useEffect, useRef, useState } from "react";
import { call, desktop } from "./types";

export type HdrRow = {
  name: string;
  raw?: string;
  jpg?: string;
  state: "ready" | "missing" | "conflict" | "existing" | "unsupported" | "cross";
  detail: string;
};
export type HdrPlan = { ticket: string; rows: HdrRow[] };
export type HdrJob = {
  id: string;
  name: string;
  state: "waiting" | "running" | "done" | "failed" | "skipped" | "cancelled";
  detail: string;
  output?: string;
};
export type HdrStatus = { processed?: number; paused: boolean; jobs: HdrJob[]; per_minute?: number | null; deferred?: boolean };
export type HdrAction = "pause" | "resume" | "cancel" | "retry";

export function useHdrQueue(enabled: boolean, visible: boolean) {
  const [status, setStatus] = useState<HdrStatus>({ paused: false, jobs: [] });
  const [error, setError] = useState<unknown>();
  const running = useRef(false);
  const refresh = useCallback(async () => {
    if (!desktop || !enabled || running.current) return;
    running.current = true;
    try {
      const next = await call<HdrStatus>("hdr_status");
      setStatus((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
      setError(undefined);
    } catch (reason) {
      setError(reason);
    } finally {
      running.current = false;
    }
  }, [enabled]);
  // Keep the open queue responsive without polling a hidden dialog at this rate.
  const watching = visible && status.jobs.some(job => job.state === "running"
    || (!status.paused && job.state === "waiting"));
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = window.setInterval(refresh, watching ? 500 : 2000);
    return () => window.clearInterval(timer);
  }, [enabled, refresh, watching]);
  return { status, error, refresh };
}
