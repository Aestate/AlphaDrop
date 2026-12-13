import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { desktop, call, type Card, type Plan, type Profile } from "./types";

// The backend holds one live plan and allows one job at a time. Drain an
// obsolete scan (including its cancel request) before starting its replacement.
export function useAutoPlan(
  cards: Card[],
  profile: Profile,
  revision: number,
  enabled: boolean,
  paused: boolean,
  note: string,
) {
  const key =
    enabled && cards.length
      ? JSON.stringify([
          cards.map((c) => [c.id, c.root]),
          profile,
          revision,
          note,
        ])
      : "";
  const [settled, setSettled] = useState<{
    key: string;
    plan: Plan | null;
    error: string;
  } | null>(null);
  useEffect(() => {
    if (!desktop) return;
    const sub = listen<[string, string, boolean]>(
      "card-protection",
      ({ payload: [token, path, readonly] }) => {
        setSettled((prev) => {
          if (prev?.plan?.token !== token) return prev;
          return {
            ...prev,
            plan: {
              ...prev.plan,
              items: prev.plan.items.map((item) =>
                item.sources.some((s) => s.path === path)
                  ? {
                      ...item,
                      sources: item.sources.map((s) =>
                        s.path === path ? { ...s, readonly } : s,
                      ),
                    }
                  : item,
              ),
            },
          };
        });
      },
    );
    return () => {
      void sub.then((stop) => stop());
    };
  }, []);
  const queue = useRef(Promise.resolve());
  const inputs = useRef({ cards, profile, note });
  inputs.current = { cards, profile, note };
  useEffect(() => {
    if (!key) {
      setSettled(null);
      return;
    }
    if (settled?.key === key || paused) return;
    let obsolete = false;
    let inFlight = false;
    setSettled(null);
    const request = inputs.current;
    const timer = window.setTimeout(
      () => {
        queue.current = queue.current.then(async () => {
          if (obsolete) return;
          inFlight = true;
          try {
            const plan = await call<Plan>("make_plan", request);
            if (!obsolete) setSettled({ key, plan, error: "" });
          } catch (e) {
            if (!obsolete)
              setSettled({
                key,
                plan: null,
                error: e instanceof Error ? e.message : String(e),
              });
          } finally {
            inFlight = false;
          }
        });
      },
      note ? 420 : 200,
    );
    return () => {
      obsolete = true;
      window.clearTimeout(timer);
      if (inFlight) {
        const cancellation = call<void>("cancel").catch(() => {});
        queue.current = Promise.all([queue.current, cancellation]).then(
          () => {},
        );
      }
    };
  }, [key, paused]);
  const current = key && settled?.key === key ? settled : null;
  return {
    plan: current?.plan ?? null,
    accept: (plan: Plan) =>
      setSettled({
        key,
        plan: {
          ...plan,
          imageKey: current?.plan?.imageKey ?? current?.plan?.token,
        },
        error: "",
      }),
    scanning: Boolean(key && !current),
    error: current?.error || "",
    clearError: () =>
      setSettled((last) =>
        last?.key === key && last.error ? { ...last, error: "" } : last,
      ),
  };
}
