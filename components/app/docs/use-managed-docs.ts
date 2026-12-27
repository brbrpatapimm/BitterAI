"use client";

import * as React from "react";
import type { DocsSnapshot } from "@/lib/session-docs-types";
import type {
  SessionMemoryMode,
  SessionMemoryMutationOp,
  SessionMemorySnapshot,
} from "@/lib/session-memory/types";

const EMPTY_DOCS: DocsSnapshot = {
  ok: true,
  sessionDocs: [],
  projectDocs: [],
  globalDocs: [],
  canCreateBitterMd: false,
};

export interface SessionMemoryMutationResult {
  ok: boolean;
  conflict?: boolean;
  code?: string;
  sessionMemory?: SessionMemorySnapshot;
  error?: string;
}

export function useManagedDocs(params: {
  conversationId?: string | null;
  localCwd?: string | null;
  refreshSignal?: string;
}) {
  const { conversationId, localCwd, refreshSignal = "" } = params;
  const [snapshot, setSnapshot] = React.useState<DocsSnapshot>(EMPTY_DOCS);
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const requestSeqRef = React.useRef(0);
  const activeConvRef = React.useRef<string | null>(conversationId ?? null);
  const abortRef = React.useRef<AbortController | null>(null);

  // Immediately drop previous conversation snapshot & abort stale fetches on A -> B switch.
  React.useEffect(() => {
    const nextConv = conversationId ?? null;
    if (activeConvRef.current !== nextConv) {
      activeConvRef.current = nextConv;
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      setSnapshot(EMPTY_DOCS);
      setLoading(false);
    }
  }, [conversationId]);

  const fetchDocs = React.useCallback(async () => {
    const targetConv = conversationId ?? null;
    const seq = ++requestSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const qs = new URLSearchParams();
    if (targetConv) qs.set("conversationId", targetConv);
    if (localCwd) qs.set("cwd", localCwd);

    setLoading(true);
    try {
      const res = await fetch(`/api/docs?${qs.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as DocsSnapshot;
      if (
        seq === requestSeqRef.current &&
        activeConvRef.current === targetConv &&
        data?.ok
      ) {
        setSnapshot(data);
      }
    } catch {
      // Aborted or network error; keep UI isolated and non-fatal.
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [conversationId, localCwd]);

  React.useEffect(() => {
    void fetchDocs();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchDocs, refreshSignal]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onMemoryUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
      if (detail?.conversationId && detail.conversationId === activeConvRef.current) {
        void fetchDocs();
      }
    };
    window.addEventListener("bitter:session_memory_updated", onMemoryUpdated);
    return () => {
      window.removeEventListener("bitter:session_memory_updated", onMemoryUpdated);
    };
  }, [fetchDocs]);

  const saveDoc = React.useCallback(
    async (docId: string, content: string): Promise<{ ok: boolean; error?: string }> => {
      const targetConv = conversationId ?? null;
      setSaving(true);
      try {
        const res = await fetch("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save",
            docId,
            content,
            conversationId: targetConv || undefined,
            cwd: localCwd || undefined,
          }),
        });
        const data = (await res.json()) as DocsSnapshot & { error?: string };
        if (!res.ok) {
          return { ok: false, error: data.error || "Failed to save document." };
        }
        if (data?.ok && activeConvRef.current === targetConv) setSnapshot(data);
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error while saving document." };
      } finally {
        setSaving(false);
      }
    },
    [conversationId, localCwd]
  );

  const postSessionMemoryAction = React.useCallback(
    async (body: Record<string, unknown>): Promise<SessionMemoryMutationResult> => {
      const targetConv = conversationId ?? null;
      if (!targetConv) return { ok: false, error: "No active session." };
      setSaving(true);
      try {
        const res = await fetch("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...body,
            conversationId: targetConv,
            cwd: localCwd || undefined,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as DocsSnapshot & {
          error?: string;
          code?: string;
          sessionMemory?: SessionMemorySnapshot;
        };
        if (activeConvRef.current !== targetConv) {
          return { ok: false, error: "Conversation changed before response arrived." };
        }
        if (!res.ok) {
          return {
            ok: false,
            conflict: res.status === 409,
            code: data.code,
            sessionMemory: data.sessionMemory,
            error: data.error || "Session memory update rejected.",
          };
        }
        if (data?.ok) setSnapshot(data);
        return { ok: true, sessionMemory: data.sessionMemory ?? undefined };
      } catch {
        return { ok: false, error: "Network error while updating session memory." };
      } finally {
        setSaving(false);
      }
    },
    [conversationId, localCwd]
  );

  const sessionMemoryEdit = React.useCallback(
    async (paramsArg: {
      expectedRevision: number;
      expectedGeneration: number;
      operations: SessionMemoryMutationOp[];
    }) =>
      postSessionMemoryAction({
        action: "session_memory_edit",
        expectedRevision: paramsArg.expectedRevision,
        expectedGeneration: paramsArg.expectedGeneration,
        operations: paramsArg.operations,
      }),
    [postSessionMemoryAction]
  );

  const sessionMemoryClear = React.useCallback(
    async (expectedGeneration: number) =>
      postSessionMemoryAction({
        action: "session_memory_clear",
        expectedGeneration,
      }),
    [postSessionMemoryAction]
  );

  const sessionMemoryMode = React.useCallback(
    async (paramsArg: {
      mode: SessionMemoryMode;
      expectedRevision: number;
      expectedGeneration: number;
    }) =>
      postSessionMemoryAction({
        action: "session_memory_mode",
        mode: paramsArg.mode,
        expectedRevision: paramsArg.expectedRevision,
        expectedGeneration: paramsArg.expectedGeneration,
      }),
    [postSessionMemoryAction]
  );

  const renameLegacyMemory = React.useCallback(
    async (newName: string): Promise<{ ok: boolean; docId?: string; error?: string }> => {
      const targetConv = conversationId ?? null;
      if (!targetConv) return { ok: false, error: "No active session." };
      setSaving(true);
      try {
        const res = await fetch("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "rename_legacy_memory",
            conversationId: targetConv,
            newName,
            cwd: localCwd || undefined,
          }),
        });
        const data = (await res.json()) as DocsSnapshot & { renamedDocId?: string; error?: string };
        if (!res.ok) {
          return { ok: false, error: data.error || "Failed to rename legacy memory.md." };
        }
        if (data?.ok && activeConvRef.current === targetConv) setSnapshot(data);
        return { ok: true, docId: data.renamedDocId };
      } catch {
        return { ok: false, error: "Network error while renaming file." };
      } finally {
        setSaving(false);
      }
    },
    [conversationId, localCwd]
  );

  const toggleTask = React.useCallback(
    async (taskIndex: number): Promise<{ ok: boolean; error?: string }> => {
      const targetConv = conversationId ?? null;
      if (!targetConv) return { ok: false, error: "No active session." };
      try {
        const res = await fetch("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle_task",
            conversationId: targetConv,
            taskIndex,
            cwd: localCwd || undefined,
          }),
        });
        const data = (await res.json()) as DocsSnapshot & { error?: string };
        if (!res.ok) {
          return { ok: false, error: data.error || "Failed to update task." };
        }
        if (data?.ok && activeConvRef.current === targetConv) setSnapshot(data);
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error while updating task." };
      }
    },
    [conversationId, localCwd]
  );

  const createProjectBitterMd = React.useCallback(async (): Promise<{
    ok: boolean;
    docId?: string;
    error?: string;
  }> => {
    const targetConv = conversationId ?? null;
    if (!localCwd) return { ok: false, error: "No local workspace selected." };
    setSaving(true);
    try {
      const res = await fetch("/api/docs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_project_bitter_md",
          conversationId: targetConv || undefined,
          cwd: localCwd,
        }),
      });
      const data = (await res.json()) as DocsSnapshot & { createdDocId?: string; error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || "Failed to create BITTER.md." };
      }
      if (data?.ok && activeConvRef.current === targetConv) setSnapshot(data);
      return { ok: true, docId: data.createdDocId || "project:bitter" };
    } catch {
      return { ok: false, error: "Network error while creating BITTER.md." };
    } finally {
      setSaving(false);
    }
  }, [conversationId, localCwd]);

  return {
    snapshot,
    loading,
    saving,
    refreshDocs: fetchDocs,
    saveDoc,
    toggleTask,
    createProjectBitterMd,
    sessionMemoryEdit,
    sessionMemoryClear,
    sessionMemoryMode,
    renameLegacyMemory,
  };
}
