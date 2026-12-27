import { useCallback, useEffect, useRef, useState } from "react";

export type Kept = "saved" | "saving" | "failed" | null;
export const KEPT_TEXT = { saved: "draftSaved", saving: "draftSaving", failed: "draftNotSaved" } as const;

/** Keeps every change a moment later, so a power cut costs one line at most. */
export function useDraft<T>(store: (value: T) => Promise<unknown>, had: boolean) {
  const [kept, setKept] = useState<Kept>(had ? "saved" : null);
  const waiting = useRef<{ timer: number; run: () => Promise<void> } | null>(null);
  const running = useRef<Promise<void>>(Promise.resolve());
  /** Also waits for a save that is under way, so nothing is kept after the page was posted. */
  const keepNow = useCallback(async () => {
    const job = waiting.current;
    if (job) {
      window.clearTimeout(job.timer);
      waiting.current = null;
      running.current = running.current.then(job.run);
    }
    await running.current;
  }, []);
  const keep = (value: T) => {
    setKept("saving");
    if (waiting.current) window.clearTimeout(waiting.current.timer);
    const run = async () => {
      try {
        await store(value);
        setKept("saved");
      } catch {
        setKept("failed");
      }
    };
    waiting.current = { run, timer: window.setTimeout(() => void keepNow(), 700) };
  };
  useEffect(() => {
    const leaving = () => void keepNow();
    // The desktop window says it before its last backup.
    const events = ["beforeunload", "plant-closing"];
    for (const name of events) window.addEventListener(name, leaving);
    return () => {
      for (const name of events) window.removeEventListener(name, leaving);
      leaving();
    };
  }, [keepNow]);
  return { kept, keep, keepNow };
}
