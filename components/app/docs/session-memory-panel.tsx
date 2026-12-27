"use client";

import * as React from "react";
import { AlertTriangle, Check, Pin, PinOff, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { ManagedDocItem } from "@/lib/session-docs-types";
import {
  MAX_SESSION_MEMORY_ENTRY_CODE_POINTS,
  countCodePoints,
  type SessionMemoryEntry,
  type SessionMemoryEntryKind,
  type SessionMemoryMode,
  type SessionMemoryMutationOp,
  type SessionMemorySnapshot,
} from "@/lib/session-memory/types";
import type { SessionMemoryMutationResult } from "./use-managed-docs";

type PanelTab = "preview" | "edit" | "used";
type StatusBadge = "saved" | "unsaved" | "conflict" | "rejected" | "unavailable";

interface SessionMemoryPanelProps {
  doc: ManagedDocItem;
  snapshot: SessionMemorySnapshot | null | undefined;
  saving: boolean;
  onRefresh: () => Promise<void>;
  onEdit: (params: {
    expectedRevision: number;
    expectedGeneration: number;
    operations: SessionMemoryMutationOp[];
  }) => Promise<SessionMemoryMutationResult>;
  onClear: (expectedGeneration: number) => Promise<SessionMemoryMutationResult>;
  onChangeMode: (params: {
    mode: SessionMemoryMode;
    expectedRevision: number;
    expectedGeneration: number;
  }) => Promise<SessionMemoryMutationResult>;
}

const STATUS_LABEL: Record<StatusBadge, string> = {
  saved: "Saved",
  unsaved: "Unsaved",
  conflict: "Conflict",
  rejected: "Rejected",
  unavailable: "Unavailable",
};

const SOURCE_LABEL: Record<SessionMemoryEntry["source"], string> = {
  user: "user",
  manual: "manual",
  verified_tool: "verified",
};

export function SessionMemoryPanel({
  doc,
  snapshot,
  saving,
  onRefresh,
  onEdit,
  onClear,
  onChangeMode,
}: SessionMemoryPanelProps) {
  const meta = doc.sessionMemoryMeta;
  const available = meta?.available !== false && snapshot?.available !== false;
  const revision = snapshot?.revision ?? meta?.revision ?? 0;
  const generation = snapshot?.generation ?? meta?.generation ?? 1;
  const mode: SessionMemoryMode = snapshot?.mode ?? meta?.mode ?? "auto";
  const entries = React.useMemo(
    () => (snapshot?.entries ?? []).filter((e) => e.status !== "superseded"),
    [snapshot?.entries]
  );

  const [tab, setTab] = React.useState<PanelTab>("preview");
  const [status, setStatus] = React.useState<StatusBadge>(available ? "saved" : "unavailable");
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [conflictSnap, setConflictSnap] = React.useState<SessionMemorySnapshot | null>(null);
  const [pendingOps, setPendingOps] = React.useState<SessionMemoryMutationOp[] | null>(null);

  const [newKind, setNewKind] = React.useState<SessionMemoryEntryKind>("note");
  const [newTopic, setNewTopic] = React.useState("");
  const [newValue, setNewValue] = React.useState("");
  const [newPinned, setNewPinned] = React.useState(false);

  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingValue, setEditingValue] = React.useState("");
  const [confirmClear, setConfirmClear] = React.useState(false);

  React.useEffect(() => {
    if (!available) setStatus("unavailable");
  }, [available]);

  const draftDirty = Boolean(newValue.trim() || editingId);
  const effectiveStatus: StatusBadge =
    !available
      ? "unavailable"
      : status === "conflict" || status === "rejected"
        ? status
        : draftDirty
          ? "unsaved"
          : "saved";

  const runMutation = async (
    ops: SessionMemoryMutationOp[],
    override?: { revision: number; generation: number },
    onSuccess?: () => void
  ) => {
    setErrorMsg(null);
    const res = await onEdit({
      expectedRevision: override?.revision ?? revision,
      expectedGeneration: override?.generation ?? generation,
      operations: ops,
    });
    if (res.ok) {
      setConflictSnap(null);
      setPendingOps(null);
      setStatus("saved");
      onSuccess?.();
      toast.success("memory.md saved");
      return;
    }
    if (res.conflict) {
      setStatus("conflict");
      setConflictSnap(res.sessionMemory ?? null);
      setPendingOps(ops);
      setErrorMsg(res.error || "Another window updated this chat memory.");
      return;
    }
    setStatus("rejected");
    setErrorMsg(res.error || "Memory update rejected.");
    toast.error(res.error || "Memory update rejected.");
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newValue.trim();
    if (!trimmed || saving) return;
    await runMutation(
      [
        {
          type: "add",
          kind: newKind,
          ...(newTopic.trim() ? { topicKey: newTopic.trim() } : {}),
          value: trimmed,
          pinned: newPinned,
        },
      ],
      undefined,
      () => {
        setNewValue("");
        setNewTopic("");
        setNewPinned(false);
      }
    );
  };

  const handleSaveEdit = async (entry: SessionMemoryEntry) => {
    const trimmed = editingValue.trim();
    if (!trimmed || saving) return;
    await runMutation([{ type: "update", id: entry.id, value: trimmed }], undefined, () => {
      setEditingId(null);
      setEditingValue("");
    });
  };

  const handleModeChange = async (nextMode: SessionMemoryMode) => {
    if (saving || nextMode === mode) return;
    const res = await onChangeMode({ mode: nextMode, expectedRevision: revision, expectedGeneration: generation });
    if (!res.ok) {
      setStatus(res.conflict ? "conflict" : "rejected");
      setErrorMsg(res.error || "Failed to update mode.");
      toast.error(res.error || "Failed to update mode.");
      return;
    }
    setStatus("saved");
  };

  const handleConfirmClear = async () => {
    if (saving) return;
    const res = await onClear(generation);
    setConfirmClear(false);
    if (!res.ok) {
      setStatus(res.conflict ? "conflict" : "rejected");
      setErrorMsg(res.error || "Failed to clear session memory.");
      return;
    }
    setNewValue("");
    setEditingId(null);
    setEditingValue("");
    setConflictSnap(null);
    setPendingOps(null);
    setStatus("saved");
    toast.success("Session memory cleared");
  };

  const projection = snapshot?.lastProjection ?? meta?.lastProjection ?? null;
  const activeDecisions = entries.filter((e) => e.status === "active" && (e.kind === "decision" || e.kind === "correction"));
  const verifiedFacts = entries.filter((e) => e.kind === "fact" && e.source === "verified_tool");
  const pinnedNotes = entries.filter((e) => e.kind === "note" || (e.kind === "fact" && e.source !== "verified_tool"));
  const addCount = countCodePoints(newValue);

  if (!available) {
    return (
      <div className="p-4 text-xs text-muted-foreground" role="alert">
        <p className="font-medium text-foreground">memory.md is unavailable</p>
        <p className="mt-1">{meta?.unavailableReason || "Store could not be opened safely."}</p>
        <p className="mt-1">Existing data was preserved and was not overwritten.</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/[0.06] px-3 py-2">
        <div className="flex items-center gap-1" role="tablist" aria-label="Session memory views">
          {(
            [
              { id: "preview", label: "Preview" },
              { id: "edit", label: "Edit" },
              { id: "used", label: "Used in prompt" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={cn(
                "rounded-md px-2 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80",
                tab === item.id
                  ? "bg-secondary/80 font-medium text-foreground"
                  : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-secondary/70 px-1.5 py-0.5 text-[10.5px] text-muted-foreground">
            This chat only
          </span>
          <span
            data-testid="session-memory-status"
            className={cn(
              "font-mono text-[10.5px]",
              effectiveStatus === "conflict" || effectiveStatus === "rejected"
                ? "text-rose-400"
                : effectiveStatus === "unsaved"
                  ? "text-amber-400"
                  : "text-emerald-400"
            )}
          >
            {STATUS_LABEL[effectiveStatus]}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/[0.06] px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="font-mono tabular-nums">
          rev {revision} · gen {generation}
          {meta?.lastTurnId ? ` · after ${meta.lastTurnId}` : ""}
        </span>
        <label className="inline-flex items-center gap-1.5">
          <span>Mode</span>
          <select
            aria-label="Session memory mode"
            value={mode}
            disabled={saving}
            onChange={(e) => void handleModeChange(e.target.value as SessionMemoryMode)}
            className="rounded border border-border/70 bg-background px-1.5 py-0.5 text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
          >
            <option value="auto">Auto</option>
            <option value="manual">Manual</option>
            <option value="off">Off</option>
          </select>
        </label>
      </div>

      {status === "conflict" && (
        <div
          role="alert"
          className="space-y-2 border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px]"
        >
          <div className="flex items-start gap-1.5 text-rose-300">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span>{errorMsg || "Revision conflict detected. Your draft was kept."}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                void onRefresh().then(() => {
                  setStatus("saved");
                  setErrorMsg(null);
                  setConflictSnap(null);
                });
              }}
              className="inline-flex items-center gap-1 rounded border border-border/70 bg-background px-2 py-0.5 text-foreground hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
            >
              <RefreshCw className="size-3" />
              Reload latest
            </button>
            {pendingOps && conflictSnap && (
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void runMutation(
                    pendingOps,
                    {
                      revision: conflictSnap.revision,
                      generation: conflictSnap.generation,
                    },
                    () => {
                      if (pendingOps.some((op) => op.type === "add")) {
                        setNewValue("");
                        setNewTopic("");
                        setNewPinned(false);
                      }
                      if (pendingOps.some((op) => op.type === "update")) {
                        setEditingId(null);
                        setEditingValue("");
                      }
                    }
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-border/70 bg-secondary/80 px-2 py-0.5 font-medium text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
              >
                <Check className="size-3" />
                Re-apply draft
              </button>
            )}
          </div>
        </div>
      )}

      {status === "rejected" && errorMsg && (
        <div role="alert" className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          {errorMsg}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "used" ? (
          projection ? (
            <div className="space-y-2">
              <p className="text-muted-foreground">
                Status: <span className="text-foreground">Prepared (not measured by provider)</span>
              </p>
              <p className="font-mono text-[11px] text-muted-foreground">
                turn {projection.turnId} · rev {projection.revision} · {projection.projectedChars} chars
              </p>
              <div>
                <p className="font-medium text-foreground">Included ({projection.includedIds.length})</p>
                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                  {projection.includedIds.length > 0 ? projection.includedIds.join(", ") : "None"}
                </p>
              </div>
              {projection.omitted.length > 0 && (
                <div>
                  <p className="font-medium text-foreground">Omitted ({projection.omitted.length})</p>
                  <ul className="mt-0.5 space-y-0.5 font-mono text-[11px] text-muted-foreground">
                    {projection.omitted.map((o) => (
                      <li key={`${o.id}-${o.reason}`}>
                        {o.id}: {o.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">No turns prepared yet for this chat.</p>
          )
        ) : (
          <div className="space-y-3">
            {entries.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/60 p-3 text-muted-foreground">
                <p>No session notes yet. Everything saved here stays strictly inside this conversation.</p>
                {tab === "preview" && (
                  <button
                    type="button"
                    onClick={() => setTab("edit")}
                    className="mt-2 inline-flex items-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-foreground hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                  >
                    <Plus className="size-3" />
                    Add note
                  </button>
                )}
              </div>
            ) : (
              (
                [
                  { label: "Active decisions", items: activeDecisions },
                  { label: "Verified evidence", items: verifiedFacts },
                  { label: "Pinned & notes", items: pinnedNotes },
                ] as const
              )
                .filter((g) => g.items.length > 0)
                .map((group) => (
                  <section key={group.label} className="space-y-1.5">
                    <h3 className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                      <span>{group.label}</span>
                      <span className="font-mono tabular-nums">{group.items.length}</span>
                    </h3>
                    <div className="space-y-1.5">
                      {group.items.map((entry) => (
                        <div
                          key={entry.id}
                          className="rounded-lg border border-foreground/[0.06] bg-secondary/20 p-2"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
                            <span className="font-mono">
                              {entry.id} · {SOURCE_LABEL[entry.source]}
                              {entry.status === "stale" ? " · needs verification" : ""}
                              {entry.sourceTurnId ? ` · ${entry.sourceTurnId}` : ""}
                            </span>
                            {tab === "edit" && (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={saving}
                                  aria-label={entry.pinned ? `Unpin ${entry.id}` : `Pin ${entry.id}`}
                                  onClick={() =>
                                    void runMutation([
                                      { type: "pin", id: entry.id, pinned: !entry.pinned },
                                    ])
                                  }
                                  className="rounded p-1 hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                                >
                                  {entry.pinned ? <PinOff className="size-3" /> : <Pin className="size-3" />}
                                </button>
                                <button
                                  type="button"
                                  disabled={saving}
                                  aria-label={`Remove ${entry.id}`}
                                  onClick={() => void runMutation([{ type: "remove", id: entry.id }])}
                                  className="rounded p-1 hover:bg-rose-500/20 hover:text-rose-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                                >
                                  <Trash2 className="size-3" />
                                </button>
                              </div>
                            )}
                          </div>
                          {tab === "edit" && editingId === entry.id ? (
                            <div className="mt-1.5 space-y-1.5">
                              <textarea
                                aria-label={`Edit entry ${entry.id}`}
                                value={editingValue}
                                onChange={(e) => setEditingValue(e.target.value)}
                                rows={2}
                                className="w-full rounded border border-border/70 bg-background p-1.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                              />
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleSaveEdit(entry)}
                                  className="rounded bg-secondary px-2 py-0.5 text-foreground hover:bg-secondary/80"
                                >
                                  Save entry
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingId(null);
                                    setEditingValue("");
                                  }}
                                  className="rounded px-2 py-0.5 text-muted-foreground hover:text-foreground"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="mt-1 flex items-start justify-between gap-2">
                              <p className="min-w-0 flex-1 break-words text-foreground/90">{entry.value}</p>
                              {tab === "edit" && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingId(entry.id);
                                    setEditingValue(entry.value);
                                  }}
                                  className="shrink-0 text-[11px] text-muted-foreground hover:text-foreground"
                                >
                                  Edit
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                ))
            )}

            {tab === "edit" && (
              <form onSubmit={(e) => void handleAdd(e)} className="space-y-2 rounded-lg border border-foreground/[0.06] p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Entry kind"
                    value={newKind}
                    onChange={(e) => setNewKind(e.target.value as SessionMemoryEntryKind)}
                    className="rounded border border-border/70 bg-background px-1.5 py-1 text-xs text-foreground"
                  >
                    <option value="note">Note</option>
                    <option value="decision">Decision</option>
                    <option value="correction">Correction</option>
                    <option value="fact">Fact</option>
                  </select>
                  <input
                    type="text"
                    aria-label="Topic key"
                    placeholder="Topic (optional)"
                    value={newTopic}
                    onChange={(e) => setNewTopic(e.target.value)}
                    className="min-w-0 flex-1 rounded border border-border/70 bg-background px-2 py-1 text-xs text-foreground"
                  />
                  <label className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={newPinned}
                      onChange={(e) => setNewPinned(e.target.checked)}
                    />
                    Pin
                  </label>
                </div>
                <textarea
                  aria-label="New memory note"
                  placeholder="Add a note for this chat only..."
                  value={newValue}
                  onChange={(e) => setNewValue(e.target.value)}
                  rows={2}
                  className="w-full rounded border border-border/70 bg-background p-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
                />
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      "font-mono text-[10.5px] tabular-nums",
                      addCount > MAX_SESSION_MEMORY_ENTRY_CODE_POINTS
                        ? "text-rose-400"
                        : "text-muted-foreground"
                    )}
                  >
                    {addCount}/{MAX_SESSION_MEMORY_ENTRY_CODE_POINTS}
                  </span>
                  <div className="flex gap-1.5">
                    {newValue && (
                      <button
                        type="button"
                        onClick={() => setNewValue("")}
                        className="rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={saving || !newValue.trim()}
                      className="inline-flex items-center gap-1 rounded border border-border/70 bg-secondary/70 px-2.5 py-1 text-xs font-medium text-foreground hover:bg-secondary disabled:opacity-50"
                    >
                      <Plus className="size-3" />
                      Save
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-foreground/[0.06] px-3 py-2">
        {confirmClear ? (
          <div className="space-y-2 text-[11px]" role="alertdialog" aria-label="Confirm clear session memory">
            <p className="text-foreground">
              Clear memory.md for this chat? Transcript, task.md, plan.md, and global MEMORY.md stay untouched.
            </p>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmClear()}
                className="rounded bg-rose-600 px-2.5 py-1 font-medium text-white hover:bg-rose-500 disabled:opacity-50"
              >
                Confirm clear
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="rounded border border-border/70 px-2.5 py-1 text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={saving}
            onClick={() => setConfirmClear(true)}
            className="text-[11px] text-muted-foreground transition-colors hover:text-rose-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
          >
            Clear session memory…
          </button>
        )}
      </div>
    </div>
  );
}
