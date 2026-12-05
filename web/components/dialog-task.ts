"use client";

import { useRef, useState, type ReactNode } from "react";
import type { Task } from "./client";

export type DialogActions = {
  feedback: ReactNode;
  task: Task;
  close: () => void;
  saved: () => void;
};

export function useDialogTask(
  task: Task,
  close: () => void,
  saved: () => void,
) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [written, setWritten] = useState(false);
  async function run(
    operation: () => Promise<unknown>,
    message: string,
    mutates = true,
  ) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      if (
        await task(async () => {
          await operation();
          // If the following workspace reload fails, retry only the read.
          if (mutates) setWritten(true);
        }, message)
      )
        saved();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    written,
    run,
    close: () => {
      if (!locked.current) close();
    },
    refresh: () => run(async () => {}, "最新の一覧を読み込みました", false),
  };
}
